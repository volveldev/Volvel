import { randomUUID } from "node:crypto";
import { Database, newId, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { fc, PROPERTY_TIMEOUT, runs } from "@volvel/manifest/testing";
import type { FastifyBaseLogger } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { forgiveSilentRuns } from "./kernel/execution/runs.js";
import {
  beatTask,
  claimTask,
  endTask,
  onTaskEnded,
  queueTask,
  SHORT_TASK_KINDS,
  SOURCE_TASK_KINDS,
  sweepTasks,
  TASK_KINDS,
  type TaskKind,
  type TaskOutcome,
} from "./kernel/execution/tasks.js";
import { createWorkerCredential, seeWorker } from "./kernel/execution/workers.js";
import { createKernel, type Kernel } from "./kernel/kernel.js";
import { storable } from "./kernel/storable.js";
import { MemoryObjectStore } from "./storage.js";
import { testConfig } from "./testing.js";

/**
 * The worker's tasks held to their rules, whatever is done to them and in whatever order.
 * fast-check picks groups of acts: what is in one group is done at the same moment, each worker on
 * connections of its own. A small model says what may come of a group. After each group the rows of
 * `task` are read and held to it, and to the changes that a trigger of the test wrote down in the
 * transactions that made them: so also what came and went inside a group is seen.
 *
 * Time never waits: the rows are moved back in time.
 */

// ----- The rules in numbers. Said here again on purpose: the model does not read them from the code.

const MINUTE = 60_000;
/** How long each kind waits for a worker. */
const WAITS: Record<TaskKind, number> = {
  describe: 10 * MINUTE,
  deliver: 60 * MINUTE,
  "test-connection": 2 * MINUTE,
  "describe-source": 10 * MINUTE,
  extract: 10 * MINUTE,
  "read-source": MINUTE / 2,
};
/** A running task that is not heard from for this long is failed. */
const SILENT = MINUTE;
/** A copy of a table waits on for this long, while a worker that takes it was heard from. */
const WAITS_ON = MINUTE;
const HEARD_FROM = 10 * MINUTE;
/** Time passes in steps of this: no sum of them comes within 6 seconds of a limit above. */
const STEP = 22_000;

/**
 * The rules that do not hold today, each by the issue that will fix it. The model leaves out what
 * shows one. To fix one: take its line out, and what asks for it.
 */
const KNOWN = {
  heardAsSwept: 1568,
  silentWhileAway: 1567,
} as const;
const isKnown = (rule: string) => rule in KNOWN;

// ----- Who takes tasks

type Place = "a1" | "a2" | "b1";
interface Worker {
  tenant: "a" | "b";
  credential: string;
  /** The only workspace it serves, or null for all of its tenant's. */
  only: Place | null;
  pool: string | null;
  kinds: readonly TaskKind[];
  /** The connectors it says it reads: Postgres alone when it says nothing. */
  reads?: readonly string[];
}
const ALL_READS = ["mysql", "postgres"];
const everything = { pool: null, only: null, kinds: TASK_KINDS, reads: ALL_READS } as const;
const WORKERS: readonly Worker[] = [
  // Four alike, which meet at every task.
  { tenant: "a", credential: "a", ...everything },
  { tenant: "a", credential: "a", ...everything },
  { tenant: "a", credential: "a", ...everything },
  { tenant: "a", credential: "a", ...everything },
  // One like a worker's place for what a person waits for, one of an older version that serves one
  // workspace, one of another pool, one of another tenant.
  { tenant: "a", credential: "a2", ...everything, kinds: SHORT_TASK_KINDS },
  { tenant: "a", credential: "a1-only", pool: null, only: "a1", kinds: TASK_KINDS },
  { tenant: "a", credential: "a-lab", ...everything, pool: "lab" },
  { tenant: "b", credential: "b", ...everything },
];
const reads = (worker: Worker, connector: string | null) =>
  connector === null || (worker.reads ?? ["postgres"]).includes(connector);

// ----- The model

interface Task {
  kind: TaskKind;
  place: Place;
  pool: string | null;
  connector: string | null;
  state: "queued" | "running" | "ended";
  /** How long it still waits for a worker. */
  left: number;
  /** How long ago its worker was heard from. */
  silent: number;
  holder?: number | undefined;
  /** Its row as it ended: it never changes again. */
  end?: string;
}
interface Model {
  /** Oldest first. */
  tasks: Task[];
  /** How long ago each worker was heard from. */
  heard: number[];
}

const mayTake = (worker: Worker, task: Task) =>
  task.place.startsWith(worker.tenant) &&
  (worker.only === null || worker.only === task.place) &&
  worker.pool === task.pool &&
  worker.kinds.includes(task.kind) &&
  reads(worker, task.connector);
/** Whether a report of this worker on a task it is told of may be taken. */
const mayReport = (worker: Worker, task: Task) =>
  task.holder !== undefined &&
  task.place.startsWith(worker.tenant) &&
  (worker.only === null || worker.only === task.place) &&
  WORKERS[task.holder]?.credential === worker.credential;
const waitsOn = (model: Model, task: Task) =>
  task.kind === "extract" &&
  WORKERS.some((worker, at) => mayTake(worker, task) && (model.heard[at] as number) < HEARD_FROM);

// ----- The acts

type Act =
  | { act: "queue"; kind: TaskKind; place: Place; pool: string | null; connector: string }
  | { act: "claim"; by: number }
  | { act: "beat"; by: number; task: number }
  | { act: "report"; by: number; task: number; outcome: TaskOutcome; breaks: boolean }
  | { act: "sweep" };
/** The act as it was done: which task it was about, and what was answered. */
type Done = Act & { on?: number | undefined; got?: string | undefined; refused?: boolean };

const index = fc.nat(1000);
const outcome: fc.Arbitrary<TaskOutcome> = fc.oneof(
  fc.jsonValue({ maxDepth: 1 }).map((result) => ({ result })),
  fc.constantFrom("The source said no.", "half \ud800, none \u0000.", "").map((message) => ({
    error: { message },
  })),
);
const claim = fc.record({
  act: fc.constant("claim" as const),
  by: fc.oneof({ weight: 3, arbitrary: fc.nat(3) }, { weight: 2, arbitrary: fc.nat(7) }),
});
const by = fc.oneof({ weight: 5, arbitrary: fc.constant(-1) }, { weight: 1, arbitrary: fc.nat(7) });
const beat = fc.record({ act: fc.constant("beat" as const), by, task: index });
const report = fc.record({
  act: fc.constant("report" as const),
  /** -1 is the worker that has it. */
  by,
  task: index,
  outcome,
  breaks: fc.boolean(),
});
const queue = fc.record({
  act: fc.constant("queue" as const),
  kind: fc.constantFrom(...TASK_KINDS),
  place: fc.constantFrom<Place[]>("a1", "a1", "a1", "a2", "b1"),
  pool: fc.constantFrom(null, null, null, null, "lab"),
  connector: fc.constantFrom("postgres", "mysql"),
});
const sweep = fc.constant({ act: "sweep" as const });
const any = fc.oneof(
  { weight: 2, arbitrary: queue },
  { weight: 4, arbitrary: claim },
  { weight: 2, arbitrary: beat },
  { weight: 3, arbitrary: report },
  { weight: 2, arbitrary: sweep },
);
const groups: fc.Arbitrary<Act[]> = fc.oneof(
  { weight: 4, arbitrary: any.map((one) => [one]) },
  { weight: 3, arbitrary: fc.array(queue, { minLength: 2, maxLength: 6 }) },
  // Four workers or more, at the same tasks.
  { weight: 3, arbitrary: fc.array(claim, { minLength: 4, maxLength: 8 }) },
  { weight: 4, arbitrary: fc.array(any, { minLength: 2, maxLength: 8 }) },
  // A task's end from two sides: reported twice, or as it is swept.
  {
    weight: 2,
    arbitrary: fc
      .tuple(report, report, fc.boolean())
      .map(([one, two, swept]) => [
        one,
        { ...two, task: one.task },
        ...(swept ? [{ act: "sweep" as const }] : []),
      ]),
  },
);

// ----- What it runs on

interface Change {
  task: string;
  was: string | null;
  became: string;
  /** Its wait for a worker was over at that moment. */
  late: boolean;
  /** How long it had not been heard from, at that moment. */
  silent: number | null;
  worker: string | null;
}

let testDb: TestDatabase;
let database: Database;
let kernel: Kernel;
/** What each worker asks: a replica of its own, with connections of its own. */
let replicas: { database: Database; kernel: Kernel }[];
let ids: string[];
let scopes: Parameters<typeof claimTask>[1][];
const places = {} as Record<Place, { tenantId: string; workspaceId: string }>;
/** What the platform logged as an error or a warning: nothing here should. */
const logged: string[] = [];
/** The work of a task's end that was asked for, by task: once each, whatever ends it. */
const endings = new Map<string, { asked: number; after: number }>();
const BREAKS = "breaks";

const log = new Proxy({} as FastifyBaseLogger, {
  get: (_, level) => (fields: { err?: Error }, words: string) => {
    if (level !== "error" && level !== "warn") return;
    if (fields.err?.message !== BREAKS) logged.push(`${words} ${fields.err ?? ""}`);
  },
});

beforeAll(async () => {
  testDb = await createTestDatabase();
  const open = (maxConnections: number) =>
    new Database({ connectionString: testDb.connectionString, maxConnections });
  database = open(4);
  await database.migrate();
  await database.queue.start();
  kernel = createKernel(database, new MemoryObjectStore(), "1.2.3", testConfig(), log);
  replicas = WORKERS.map(() => {
    const own = open(2);
    return { database: own, kernel: { ...kernel, db: own.router.platform() } };
  });

  const { db } = kernel;
  const tenants = { a: newId(), b: newId() };
  for (const [slug, id] of Object.entries(tenants))
    await db.insertInto("tenant").values({ id, slug, name: slug }).execute();
  for (const place of ["a1", "a2", "b1"] as const) {
    const at = { tenantId: tenants[place[0] as "a" | "b"], workspaceId: newId() };
    places[place] = at;
    await db
      .insertInto("workspace")
      .values({ id: at.workspaceId, tenant_id: at.tenantId, slug: place, name: place, type: "dev" })
      .execute();
  }
  const credentials = new Map<string, string>();
  scopes = [];
  for (const { tenant, credential, only, pool } of WORKERS) {
    const at = {
      tenantId: tenants[tenant],
      workspaceId: only && places[only].workspaceId,
      pool,
    };
    if (!credentials.has(credential)) {
      const { row } = await createWorkerCredential(db, { ...at, name: credential });
      credentials.set(credential, row.id);
    }
    scopes.push({ ...at, credentialId: credentials.get(credential) as string });
  }

  // Each change of a task's status, written down in the transaction that makes it, with what was
  // true at that moment. A change of a task that has ended is written down whatever it changes, but
  // for when it was heard from: a heartbeat that meets the end may still write that.
  await sql`
    create table task_change (
      n bigserial, task uuid, was text, became text, late boolean, silent float8, worker uuid)
  `.execute(db);
  await sql`create table task_ended (task uuid, status text)`.execute(db);
  await sql`
    create function note_task_change() returns trigger language plpgsql as $$
    begin
      if tg_op = 'INSERT' then
        insert into task_change (task, became) values (new.id, new.status);
      elsif old.status is distinct from new.status or (old.status in ('succeeded', 'failed')
        and to_jsonb(old) - 'last_heartbeat_at' is distinct from to_jsonb(new) - 'last_heartbeat_at')
      then
        insert into task_change (task, was, became, late, silent, worker)
        values (new.id, old.status, new.status, old.expires_at <= now(),
          extract(epoch from now() - old.last_heartbeat_at) * 1000, new.worker_id);
      end if;
      return null;
    end $$
  `.execute(db);
  await sql`
    create trigger note_task_change after insert or update on task
    for each row execute function note_task_change()
  `.execute(db);

  // What a kind does as its task ends is the test's: it is written with the end, or breaks.
  for (const kind of TASK_KINDS) {
    onTaskEnded(kind, async (_kernel, task, ended, trx) => {
      const seen = endings.get(task.id) ?? { asked: 0, after: 0 };
      endings.set(task.id, seen);
      seen.asked += 1;
      await sql`insert into task_ended values (${task.id}, ${task.status})`.execute(trx);
      if ("error" in ended && ended.error.described === BREAKS) throw new Error(BREAKS);
      return async () => {
        seen.after += 1;
      };
    });
  }
}, 60_000);

afterAll(async () => {
  for (const one of replicas ?? []) await one.database.close();
  await database?.close();
  await testDb?.drop();
});

// ----- A sequence against the real tables

class Real {
  /** The tasks' IDs, in the order of the model's. */
  ids: string[] = [];
  #seen = 0;

  static async start() {
    const { db } = kernel;
    await sql`truncate task, task_change, task_ended restart identity`.execute(db);
    await db.deleteFrom("worker").execute();
    endings.clear();
    logged.length = 0;
    ids = WORKERS.map(() => randomUUID());
    for (const [at, worker] of WORKERS.entries()) {
      const args = [ids[at] as string, "test", undefined, worker.reads, worker.kinds] as const;
      await seeWorker(kernel, scopes[at] as (typeof scopes)[number], ...args);
    }
    return new Real();
  }

  /** The changes since this was asked last, in the order they were made. */
  async changes(): Promise<Change[]> {
    const { rows } = await sql<Change & { n: string }>`
      select * from task_change where n > ${this.#seen} order by n
    `.execute(kernel.db);
    this.#seen = Number(rows.at(-1)?.n ?? this.#seen);
    return rows;
  }

  rows() {
    return kernel.db.selectFrom("task").selectAll().orderBy("created_at").execute();
  }

  async pass(ms: number) {
    const by = sql`make_interval(secs => ${ms / 1000})`;
    await sql`
      update task set created_at = created_at - ${by}, expires_at = expires_at - ${by},
        started_at = started_at - ${by}, last_heartbeat_at = last_heartbeat_at - ${by}
      where status in ('queued', 'running')
    `.execute(kernel.db);
    await sql`update worker set last_seen_at = last_seen_at - ${by}`.execute(kernel.db);
  }
}

/** Does an act as its worker, and says what it was about and whether it was refused. */
async function perform(act: Act, model: Model, real: Real): Promise<Done> {
  if (act.act === "sweep") {
    await sweepTasks(kernel);
    return act;
  }
  if (act.act === "queue") {
    const task = { ...places[act.place], pool: act.pool, kind: act.kind, request: {} };
    const made = await queueTask(kernel.db, { ...task, connector: act.connector });
    return { ...act, on: real.ids.push(made.id) - 1 };
  }
  if (act.act === "claim") {
    const worker = WORKERS[act.by] as Worker;
    const got = await claimTask(
      replicas[act.by]?.kernel as Kernel,
      scopes[act.by] as (typeof scopes)[number],
      ids[act.by] as string,
      worker.kinds,
      undefined,
      worker.reads,
    );
    return { ...act, got: got?.id };
  }
  const on = act.task % Math.max(1, model.tasks.length);
  const task = model.tasks[on];
  if (!task) return act;
  const as = act.by === -1 ? (task.holder ?? 0) : act.by;
  const asked = [
    replicas[as]?.kernel as Kernel,
    scopes[as] as (typeof scopes)[number],
    real.ids[on] as string,
  ] as const;
  const said =
    act.act === "beat"
      ? beatTask(...asked)
      : endTask(
          ...asked,
          act.breaks && "error" in act.outcome
            ? { error: { ...act.outcome.error, described: BREAKS } }
            : act.outcome,
        );
  const refused = await said.then(
    () => false,
    (error: { statusCode?: number }) => {
      if (error.statusCode !== 409 && error.statusCode !== 404) throw error;
      return true;
    },
  );
  return { ...act, by: as, on, refused };
}

// ----- What may come of a group

/** Holds what a group did to the rules, and brings the model to where the tables are. */
async function check(model: Model, real: Real, did: Done[]) {
  const alone = did.length === 1;
  const swept = did.some((one) => one.act === "sweep");
  const claims = did.filter((one) => one.act === "claim");
  const changes = await real.changes();
  const rows = await real.rows();
  const work = await sql<{ task: string; status: string }>`select * from task_ended`.execute(
    kernel.db,
  );
  expect(logged).toEqual([]);

  // What was queued is there, and waits as long as its kind does.
  for (const one of did.filter((one) => one.act === "queue")) {
    const source = SOURCE_TASK_KINDS.includes(one.kind);
    model.tasks[one.on as number] = {
      kind: one.kind,
      place: one.place,
      pool: one.pool,
      connector: source ? one.connector : null,
      state: "queued",
      left: WAITS[one.kind],
      silent: 0,
    };
  }
  expect(new Set(rows.map((row) => row.id))).toEqual(new Set(real.ids));

  const before = model.tasks.map((task) => ({ ...task }));
  const lasts = before.map((task) => task.state === "queued" && waitsOn(model, task));
  // A worker that is heard from in this group may be the reason that one waits on.
  for (const one of did) {
    if (one.act === "beat" && !one.refused && one.on !== undefined) {
      // Heard from is the worker that has the task, whoever of its credential said so.
      const { holder } = model.tasks[one.on] as Task;
      if (holder !== undefined) model.heard[holder] = 0;
    }
  }
  const mayLast = before.map((task) => task.state === "queued" && waitsOn(model, task));
  // Oldest first, as `created_at` has it: what was queued in one group has no order of its own.
  const age = new Map(rows.map((row, at) => [real.ids.indexOf(row.id), at]));

  for (const [on, task] of model.tasks.entries()) {
    const was = before[on] as Task;
    const id = real.ids[on] as string;
    const row = rows.find((one) => one.id === id) as (typeof rows)[number];
    const about = did.filter((one) => one.on === on);
    const said = `task ${on}, a ${task.kind}`;
    const path = changes.filter((one) => one.task === id && one.was !== null);

    // It has ended: nothing changes it, and nothing more is done for it.
    if (was.state === "ended") {
      expect(path, `${said}, which had ended, was changed`).toEqual([]);
      expect(JSON.stringify(row), `${said}, which had ended`).toBe(was.end);
      for (const one of about) {
        if (one.act === "claim") expect.unreachable(`${said}, which had ended, was handed out`);
        if (one.act === "beat" || one.act === "report") expect(one.refused, said).toBe(true);
      }
      continue;
    }

    // Handed to one worker, and only while it was queued and its wait was not over.
    const takers = claims.filter((one) => one.on === on);
    const taken = path.filter((one) => one.became === "running");
    expect(taken.length, `${said} was handed out twice`).toBeLessThanOrEqual(1);
    expect(takers.length, `${said} was handed to this many workers`).toBe(taken.length);
    if (taken[0]) {
      expect(taken[0].was, `${said} was handed out`).toBe("queued");
      expect(taken[0].late, `${said} was handed out after its wait was over`).toBe(false);
      if (was.left <= 0) expect(swept && mayLast[on], `${said} was not given more time`).toBe(true);
      const { by } = takers[0] as Done & { by: number };
      expect(mayTake(WORKERS[by] as Worker, task), `worker ${by} may take ${said}`).toBe(true);
      expect(taken[0].worker, said).toBe(ids[by]);
      task.state = "running";
      task.holder = by;
      task.silent = 0;
    }

    // Heard from: by the worker that has it, while it has it.
    const beats = about.filter((one) => one.act === "beat");
    const reports = about.filter((one) => one.act === "report");
    for (const one of [...beats, ...reports]) {
      // The worker that took it in this same group may have said so already.
      const allowed = mayReport(WORKERS[one.by] as Worker, task);
      if (!allowed) expect(one.refused, `${said} let worker ${one.by} ${one.act}`).toBe(true);
      else if (alone) expect(one.refused, `${said} refused its worker's ${one.act}`).toBe(false);
    }
    const heard = beats.filter((one) => !one.refused);
    if (heard.length > 0) task.silent = 0;

    // Ended once, by a report of its worker, or by a sweep that had a reason to.
    const ends = path.filter((one) => one.became !== "running");
    expect(ends.length, `${said} ended this many times`).toBeLessThanOrEqual(1);
    const end = ends[0];
    const accepted = reports.filter((one) => !one.refused) as Extract<Done, { act: "report" }>[];
    if (accepted.length > 0) expect(end, `${said} did not end as it was reported`).toBeDefined();
    if (end) {
      const kept = JSON.stringify(
        row.status === "succeeded" ? { result: row.result } : { error: row.error },
      );
      const words = (row.error as { message?: string } | null)?.message;
      const bySweep =
        end.was === "queued" ? /^No worker took it in time/ : /^Its worker stopped responding/;
      const byReport = accepted.some((one) => {
        const what =
          one.breaks && "error" in one.outcome
            ? { error: { ...one.outcome.error, described: BREAKS } }
            : one.outcome;
        // Compared as Postgres gives JSON back: it orders the keys of an object its own way.
        try {
          expect(JSON.parse(kept)).toEqual(JSON.parse(JSON.stringify(storable(what))));
          return true;
        } catch {
          return false;
        }
      });
      if (!byReport) {
        expect(swept, `${said} ended as nobody said: ${kept}`).toBe(true);
        expect(words, `${said}, ${end.was}, was swept`).toMatch(bySweep);
        if (end.was === "running") {
          expect(
            was.silent,
            `${said} was failed for a silence that is not its worker's`,
          ).toBeGreaterThan(SILENT);
        }
        if (end.was === "queued") {
          expect(end.late, `${said} was failed before its wait was over`).toBe(true);
          expect(lasts[on], `${said} was failed while a worker of its pool is there`).toBe(false);
        } else if (!(isKnown("heardAsSwept") && heard.length > 0)) {
          expect(end.silent, `${said} was failed though it was heard from`).toBeGreaterThan(SILENT);
        }
      }
      // What its kind does then is asked for once, and is there with the end, or not at all.
      const breaks = (row.error as { described?: string } | null)?.described === BREAKS;
      const done = work.rows.filter((one) => one.task === id).map((one) => one.status);
      expect(endings.get(id), said).toEqual({ asked: 1, after: breaks ? 0 : 1 });
      expect(done, said).toEqual(breaks ? [] : [row.status]);
      expect(row.finished_at, said).not.toBeNull();
      task.state = "ended";
      task.end = JSON.stringify(row);
    } else expect(endings.get(id), said).toBeUndefined();

    // Not beaten in time, or not taken in time: a sweep that nothing else met ends it.
    if (swept && about.length === 0 && !end) {
      if (was.state === "running") {
        expect(was.silent, `${said} was silent and not swept`).toBeLessThan(SILENT);
      } else if (was.left <= 0) {
        expect(mayLast[on], `${said} waited too long and was not swept`).toBe(true);
      }
    }
    // More time, for a copy whose workers are there. A claim in the group may have met it before.
    if (swept && task.kind === "extract" && was.state === "queued" && was.left <= 0) {
      if (lasts[on]) task.left = WAITS_ON;
      else if (mayLast[on]) task.left = row.expires_at.getTime() - Date.now();
    }

    // The row says what the model says.
    const state = row.status === "succeeded" || row.status === "failed" ? "ended" : row.status;
    expect(state, said).toBe(task.state);
    expect(row.attempt, `${said}: how often it was handed out`).toBe(+(task.holder !== undefined));
    expect(row.worker_id, said).toBe(task.holder === undefined ? null : ids[task.holder]);
  }

  for (const one of did) {
    if (one.act !== "claim") continue;
    // Who asks takes the oldest there is for them, and goes without only when there is none.
    const worker = WORKERS[one.by] as Worker;
    const place = one.on === undefined ? Number.POSITIVE_INFINITY : (age.get(one.on) as number);
    const passedOver = model.tasks.findIndex(
      (task, on) =>
        task.state === "queued" &&
        (before[on] as Task).left > 0 &&
        // What was queued in the same moment may not have been there yet.
        !did.some((other) => other.act === "queue" && other.on === on) &&
        mayTake(worker, task) &&
        (age.get(on) as number) < place,
    );
    expect(passedOver, `worker ${one.by} was given task ${one.on}, and one was passed over`).toBe(
      -1,
    );
  }
}

class Group implements fc.AsyncCommand<Model, Real> {
  constructor(readonly acts: Act[]) {}
  check = () => true;
  async run(model: Model, real: Real) {
    const did = await Promise.all(this.acts.map((act) => perform(act, model, real)));
    // Known by its place once all is done: a task can be taken before its queueing is answered.
    for (const one of did) if (one.got) one.on = real.ids.indexOf(one.got);
    await check(model, real, did);
  }
  toString = () => `at once(${this.acts.map((one) => JSON.stringify(one)).join(", ")})`;
}

class Pass implements fc.AsyncCommand<Model, Real> {
  constructor(readonly steps: number) {}
  check = () => true;
  async run(model: Model, real: Real) {
    const ms = this.steps * STEP;
    await real.pass(ms);
    for (const task of model.tasks) {
      task.left -= ms;
      task.silent += ms;
    }
    model.heard = model.heard.map((ago) => ago + ms);
  }
  toString = () => `${(this.steps * STEP) / 1000} s pass`;
}

/** The platform could write nothing for a while, and says so before it sweeps again. */
class Away implements fc.AsyncCommand<Model, Real> {
  constructor(readonly steps: number) {}
  check = () => true;
  async run(model: Model, real: Real) {
    await new Pass(this.steps).run(model, real);
    await forgiveSilentRuns(kernel);
    // No worker could be heard: what each has in progress has its time again.
    if (!isKnown("silentWhileAway")) for (const task of model.tasks) task.silent = 0;
    await new Group([{ act: "sweep" }]).run(model, real);
  }
  toString = () => `nothing is written for ${(this.steps * STEP) / 1000} s`;
}

const commands = fc.commands(
  [
    groups.map((acts) => new Group(acts)),
    groups.map((acts) => new Group(acts)),
    groups.map((acts) => new Group(acts)),
    fc.constantFrom(1, 1, 2, 3, 3, 6, 28, 164).map((steps) => new Pass(steps)),
    fc.constantFrom(1, 3).map((steps) => new Away(steps)),
  ],
  { maxCommands: 24, size: "max" },
);

test(
  "a task is taken by one worker, ends once, and is never lost, whatever is done at once",
  async () => {
    await fc.assert(
      fc.asyncProperty(commands, async (all) => {
        const model: Model = { tasks: [], heard: WORKERS.map(() => 0) };
        const real = await Real.start();
        await fc.asyncModelRun(() => ({ model, real }), all);
        // Two hours without anybody: whatever was left has ended, each task once, and none is lost.
        await new Pass(330).run(model, real);
        await new Group([{ act: "sweep" }]).run(model, real);
        expect(model.tasks.map((task) => task.state)).toEqual(real.ids.map(() => "ended"));
        const { rows } = await sql<{ n: string }>`
          select count(*) as n from task_change where became in ('succeeded', 'failed')
          group by task
        `.execute(kernel.db);
        expect(rows.map((row) => Number(row.n))).toEqual(real.ids.map(() => 1));
      }),
      runs(60),
    );
  },
  PROPERTY_TIMEOUT * 2,
);
