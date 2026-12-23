import { CompiledQuery, sql } from "@volvel/db";
import { fc, PROPERTY_TIMEOUT, runs } from "@volvel/manifest/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { loadCatalog, workspaceSchema } from "./kernel/data/apply.js";
import { changeMarks } from "./kernel/data/marks.js";
import { reapDeadRuns } from "./kernel/execution/runs.js";
import {
  cancelPipelineRun,
  MODELS_QUEUE,
  type PipelineStart,
  type RetryChoice,
  retryPipelineRun,
  runModelJobs,
  runModels,
  settleModelJobs,
  startChangedModels,
} from "./kernel/pipelines.js";
import { startTestApp, type TestApp, testConfig } from "./testing.js";
import { manifest, place } from "./testing-flows.js";

/**
 * The pipeline runner against a small model of its rules (#658; decisions 0014 and 0019).
 * fast-check chooses a sequence of commands. Each is given to the real runner, on a real Postgres,
 * and to the model. After each one, the two must agree, and the rules must hold in the tables.
 *
 * A run is held where a test cannot time it: as it writes its first row, and in its commit. Each
 * waits there for a lock of the test's, so a command always meets a run at a known place.
 * What the runner may choose itself, such as which queued run it starts first, the model reads
 * from the tables, and checks that it was allowed.
 *
 * A new status or a new way to start, stop or end a run gets a command here.
 */

/**
 * The rules that an open issue breaks, by its number: what is then not tried, or not asked for.
 * The pull request that fixes the issue takes its line out.
 */
const KNOWN: Record<number, (what: "retry" | "retry all" | "wait", pipe: Pipe) => boolean> = {
  1395: (what, { start }) => what === "retry all" && start.slices !== undefined,
  1587: (what, pipe) => what !== "wait" && pipe.canceled && !isDone(pipe),
  1588: (what, pipe) => what === "wait" && pipe.busy === true,
};
const known = (what: "retry" | "retry all" | "wait", pipe: Pipe) =>
  Object.values(KNOWN).some((shows) => shows(what, pipe));

// The graph: `events` -> a -> b -> d -> e <- `other`, and a -> c -> d.

const A = "p/a";
const B = "p/b";
const C = "p/c";
const D = "p/d";
const E = "q/e";
const PATHS = [A, B, C, D, E];
/** The models that each model reads. */
const READS: Record<string, string[]> = { [A]: [], [B]: [A], [C]: [A], [D]: [B, C], [E]: [D] };
/** The models that read by a day, so that a backfill cuts them into slices. */
const BY_DAY = [A, B, D];
/** The models that start when an input changes, and their inputs. */
const ON_INPUTS: Record<string, string[]> = { [A]: ["events"], [E]: ["other", D] };

const PAUSES = [...PATHS, "p"];
const REPLICA = 4;
const day = (n: number) => `2026-01-0${n}`;

// The model.

const GOOD = ["succeeded", "skipped"];
const BAD = ["failed", "tests_failed", "blocked"];
const RETRIED = [...BAD, "cancelled"];

interface Run {
  path: string;
  slice: number | null;
  /** `pending` is waiting or queued. */
  status: string;
  /** Where it is held, or that another replica runs it, which the test plays. */
  at?: "write" | "commit" | "elsewhere";
  /** The writes of its inputs that it had read, once it read them or a trigger started it. */
  marks?: Record<string, number> | undefined;
  /** It ended for a reason of the instance's, so it did not try the change it was for. */
  untried?: boolean;
  /** When it ended, among all runs. */
  ended?: number;
}
interface Pipe {
  id: string;
  runs: Run[];
  canceled: boolean;
  start: Start;
  retryOf: string | null;
  /** It had a run that is queued or running, as the tables last said. */
  busy?: boolean;
}
type Start = Partial<PipelineStart> & { models: string[] };

interface Model {
  pipes: Pipe[];
  writes: Record<string, number>;
  paused: Set<string>;
  /**
   * The most that may run at once. A run keeps the limit that it was queued with, so while the
   * runs of before a change wait, both hold: no more than `most`, and `least` are not kept waiting.
   */
  limit: { most: number; least: number };
  clock: number;
}

const keyOf = (one: { path: string; slice: number | null }) =>
  one.slice === null ? one.path : `${one.path}#${one.slice}`;
const isDone = (pipe: Pipe) =>
  pipe.runs.every((one) => one.status !== "pending" && one.status !== "running");
const every = (model: Model) => model.pipes.flatMap((pipe) => pipe.runs);
const holds = (model: Model, path: string) =>
  [...model.paused].some((one) => path === one || path.startsWith(`${one}/`));

/** Every model on a way from these, down to what reads them or up to what they read. */
function reach(from: string[], way: "down" | "up", within = PATHS): string[] {
  const found = new Set(from);
  for (let before = -1; before !== found.size; ) {
    before = found.size;
    for (const path of within)
      for (const read of READS[path] as string[]) {
        if (!within.includes(read)) continue;
        if (way === "down" && found.has(read)) found.add(path);
        if (way === "up" && found.has(path)) found.add(read);
      }
  }
  return [...found];
}

/** What a start runs, as decisions 0014 §2 and 0019 §6 say. */
function planned(model: Model, start: Start): Run[] {
  const asked = start.pipeline
    ? PATHS.filter((path) => path.startsWith(`${start.pipeline}/`))
    : start.models;
  let chosen = asked;
  if (start.to?.length) {
    const up = reach(start.to, "up");
    chosen = reach(asked, "down").filter((path) => up.includes(path));
  } else if (start.downstream || start.upstream) {
    chosen = [
      ...(start.downstream ? reach(asked, "down") : []),
      ...(start.upstream ? reach(asked, "up") : []),
    ];
  }
  const automatic = start.trigger?.type === "schedule" || start.trigger?.type === "inputs";
  const days = start.range
    ? Number(start.range.to.slice(-2)) - Number(start.range.from.slice(-2)) + 1
    : 0;
  return PATHS.filter((path) => chosen.includes(path)).flatMap((path) => {
    const slices = !start.range
      ? [null]
      : start.slices
        ? (start.slices[path] ?? [null])
        : BY_DAY.includes(path)
          ? Array.from({ length: days }, (_, at) => at)
          : [null];
    const byName = !automatic && !start.pipeline && asked.includes(path);
    const status = !byName && holds(model, path) ? "skipped" : "pending";
    return slices.map((slice): Run => ({ path, slice, status }));
  });
}

/** What a run waits for: the same days of what it reads, and the slices of its own before it. */
const waitsFor = (pipe: Pipe, run: Run) =>
  pipe.runs.filter((one) =>
    one.path === run.path
      ? one.slice !== null && run.slice !== null && one.slice < run.slice
      : READS[run.path]?.includes(one.path) &&
        (one.slice === null || run.slice === null || one.slice === run.slice),
  );

function end(model: Model, run: Run, status: string, untried = false) {
  Object.assign(run, { status, untried, ended: ++model.clock, at: undefined });
}
/** A run that did not succeed blocks what waits for it, and that blocks the rest. */
function block(model: Model, pipe: Pipe) {
  for (let again = true; again; ) {
    again = false;
    for (const run of pipe.runs) {
      if (run.status !== "pending") continue;
      if (!waitsFor(pipe, run).some((one) => RETRIED.includes(one.status))) continue;
      end(model, run, "blocked");
      again = true;
    }
  }
}
function statusOf(pipe: Pipe): string {
  const of = pipe.runs.map((one) => one.status);
  const allGood = of.every((one) => GOOD.includes(one));
  if (!isDone(pipe)) return pipe.canceled ? "cancelled" : "running";
  if (pipe.canceled && !allGood) return "cancelled";
  return of.some((one) => BAD.includes(one)) ? "failed" : "succeeded";
}

/** Whether a change of its inputs starts a model now (decision 0014 §5 and its amendment). */
function isDue(model: Model, path: string): boolean {
  const mine = every(model).filter((one) => one.path === path && one.slice === null);
  if (holds(model, path) || mine.some((one) => ["pending", "running"].includes(one.status)))
    return false;
  const last = (of: Run[]) => of.sort((a, b) => (b.ended ?? 0) - (a.ended ?? 0))[0]?.marks;
  const good = last(mine.filter((one) => one.status === "succeeded"));
  const tried = last(
    mine.filter((one) => RETRIED.includes(one.status) && one.marks && !one.untried),
  );
  return (ON_INPUTS[path] as string[]).some(
    (input) => good?.[input] !== model.writes[input] && tried?.[input] !== model.writes[input],
  );
}
const marksOf = (model: Model, path: string) =>
  Object.fromEntries((ON_INPUTS[path] ?? []).map((input) => [input, model.writes[input] ?? 0]));

// The real runner.

let t: TestApp;
let p: Awaited<ReturnType<typeof place>>;
/** One connection of the platform's, kept to the end: it holds the locks. */
let held: TestApp["db"];
let letGo = () => {};
const ask = <Row = unknown>(text: string, values: unknown[] = []) =>
  held.executeQuery<Row>(CompiledQuery.raw(text, values));
const HELD = { write: 20261223, commit: 20261224 };

const data = async () => (await t.kernel.data.forTenant(p.tenant)).owner;
const tables = async () =>
  new Map((await loadCatalog(await data(), p.workspace)).map((one) => [one.name, one]));
const tableOf = async (path: string) =>
  sql.id(workspaceSchema(p.workspace), (await tables()).get(path)?.physicalName as string);
const change = async (table: string) => {
  await sql`insert into ${await tableOf(table)} (id, day, n) select gen_random_uuid(), d, 1
    from generate_series(date '2026-01-01', '2026-01-04', '1 day') d`.execute(await data());
};

beforeAll(async () => {
  t = await startTestApp({
    maxConnections: 12,
    config: {
      limits: {
        ...testConfig().limits,
        modelRunsPerReplica: REPLICA,
        modelPoolSize: REPLICA + 1,
      },
    },
  });
  const columns = { day: { type: "date" }, n: { type: "integer" } };
  const model = (path: string, from: string) =>
    manifest("model", path, {
      sql: `select day, n from ${from}`,
      writeMode: "replace",
      tests: [{ type: "not_null", column: "n" }],
      ...(BY_DAY.includes(path) ? { incremental: { by: "day" } } : {}),
      ...(ON_INPUTS[path] ? { triggers: [{ type: "inputs" }] } : {}),
    });
  await place(t, [
    manifest("table", "events", { columns }),
    manifest("table", "other", { columns }),
    model(A, "events"),
    model(B, `"${A}"`),
    model(C, `"${A}"`),
    model(D, `"${B}" where exists (select 1 from "${C}")`),
    model(E, `"${D}" where exists (select 1 from other)`),
  ]).then((made) => {
    p = made;
  });
  await change("events");
  await change("other");
  // Each table has rows from here on, so that each run writes one, and is held at it.
  await runModels(t.kernel, { ...by, workspaceId: p.workspace, models: [A], downstream: true });
  for (let at = 0; at < PATHS.length; at += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
  }
  const db = await data();
  await sql`create table public.vx_held (place int primary key, table_id text, outcome text)`.execute(
    db,
  );
  await sql`create function public.vx_hold_write() returns trigger language plpgsql
    security definer set lock_timeout = 0 as $$
    declare said text;
    begin
      perform pg_catalog.pg_advisory_xact_lock_shared(${sql.lit(HELD.write)}, tg_argv[0]::int);
      select outcome into said from public.vx_held where place = tg_argv[0]::int;
      if said = 'failed' then raise exception 'held' using errcode = '22000'; end if;
      if said = 'interrupted' then raise exception 'held' using errcode = '40001'; end if;
      if said = 'tests_failed' then
        new := pg_catalog.jsonb_populate_record(new,
          pg_catalog.jsonb_build_object(tg_argv[1], null));
      end if;
      return new;
    end $$`.execute(db);
  await sql`create function public.vx_hold_commit() returns trigger language plpgsql
    security definer set lock_timeout = 0 as $$
    begin
      if pg_catalog.current_setting('application_name') = 'volvel-models' then
        perform pg_catalog.pg_advisory_xact_lock_shared(${sql.lit(HELD.commit)}, place)
          from public.vx_held where table_id = new.table_id::text;
      end if;
      return new;
    end $$`.execute(db);
  await sql`create constraint trigger vx_hold after insert on public.data_model_write
    deferrable initially deferred for each row execute function public.vx_hold_commit()`.execute(
    db,
  );
  for (const [at, path] of PATHS.entries()) {
    const table = (await tables()).get(path);
    const n = table?.columns.find((one) => one.name === "n");
    const physical = (n as unknown as { physicalName: string }).physicalName;
    await sql`insert into public.vx_held values (${at}, ${table?.id}, 'succeeded')`.execute(db);
    await sql`create trigger vx_hold before insert on ${await tableOf(path)} for each row
      execute function public.vx_hold_write(${sql.lit(String(at))}, ${sql.lit(physical)})`.execute(
      db,
    );
  }
  await new Promise<void>((ready, failed) => {
    t.db
      .connection()
      .execute((one) => {
        held = one;
        ready();
        return new Promise<void>((done) => {
          letGo = done;
        });
      })
      .catch(failed);
  });
}, 120_000);

afterAll(async () => {
  if (held) await ask("select pg_advisory_unlock_all()");
  if (t) await settleModelJobs(t.kernel);
  letGo();
  await t?.stop();
});

const by = {
  trigger: { type: "manual" as const },
  startedBy: { type: "user", id: null },
  from: "api" as const,
};

const hold = (how: "lock" | "unlock", at: keyof typeof HELD, path: string) =>
  ask(`select pg_advisory_${how}($1, $2)`, [HELD[at], PATHS.indexOf(path)]);

/** What the tables say, in one statement, so that it is of one moment. */
interface Told {
  id: string;
  status: string;
  ended: string | null;
  retry_of: string | null;
  full: boolean;
  from: string | null;
  to: string | null;
  runs: {
    id: string;
    path: string;
    slice: number | null;
    status: string;
    ended: string | null;
    code: string | null;
    mode: string;
    from: string | null;
    until: string | null;
    given: number | null;
  }[];
}
async function told(): Promise<Told[]> {
  const { rows } = await ask<Told>(
    `select p.id, p.status, p.finished_at::text as ended, p.retry_of, p.full_refresh as full,
      p.range_from::text as "from", p.range_to::text as "to",
      (select jsonb_agg(jsonb_build_object('id', m.id, 'path', m.model_path, 'slice', m.slice,
        'status', m.status, 'ended', m.finished_at, 'code', m.error->>'code', 'mode', m.write_mode,
        'from', m.window_from, 'until', m.window_to, 'given', m.rows_given) order by m.position)
        from model_run m where m.pipeline_run_id = p.id) as runs
    from pipeline_run p where p.workspace_id = $1 order by p.id`,
    [p.workspace],
  );
  return rows;
}
/** Which models are held, and where. */
async function heldNow(): Promise<{ path: string; at: "write" | "commit" }[]> {
  const { rows } = await ask<{ class: string; place: string }>(
    `select distinct classid::text as class, objid::text as place from pg_locks
      where locktype = 'advisory' and not granted and classid in ($1, $2)
        and database = (select oid from pg_database where datname = current_database())`,
    [HELD.write, HELD.commit],
  );
  return rows.map((one) => ({
    path: PATHS[Number(one.place)] as string,
    at: Number(one.class) === HELD.write ? "write" : "commit",
  }));
}

/** Asks again until what is asked holds, because a run's end is told to others in the background. */
async function soon(ask: () => Promise<void>, ms = 5000) {
  const until = Date.now() + ms;
  for (;;) {
    try {
      return await ask();
    } catch (error) {
      if (Date.now() > until || error instanceof Broken) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

/** A rule that holds at every moment is broken: waiting does not mend it. */
class Broken extends Error {}
const must = (ok: boolean, rule: string, seen?: unknown) => {
  if (!ok) throw new Broken(seen === undefined ? rule : `${rule}: ${JSON.stringify(seen)}`);
};

/** What had ended, as it was first seen: nothing that ended changes. */
const endings = new Map<string, string>();

/** The rules that hold at every moment, whatever the model says. */
function rules(now: Told[]) {
  const going = new Map<string, number>();
  for (const pipe of now) {
    must(
      new Set(pipe.runs.map(keyOf)).size === pipe.runs.length,
      "a pipeline run has one run of a model, or one for each slice",
      pipe.runs.map(keyOf),
    );
    for (const run of pipe.runs) {
      if (["queued", "running"].includes(run.status))
        going.set(run.path, (going.get(run.path) ?? 0) + 1);
      must(
        (run.ended === null) === ["waiting", "queued", "running"].includes(run.status),
        "a model run has an end when it ended",
        run,
      );
    }
    for (const one of [pipe, ...pipe.runs]) {
      if (one.ended === null) continue;
      const said = JSON.stringify([one.status, one.ended]);
      const before = endings.get(one.id) ?? said;
      must(before === said, "what ended ends once", { before, said });
      endings.set(one.id, said);
    }
    if (pipe.ended !== null)
      must(
        pipe.runs.every((one) => one.ended !== null),
        "a pipeline run ends after all its model runs",
        pipe,
      );
  }
  for (const [path, count] of going)
    must(count <= 1, "one run of a model is queued or running at a time", { path, count });
}

/** The rules, and that the tables say what the model says. */
async function agree(model: Model) {
  await soon(async () => {
    const now = await told();
    rules(now);
    expect(
      now.map((pipe) => ({
        id: pipe.id,
        status: pipe.status,
        ended: pipe.ended !== null,
        retryOf: pipe.retry_of,
        full: pipe.full,
        range: pipe.from === null ? null : [pipe.from, pipe.to],
        runs: Object.fromEntries(
          pipe.runs.map((one) => [
            keyOf(one),
            ["waiting", "queued"].includes(one.status) ? "pending" : one.status,
          ]),
        ),
      })),
    ).toEqual(
      model.pipes.map((pipe) => ({
        id: pipe.id,
        status: statusOf(pipe),
        ended: isDone(pipe),
        retryOf: pipe.retryOf,
        full: pipe.start.fullRefresh ?? false,
        range: pipe.start.range ? [pipe.start.range.from, pipe.start.range.to] : null,
        runs: Object.fromEntries(pipe.runs.map((one) => [keyOf(one), one.status])),
      })),
    );
    for (const pipe of now)
      for (const run of pipe.runs) {
        if (run.status !== "succeeded" || run.code === "record_lost") continue;
        if (run.slice !== null) {
          const first = Number(pipe.from?.slice(-2)) + run.slice;
          must(
            run.from === day(first) && run.until === day(first + 1),
            "a slice reads its own days",
            run,
          );
        } else if (pipe.full) {
          must(run.from === null && run.mode === "replace", "a full refresh reads all", run);
        }
      }
  });
}

/** Adds a pipeline run that the runner made to the model. */
function made(model: Model, id: string, start: Start, retryOf: string | null = null) {
  model.pipes.push({ id, start, retryOf, canceled: false, runs: planned(model, start) });
  model.pipes.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Tells the model which waiting runs have started, and checks that each was allowed to. */
function started(model: Model, now: Told[], at: (path: string) => Run["at"]) {
  let some = false;
  for (const pipe of model.pipes) {
    const real = now.find((one) => one.id === pipe.id);
    for (const run of pipe.runs) {
      const is = real?.runs.find((one) => keyOf(one) === keyOf(run))?.status;
      if (is === "queued" || is === "running")
        must(
          run.status === "running" || waitsFor(pipe, run).every((one) => GOOD.includes(one.status)),
          "a model runs after every model that it waits for",
          { run, waits: waitsFor(pipe, run) },
        );
      if (is !== "running" || run.status !== "pending") continue;
      some = true;
      Object.assign(run, { status: "running", at: at(run.path), marks: marksOf(model, run.path) });
    }
  }
  const running = every(model).filter((one) => one.status === "running").length;
  if (some)
    must(running <= model.limit.most, "no more run at once than the workspace may", {
      running,
      limit: model.limit.most,
    });
}

// The commands.

type Real = undefined;
type Command = fc.AsyncCommand<Model, Real>;
const command = (
  says: string,
  check: (model: Model) => boolean,
  run: (model: Model) => Promise<void>,
): Command => ({
  check,
  run: async (model) => {
    await run(model);
    await agree(model);
  },
  toString: () => says,
});
const nth = <T>(of: T[], at: number): T | undefined => of[at % of.length];

const start = (what: Start, times: number) =>
  command(
    `start ${JSON.stringify(what)}${times > 1 ? " twice at once" : ""}`,
    () => true,
    async (model) => {
      const whole = every(model).some(
        (one) => what.models.includes(one.path) && one.slice === null && one.status === "pending",
      );
      const all = await Promise.allSettled(
        Array.from({ length: times }, () =>
          runModels(t.kernel, { ...by, workspaceId: p.workspace, ...what }),
        ),
      );
      const refused = what.trigger?.type === "schedule" && whole;
      for (const one of all) {
        must(
          (one.status === "rejected") === refused,
          "a schedule gives way to a run that waits, and nothing else is refused",
          one.status === "rejected" ? String(one.reason) : one,
        );
        if (one.status === "fulfilled") made(model, one.value, what);
      }
    },
  );

const work = command(
  "work",
  () => true,
  async (model) => {
    await soon(async () => {
      await runModelJobs(t.kernel);
      const now = await told();
      rules(now);
      const held = await heldNow();
      const elsewhere = every(model).filter((one) => one.at === "elsewhere");
      const here = now.flatMap((one) => one.runs).filter((one) => one.status === "running");
      expect(held.length, "each run is held").toBe(here.length - elsewhere.length);
      started(model, now, (path) => held.find((one) => one.path === path)?.at);
      // Nothing that could go on is left: a run waits only for another one, or for a free place.
      const all = now.flatMap((one) => one.runs);
      const going = all.filter((one) => ["queued", "running"].includes(one.status));
      const running = all.filter((one) => one.status === "running").length;
      for (const pipe of model.pipes) {
        const mine = now.find((one) => one.id === pipe.id)?.runs ?? [];
        pipe.busy = mine.some((one) => going.includes(one));
        if (known("wait", pipe)) continue;
        for (const run of pipe.runs) {
          if (run.status !== "pending" || going.some((one) => one.path === run.path)) continue;
          expect(
            waitsFor(pipe, run).filter((one) => !GOOD.includes(one.status)),
            `${keyOf(run)} waits for nothing`,
          ).not.toEqual([]);
        }
      }
      const mine = every(model).filter((one) => one.at && one.at !== "elsewhere").length;
      if (running < model.limit.least && mine < REPLICA)
        expect(
          going.filter((one) => one.status === "queued"),
          "a queued run has a free place",
        ).toEqual([]);
    });
  },
);

/** Another replica takes a job, reads the inputs' marks, and is not heard of again. */
const workElsewhere = command(
  "work on a replica that stops",
  () => true,
  async (model) => {
    const job = await t.kernel.queue.claim<{ modelRunId: string }>(MODELS_QUEUE);
    if (!job) return;
    const path = (await told())
      .flatMap((one) => one.runs)
      .find((one) => one.id === job.data.modelRunId)?.path as string;
    const catalog = await tables();
    const ids = (ON_INPUTS[path] ?? []).map((name) => catalog.get(name)?.id as string);
    const counts = await changeMarks(await data(), ids);
    const byTable = Object.fromEntries(ids.map((id) => [id, counts.get(id)?.sequence]));
    await sql`update model_run m set status = 'running', started_at = now(),
        input_marks = '{}', table_marks = ${JSON.stringify(byTable)}, model_version = r.version
      from resource r where r.id = m.resource_id and m.id = ${job.data.modelRunId}
        and m.status = 'queued'`.execute(t.db);
    started(model, await told(), () => "elsewhere");
  },
);

const OUTCOMES = ["succeeded", "failed", "tests_failed", "interrupted", "to commit"] as const;
type Outcome = (typeof OUTCOMES)[number];

/** Lets a held run go on, to its end or to its commit. */
async function release(run: Run, outcome: Outcome) {
  const said = outcome === "to commit" ? "succeeded" : outcome;
  await ask("update public.vx_held set outcome = $1 where place = $2", [
    said,
    PATHS.indexOf(run.path),
  ]);
  if (outcome === "to commit") {
    await hold("unlock", "write", run.path);
    await soon(async () =>
      expect(await heldNow()).toContainEqual({ path: run.path, at: "commit" }),
    );
    return;
  }
  const places = run.at === "write" ? (["write", "commit"] as const) : (["commit"] as const);
  for (const at of places) await hold("unlock", at, run.path);
  // The run shares each lock until its transaction ends, so this waits for that.
  for (const at of ["write", "commit"] as const) await hold("lock", at, run.path);
}
function ends(model: Model, pipe: Pipe, run: Run, outcome: Outcome) {
  if (outcome === "succeeded") model.writes[run.path] = (model.writes[run.path] ?? 0) + 1;
  end(model, run, outcome === "interrupted" ? "failed" : outcome, outcome === "interrupted");
  block(model, pipe);
}
const heldRuns = (model: Model, ...at: Run["at"][]) =>
  model.pipes.flatMap((pipe) =>
    pipe.runs.filter((run) => run.at && at.includes(run.at)).map((run) => ({ pipe, run })),
  );

const finish = (at: number, outcome: Outcome) =>
  command(
    `finish ${at} ${outcome}`,
    (model) =>
      heldRuns(model, "write", ...(outcome === "succeeded" ? (["commit"] as const) : [])).length >
      0,
    async (model) => {
      const { pipe, run } = nth(
        heldRuns(model, "write", ...(outcome === "succeeded" ? (["commit"] as const) : [])),
        at,
      ) as { pipe: Pipe; run: Run };
      await release(run, outcome);
      if (outcome === "to commit") {
        run.at = "commit";
      } else if (pipe.canceled && outcome !== "succeeded") {
        end(model, run, outcome === "interrupted" ? "failed" : outcome, outcome === "interrupted");
      } else ends(model, pipe, run, outcome);
    },
  );

/** Two runs end at the same moment, so that what each lets go on is looked for at once. */
const finishTwo = command(
  "finish two at once",
  (model) => heldRuns(model, "write", "commit").length > 1,
  async (model) => {
    const two = heldRuns(model, "write", "commit").slice(0, 2);
    await ask("update public.vx_held set outcome = 'succeeded'");
    for (const { run } of two)
      for (const at of run.at === "write" ? (["write", "commit"] as const) : (["commit"] as const))
        await hold("unlock", at, run.path);
    for (const { run } of two)
      for (const at of ["write", "commit"] as const) await hold("lock", at, run.path);
    for (const { pipe, run } of two) ends(model, pipe, run, "succeeded");
  },
);

const lose = (at: number, kept: boolean) =>
  command(
    `lose ${at}${kept ? " after its commit" : ""}`,
    (model) => heldRuns(model, "elsewhere").length > 0,
    async (model) => {
      const { pipe, run } = nth(heldRuns(model, "elsewhere"), at) as { pipe: Pipe; run: Run };
      const { rows } = await ask<{ id: string; job: string }>(
        `select id, job_id as job from model_run where pipeline_run_id = $1 and model_path = $2
          and slice is not distinct from $3`,
        [pipe.id, run.path, run.slice],
      );
      const [{ id, job }] = rows as [{ id: string; job: string }];
      if (kept)
        await ask("insert into data_model_write (model_run_id, table_id) values ($1, $2)", [
          id,
          (await tables()).get(run.path)?.id,
        ]);
      // As the queue does for a job that it does not hear of.
      await t.kernel.queue.fail(MODELS_QUEUE, job, {});
      await reapDeadRuns(t.kernel);
      end(model, run, kept ? "succeeded" : pipe.canceled ? "cancelled" : "failed", !pipe.canceled);
      block(model, pipe);
    },
  );

const cancel = (at: number, whileEnding: boolean) =>
  command(
    `cancel ${at}${whileEnding ? " as a run succeeds" : ""}`,
    (model) => model.pipes.length > 0,
    async (model) => {
      const pipe = nth(model.pipes, at) as Pipe;
      const race = whileEnding
        ? pipe.runs.find((one) => one.at === "write" || one.at === "commit")
        : undefined;
      const could = statusOf(pipe) === "running";
      const [did] = await Promise.all([
        cancelPipelineRun(t.kernel, pipe.id),
        race ? release(race, "succeeded") : undefined,
      ]);
      if (race) {
        // Either may be first. The run says which.
        let is = "";
        await soon(async () => {
          is = (await told())
            .find((one) => one.id === pipe.id)
            ?.runs.find((one) => keyOf(one) === keyOf(race))?.status as string;
          expect(["succeeded", "cancelled"]).toContain(is);
        });
        if (is === "succeeded") model.writes[race.path] = (model.writes[race.path] ?? 0) + 1;
        end(model, race, is);
      } else must(did === could, "a run that goes on can be canceled, once", { did, could });
      if (!did) return;
      pipe.canceled = true;
      for (const run of pipe.runs)
        if (run.status === "pending" || (run.status === "running" && run.at === "write"))
          end(model, run, "cancelled");
    },
  );

type Retry = "all" | "failed" | { model: number; downstream: boolean; slice: boolean };

function retried(old: Pipe, how: Retry): { choice: RetryChoice; start: Start } | undefined {
  const kept: Partial<Start> = {
    fullRefresh: old.start.fullRefresh,
    ...(old.start.range ? { range: old.start.range } : {}),
  };
  if (how === "all") return { choice: {}, start: { ...old.start, trigger: { type: "retry" } } };
  let choice: RetryChoice = { only: "failed" };
  let picked = old.runs.filter((one) => RETRIED.includes(one.status));
  if (how !== "failed") {
    const root = nth(old.runs, how.model) as Run;
    const slice = how.slice && root.slice !== null ? root.slice : undefined;
    choice = {
      model: root.path,
      downstream: how.downstream,
      ...(slice === undefined ? {} : { slice }),
    };
    const ran = [...new Set(old.runs.map((one) => one.path))];
    const paths = how.downstream ? reach([root.path], "down", ran) : [root.path];
    picked = old.runs.filter(
      (one) =>
        paths.includes(one.path) &&
        (slice === undefined || one.slice === null || one.slice === slice),
    );
  }
  if (picked.length === 0) return undefined;
  const slices: Record<string, number[]> = {};
  for (const one of picked)
    if (one.slice !== null) slices[one.path] = [...(slices[one.path] ?? []), one.slice];
  return {
    choice,
    start: {
      ...kept,
      models: [...new Set(picked.map((one) => one.path))],
      ...(old.start.range ? { slices } : {}),
    },
  };
}
const retry = (at: number, how: Retry) => {
  const name = typeof how === "string" ? how : JSON.stringify(how);
  return command(
    `retry ${at} ${name}`,
    (model) =>
      model.pipes.length > 0 &&
      !known(how === "all" ? "retry all" : "retry", nth(model.pipes, at) as Pipe),
    async (model) => {
      const old = nth(model.pipes, at) as Pipe;
      const again = retried(old, how);
      const choice = again?.choice ?? { only: "failed" as const };
      const answer = await retryPipelineRun(
        t.kernel,
        old.id,
        { startedBy: by.startedBy, from: "api" },
        choice,
      ).catch((error) => error as Error);
      const may = isDone(old) && again !== undefined;
      must(
        (typeof answer === "string") === may,
        "a run is retried once it ended, and when it has something to retry",
        { answer: String(answer), of: old },
      );
      if (typeof answer === "string") made(model, answer, again?.start as Start, old.id);
    },
  );
};

const write = (table: string) =>
  command(
    `write ${table}`,
    () => true,
    async (model) => {
      await change(table);
      model.writes[table] = (model.writes[table] ?? 0) + 1;
    },
  );

const HOUR = 3_600_000;
const tick = (later: boolean) =>
  command(
    `look at the inputs ${later ? "an hour later" : "too early"}`,
    () => true,
    async (model) => {
      const due = later ? Object.keys(ON_INPUTS).filter((path) => isDue(model, path)) : [];
      await startChangedModels(t.kernel, new Date(Date.now() + (later ? HOUR : -HOUR)));
      const before = new Set(model.pipes.map((one) => one.id));
      const marks = Object.fromEntries(due.map((path) => [path, marksOf(model, path)]));
      for (const pipe of (await told()).filter((one) => !before.has(one.id))) {
        const { rows } = await ask<{ model: string; type: string }>(
          "select model_path as model, trigger_type as type from pipeline_run where id = $1",
          [pipe.id],
        );
        const [{ model: path, type }] = rows as [{ model: string; type: string }];
        must(type === "inputs" && due.includes(path), "only a change starts a model", {
          path,
          due,
        });
        made(model, pipe.id, { models: [path], downstream: true, trigger: { type: "inputs" } });
        const root = model.pipes
          .find((one) => one.id === pipe.id)
          ?.runs.find((one) => one.path === path) as Run;
        root.marks = marks[path];
      }
      const newly = model.pipes.filter((one) => !before.has(one.id));
      for (const path of due)
        must(
          newly.some((pipe) => pipe.runs.some((one) => one.path === path)),
          "a change starts what reads it",
          path,
        );
      must(
        new Set(newly.map((one) => one.start.models[0])).size === newly.length,
        "a change starts a model once",
      );
    },
  );

const pause = (path: string) =>
  command(
    `pause or go on ${path}`,
    () => true,
    async (model) => {
      if (model.paused.delete(path)) {
        await ask("delete from trigger_pause where path = $1", [path]);
        return;
      }
      model.paused.add(path);
      await ask(
        `insert into trigger_pause (workspace_id, tenant_id, path, node_id, reason)
          values ($1, $2, $3, '', '')`,
        [p.workspace, p.tenant, path],
      );
    },
  );

const atOnce = (limit: number) =>
  command(
    `run ${limit} at once`,
    () => true,
    async (model) => {
      await ask("update workspace set model_runs_at_once = $1 where id = $2", [limit, p.workspace]);
      const waits = every(model).some((one) => one.status === "pending");
      model.limit = {
        most: Math.max(limit, waits ? model.limit.most : limit),
        least: Math.min(limit, waits ? model.limit.least : limit),
      };
    },
  );

/** Ends what the last sequence left, and forgets it. */
async function fresh(): Promise<Model> {
  await ask("select pg_advisory_unlock_all()");
  await ask("update public.vx_held set outcome = 'succeeded'");
  await settleModelJobs(t.kernel);
  await ask("delete from pgboss.job where name in ($1, 'dead')", [MODELS_QUEUE]);
  await ask("update model_run set waiting_for = null");
  await ask("delete from model_run");
  await ask("update pipeline_run set retry_of = null");
  await ask("delete from pipeline_run");
  await ask("delete from trigger_pause");
  await ask("update trigger_state set cursor = '{}'");
  await ask("update workspace set model_runs_at_once = null");
  await ask("delete from data_model_write");
  endings.clear();
  for (const path of PATHS) {
    await hold("lock", "write", path);
    await hold("lock", "commit", path);
  }
  return {
    pipes: [],
    writes: Object.fromEntries(["events", "other", ...PATHS].map((one) => [one, 1])),
    paused: new Set(),
    limit: { most: 2, least: 2 },
    clock: 0,
  };
}

const aPath = fc.constantFrom(...PATHS);
const which = fc.nat(9);
const starts: fc.Arbitrary<Start> = fc.oneof(
  aPath.map((path) => ({ models: [path] })),
  aPath.map((path) => ({ models: [path], downstream: true })),
  aPath.map((path) => ({ models: [path], upstream: true })),
  aPath.map((path) => ({ models: [path], trigger: { type: "schedule" as const } })),
  aPath.map((path) => ({ models: [path], downstream: true, fullRefresh: true })),
  fc.constantFrom(B, C, D, E).map((path) => ({ models: [A], to: [path] })),
  fc.constant<Start>({ models: [B, C] }),
  fc.constantFrom("p", "q").map((pipeline) => ({ models: [], pipeline })),
);
const backfills: fc.Arbitrary<Start> = fc
  .record({
    of: fc.constantFrom<Start>(
      ...BY_DAY.map((path) => ({ models: [path] })),
      ...BY_DAY.map((path) => ({ models: [path], downstream: true })),
      { models: [], pipeline: "p" },
    ),
    first: fc.integer({ min: 1, max: 3 }),
    more: fc.integer({ min: 0, max: 2 }),
  })
  .map(({ of, first, more }) => ({
    ...of,
    range: { from: day(first), to: day(Math.min(first + more, 4)), slice: "day" as const },
  }));
/** The most commands of a sequence. */
const MOST = 80;
const times = fc.constantFrom(1, 1, 1, 2);
const commands = [
  fc.tuple(starts, times).map((given) => start(...given)),
  fc.tuple(starts, times).map((given) => start(...given)),
  fc.tuple(backfills, times).map((given) => start(...given)),
  fc.constant(work),
  fc.constant(work),
  fc.constant(work),
  fc.constant(workElsewhere),
  fc.tuple(which, fc.constantFrom(...OUTCOMES)).map((given) => finish(...given)),
  fc.tuple(which, fc.constant("succeeded" as const)).map((given) => finish(...given)),
  fc.tuple(which, fc.constant("succeeded" as const)).map((given) => finish(...given)),
  fc.constant(finishTwo),
  fc.tuple(which, fc.boolean()).map((given) => lose(...given)),
  fc.tuple(which, fc.boolean()).map((given) => cancel(...given)),
  fc
    .tuple(
      which,
      fc.oneof<fc.Arbitrary<Retry>[]>(
        fc.constant("all" as const),
        fc.constant("failed" as const),
        fc.record({ model: which, downstream: fc.boolean(), slice: fc.boolean() }),
      ),
    )
    .map((given) => retry(...given)),
  fc.constantFrom("events", "other").map(write),
  fc.boolean().map(tick),
  fc.constantFrom(...PAUSES).map(pause),
  fc.constantFrom(1, 2, 3).map(atOnce),
];

test(
  "whatever people, workers and triggers do, the pipeline runner keeps its rules",
  async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.commands(commands, { maxCommands: MOST, size: "max" }),
        async (chosen) => {
          await fc.asyncModelRun(async () => ({ model: await fresh(), real: undefined }), chosen);
        },
      ),
      runs(50),
    );
  },
  PROPERTY_TIMEOUT * 4,
);
