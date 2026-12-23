import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { newId, sql } from "@volvel/db";
import { createTestDatabase } from "@volvel/db/testing";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { loadCatalog, workspaceSchema } from "./kernel/data/apply.js";
import { changeMarks, foldAllChanges, foldChanges } from "./kernel/data/marks.js";
import { asking, interrupted, stopped, writeKept } from "./kernel/data/model-run.js";
import {
  askUnansweredModelRuns,
  cancelPipelineRun,
  checkFreshness,
  runModelJobs,
  runModels,
  settleModelJobs,
  startChangedModels,
  startPipelineRun,
  takeDeadJob,
} from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * When a change of its inputs starts a model (decision 0014 §5): a change a run did not read starts
 * one, and a change it read does not; a change starts a failing model once; a slice of a backfill
 * did not read the newest rows; and a model is found by its resource, never by its path.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tenant: string;
let dev: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const EVENTS = manifest("table", "events", {
  columns: {
    ref: { type: "text" },
    amount: { type: "integer" },
    happened: { type: "timestamp" },
    day: { type: "date" },
    seq: { type: "integer" },
    note: { type: "text" },
  },
});

/** The models deployed so far: each deploy keeps them, and changes or adds the ones it is given. */
const models = new Map<string, BundleManifest>();

async function deployed(given: BundleManifest[]) {
  const before = new Map(models);
  for (const one of given) models.set(one.path, one);
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [EVENTS, ...models.values()],
    code: "",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  // What the one check refuses is refused as the bundle is stored; the rest as it is deployed.
  const answer =
    stored.status === 201
      ? await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id })
      : stored;
  // A refused deploy leaves the models as they were.
  if (answer.status !== 201) {
    models.clear();
    for (const [path, one] of before) models.set(path, one);
  }
  return answer;
}

async function deploy(given: BundleManifest[]) {
  const answer = await deployed(given);
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
}

async function insert(rows: Record<string, unknown>[]) {
  const made = await alice.post(`${ws()}/rows/events`, { rows });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.items as Any[];
}

/** Rows of a table as a person reads them, ordered by a column. */
async function rowsOf(path: string, order: string): Promise<Any[]> {
  const page = await alice.get(`${ws()}/rows/${path}?limit=1000`);
  expect(page.status, JSON.stringify(page.body)).toBe(200);
  return (page.body.items as Any[]).sort((a, b) =>
    String(a[order]).localeCompare(String(b[order])),
  );
}

/** Runs the `models` step until nothing is queued or running, as the background loop would. */
async function drain() {
  for (let i = 0; i < 50; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const going = await t.db
      .selectFrom("model_run")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("status", "in", ["waiting", "queued", "running"])
      .executeTakeFirst();
    if (!going) return;
  }
  throw new Error("the model runs did not end");
}

beforeAll(async () => {
  t = await startTestApp();
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "acme", name: "acme" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const admin = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: admin.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "dev",
      name: "Dev",
      type: "dev",
      triggersPaused: false,
    })
  ).body.id;
  await deploy([]);
});

afterAll(async () => {
  await t?.stop();
});

const by = { startedBy: { type: "user", id: null }, from: "api" as const };
/** Starts models as a person does, and runs them to their end. */
async function start(paths: string[], more: Any = {}) {
  const { id } = await runModels(t.kernel, {
    workspaceId: dev,
    models: paths,
    trigger: { type: "manual" },
    ...by,
    ...more,
  });
  await drain();
  return id;
}

/** The step that starts models whose inputs changed, asked as at an hour from now, and its runs. */
async function step() {
  await foldAllChanges(t.kernel);
  const started = await startChangedModels(t.kernel, new Date(Date.now() + 3_600_000));
  await drain();
  return started;
}

/** A start as a schedule makes one. */
const onSchedule = (path: string) =>
  t.kernel.db.transaction().execute((trx) =>
    startPipelineRun(t.kernel, trx, {
      workspaceId: dev,
      models: [path],
      trigger: { type: "schedule" },
      startedBy: { type: "trigger", id: null },
      from: "trigger",
    }),
  );

async function statusOf(path: string): Promise<Any> {
  const answer = await alice.get(`${ws()}/models/status`);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body.models.find((one: Any) => one.path === path);
}

const statuses = async (path: string) =>
  (
    await t.db
      .selectFrom("model_run")
      .select("status")
      .where("workspace_id", "=", dev)
      .where("model_path", "=", path)
      .orderBy("id")
      .execute()
  ).map((one) => one.status);

const refs = async (path: string) => (await rowsOf(path, "ref")).map((one) => one.ref);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const INPUTS = { triggers: [{ type: "inputs", quietSeconds: 0 }] };
const DAILY = {
  writeMode: "merge",
  mergeKey: ["ref"],
  incremental: { by: "day", lookback: "1 day" },
};
/** A model of the events with a note, that reads by their day. */
const daily = (path: string, note: string, more: Record<string, unknown> = INPUTS) =>
  manifest("model", path, {
    sql: `select ref, amount, day from events where note = '${note}'`,
    ...DAILY,
    ...more,
  });

/** The table `events`, to write from connections of the test's own. */
async function events() {
  const { owner } = await t.kernel.data.forTenant(tenant);
  const table = (await loadCatalog(owner, dev)).find(
    (one) => one.name === "events" && one.status === "active",
  );
  if (!table) throw new Error("no events");
  const column = (name: string) =>
    sql.id(table.columns.find((one) => one.name === name)?.physicalName as string);
  const target = sql.id(workspaceSchema(dev), table.physicalName);
  return {
    owner,
    id: table.id,
    write: (ref: string, note: string) =>
      sql`insert into ${target} (id, ${column("ref")}, ${column("note")})
        values (${randomUUID()}, ${ref}, ${note})`,
    refs: async (note: string) =>
      (
        await sql<{ ref: string }>`select ${column("ref")} as ref from ${target}
          where ${column("note")} = ${note}`.execute(owner)
      ).rows.map((one) => one.ref),
  };
}

describe("a backfill", () => {
  test("leaves a change that its slices did not read, which then starts a run", async () => {
    await insert([
      { ref: "b0", amount: 1, day: day(-40), note: "bf" },
      { ref: "b1", amount: 1, day: day(-1), note: "bf" },
    ]);
    await deploy([daily("in/bf", "bf")]);
    await start(["in/bf"]);
    expect((await statusOf("in/bf")).inputsChanged).toBe(false);
    await insert([{ ref: "b2", amount: 1, day: day(0), note: "bf" }]);
    await start(["in/bf"], { range: { from: day(-40), to: day(-40) } });
    expect((await statusOf("in/bf")).inputsChanged).toBe(true);
    await step();
    expect(await refs("in/bf")).toEqual(["b0", "b1", "b2"]);
    expect((await statusOf("in/bf")).inputsChanged).toBe(false);
    expect(await step()).toBe(0);
  });

  test("does not hold off a schedule, whose run waits behind it and is made once", async () => {
    await deploy([daily("sc/bf", "sc", {})]);
    await runModels(t.kernel, {
      workspaceId: dev,
      models: ["sc/bf"],
      range: { from: day(-40), to: day(-39) },
      trigger: { type: "manual" },
      ...by,
    });
    const made = await onSchedule("sc/bf");
    expect(made).toHaveProperty("id");
    expect(await onSchedule("sc/bf")).toEqual({ skipped: "overlap" });
    await drain();
    expect(await statuses("sc/bf")).toEqual(["succeeded", "succeeded", "succeeded"]);
  });

  test("makes no table fresh, unless nothing else has ever run", async () => {
    await insert([{ ref: "f1", amount: 1, day: day(-40), note: "fresh" }]);
    const fresh = { freshness: { withinSeconds: 3600 } };
    await deploy([daily("fr/whole", "fresh", fresh), daily("fr/only", "fresh", fresh)]);
    await start(["fr/whole"]);
    const old = new Date(Date.now() - 7_200_000);
    await t.db
      .updateTable("model_run")
      .set({ finished_at: old })
      .where("model_path", "=", "fr/whole")
      .execute();
    const range = { from: day(-40), to: day(-40) };
    await start(["fr/whole"], { range });
    await start(["fr/only"], { range });
    expect((await statusOf("fr/whole")).stale).toBe(true);
    expect((await statusOf("fr/only")).stale).toBe(false);
    expect(await checkFreshness(t.kernel)).toBe(1);
    // A slice that ends while it is stale leaves it so, and a whole run does not.
    const open = () =>
      t.db
        .selectFrom("model_freshness")
        .select("model_path")
        .where("workspace_id", "=", dev)
        .where("fresh_at", "is", null)
        .execute();
    await start(["fr/whole"], { range });
    expect(await open()).toEqual([{ model_path: "fr/whole" }]);
    await start(["fr/whole"]);
    expect(await open()).toEqual([]);
  });
});

describe("a write that is open while a run reads", () => {
  test("is a change once it commits, and starts a run", async () => {
    await insert([{ ref: "o1", note: "open" }]);
    await deploy([
      manifest("model", "in/open", {
        sql: "select ref from events where note = 'open'",
        ...INPUTS,
      }),
    ]);
    const { owner, write } = await events();
    const open = await owner.startTransaction().execute();
    try {
      await write("o2", "open").execute(open);
      await foldAllChanges(t.kernel);
      await start(["in/open"]);
      expect((await statusOf("in/open")).inputsChanged).toBe(false);
      await open.commit().execute();
    } finally {
      if (!open.isCommitted) await open.rollback().execute();
    }
    expect((await statusOf("in/open")).inputsChanged).toBe(true);
    await step();
    expect(await refs("in/open")).toEqual(["o1", "o2"]);
    expect(await step()).toBe(0);
  });

  test("a change that was read, and not folded yet, starts nothing", async () => {
    await deploy([
      manifest("model", "in/read", { sql: "select ref from events where note = 'r'", ...INPUTS }),
    ]);
    await insert([{ ref: "r1", note: "r" }]);
    await start(["in/read"]);
    expect((await statusOf("in/read")).inputsChanged).toBe(false);
    await foldAllChanges(t.kernel);
    expect((await statusOf("in/read")).inputsChanged).toBe(false);
  });

  test("many writers that commit in another order than they write: no reader takes a write it did not see as read", async () => {
    const { owner, id, write, refs: written } = await events();
    const WRITERS = 6;
    let writing = true;
    const writer = async (w: number) => {
      for (let i = 0; i < 25; i += 1) {
        const trx = await owner.startTransaction().execute();
        await write(`w${w}-${i}`, "many").execute(trx);
        await sleep(Math.random() * 12);
        if (Math.random() < 0.3) await write(`w${w}-${i}b`, "many").execute(trx);
        if (Math.random() < 0.2) await trx.rollback().execute();
        else await trx.commit().execute();
      }
    };
    const folder = async () => {
      while (writing) {
        await foldChanges(owner, 3);
        await sleep(2);
      }
    };
    /** What a run does, the marks and then the rows, and what was there before the marks. */
    const look = async () => {
      const before = await written("many");
      const mark = (await changeMarks(owner, [id])).get(id)?.sequence ?? 0;
      return { before, mark, read: new Set(await written("many")) };
    };
    const looks: Awaited<ReturnType<typeof look>>[] = [];
    const reader = async () => {
      while (writing) looks.push(await look());
    };
    const others = [folder(), reader(), reader()];
    await Promise.all(Array.from({ length: WRITERS }, (_, w) => writer(w)));
    writing = false;
    await Promise.all(others);
    const last = await look();
    await foldChanges(owner);
    // Nothing was written since: the fold alone changes no mark.
    expect((await look()).mark).toBe(last.mark);
    expect(looks.length).toBeGreaterThan(20);
    let missed = 0;
    for (const one of looks) {
      for (const later of [...looks, last]) {
        if (later.before.every((ref) => one.read.has(ref))) continue;
        missed += 1;
        expect(later.mark, "a row not read, and the same mark").not.toBe(one.mark);
      }
    }
    expect(missed).toBeGreaterThan(20);
  });

  test("many writers, and the trigger: the table ends with every row", async () => {
    await deploy([
      manifest("model", "in/many", { sql: "select ref from events where note = 'e2e'", ...INPUTS }),
    ]);
    const { owner, write, refs: written } = await events();
    const writer = async (w: number) => {
      for (let i = 0; i < 8; i += 1) {
        const trx = await owner.startTransaction().execute();
        await write(`e${w}-${i}`, "e2e").execute(trx);
        await sleep(Math.random() * 120);
        await trx.commit().execute();
      }
    };
    let writing = true;
    const steps = (async () => {
      while (writing) await step();
    })();
    await Promise.all(Array.from({ length: 5 }, (_, w) => writer(w)));
    writing = false;
    await steps;
    while ((await step()) > 0);
    expect(await refs("in/many")).toEqual(
      (await written("e2e")).sort((a, b) => a.localeCompare(b)),
    );
  });
});

describe("a model that fails", () => {
  const failing = (path: string, note: string, more: Record<string, unknown> = {}) =>
    manifest("model", path, {
      sql: `select ref, amount from events where note = '${note}'`,
      tests: [{ type: "not_null", column: "amount" }],
      ...INPUTS,
      ...more,
    });

  test("is started once by a change, and again by another change, a new version or a person", async () => {
    await insert([{ ref: "x1", note: "loop" }]);
    await deploy([failing("lo/op", "loop")]);
    const runs = async () => (await statuses("lo/op")).length;
    for (let i = 0; i < 3; i += 1) await step();
    expect(await statuses("lo/op")).toEqual(["tests_failed"]);
    // What it reads is still newer than what its table holds.
    expect((await statusOf("lo/op")).inputsChanged).toBe(true);
    // Another change.
    await insert([{ ref: "x2", note: "loop" }]);
    for (let i = 0; i < 3; i += 1) await step();
    expect(await runs()).toBe(2);
    // The same model, deployed again beside another: no new version of it.
    await deploy([
      manifest("model", "lo/other", { sql: "select ref from events where note = 'n'" }),
    ]);
    await step();
    expect(await runs()).toBe(2);
    // A person: once, and the trigger does not follow.
    await start(["lo/op"]);
    await step();
    expect(await runs()).toBe(3);
    // A new version, which fails too.
    await deploy([failing("lo/op", "loop", { description: "Another version" })]);
    for (let i = 0; i < 3; i += 1) await step();
    expect(await runs()).toBe(4);
    // One that does not fail.
    await deploy([failing("lo/op", "loop", { tests: [] })]);
    for (let i = 0; i < 3; i += 1) await step();
    expect((await statuses("lo/op")).slice(4)).toEqual(["succeeded"]);
    expect((await statusOf("lo/op")).inputsChanged).toBe(false);
  });

  test("a model that reads another, and fails in its run, is not started again by its own trigger", async () => {
    await insert([{ ref: "d1", note: "down" }]);
    await deploy([
      manifest("model", "do/a", {
        sql: "select ref, amount from events where note = 'down'",
        ...INPUTS,
      }),
      manifest("model", "do/b", {
        sql: 'select ref, amount from "do/a"',
        tests: [{ type: "not_null", column: "amount" }],
        ...INPUTS,
      }),
    ]);
    // Both are new, so each is started for what it reads.
    while ((await step()) > 0);
    const before = (await statuses("do/b")).length;
    await insert([{ ref: "d2", note: "down" }]);
    for (let i = 0; i < 3; i += 1) await step();
    expect((await statuses("do/b")).slice(before)).toEqual(["tests_failed"]);
  });

  test("a run canceled before it began is not started again, and one the instance lost is", async () => {
    await insert([{ ref: "c1", amount: 1, note: "stop" }]);
    await deploy([failing("st/op", "stop")]);
    await foldAllChanges(t.kernel);
    const later = new Date(Date.now() + 3_600_000);
    await startChangedModels(t.kernel, later);
    const run = await t.db
      .selectFrom("model_run")
      .select(["id", "pipeline_run_id"])
      .where("model_path", "=", "st/op")
      .executeTakeFirstOrThrow();
    await cancelPipelineRun(t.kernel, run.pipeline_run_id as string);
    await step();
    expect(await statuses("st/op")).toEqual(["cancelled"]);
    // As a run ends whose replica stopped.
    await t.db
      .updateTable("model_run")
      .set({ status: "failed", error: JSON.stringify({ code: "lost", message: "Lost." }) })
      .where("id", "=", run.id)
      .execute();
    await step();
    expect(await statuses("st/op")).toEqual(["failed", "succeeded"]);
  });

  test("a run whose connection to the database ended is started again, after a wait that grows", async () => {
    while ((await step()) > 0);
    // A table of its own, so that no other model is started beside it.
    await deploy([
      manifest("table", "cuts", { columns: { ref: { type: "text" } } }),
      manifest("model", "cu/t", { sql: "select ref from cuts", ...INPUTS }),
    ]);
    expect((await alice.post(`${ws()}/rows/cuts`, { rows: [{ ref: "e1" }] })).status).toBe(201);
    await foldAllChanges(t.kernel);
    const { owner } = await t.kernel.data.forTenant(tenant);
    const cuts = (await loadCatalog(owner, dev)).find((one) => one.name === "cuts");
    const table = sql.id(workspaceSchema(dev), cuts?.physicalName as string);
    // The run waits for a table that is held, and its connection ends there, as in a restart.
    const held = await owner.startTransaction().execute();
    try {
      await sql`lock table ${table} in access exclusive mode`.execute(held);
      expect(await startChangedModels(t.kernel, new Date(Date.now() + 60_000))).toBe(1);
      await runModelJobs(t.kernel);
      // Asked outside the transaction above, in which the list of connections stands still.
      await expect
        .poll(
          async () =>
            (
              await sql`select pg_terminate_backend(pid) from pg_stat_activity
                where application_name = 'volvel-models' and datname = current_database()
                  and wait_event_type = 'Lock'`.execute(owner)
            ).rows.length,
          { timeout: 5000 },
        )
        .toBe(1);
    } finally {
      await held.rollback().execute();
    }
    await drain();
    const runs = () =>
      t.db
        .selectFrom("model_run")
        .select(["id", "status", "error", "finished_at", "pipeline_run_id"])
        .where("model_path", "=", "cu/t")
        .orderBy("id")
        .execute();
    const [first] = await runs();
    expect(first).toMatchObject({ status: "failed", error: { code: "interrupted" } });
    expect((first?.error as Any)?.message).toMatch(/^The connection to the database was lost/);
    // Each run that tried nothing doubles the wait before the next, to half an hour.
    let last = first;
    for (const seconds of [30, 60, 120, 240, 480, 960, 1800, 1800, 1800]) {
      const ended = last?.finished_at?.getTime() ?? 0;
      expect(await startChangedModels(t.kernel, new Date(ended + seconds * 1000 - 1))).toBe(0);
      expect(await startChangedModels(t.kernel, new Date(ended + seconds * 1000))).toBe(1);
      last = (await runs()).at(-1);
      // It ends the same way, without the database.
      await cancelPipelineRun(t.kernel, last?.pipeline_run_id as string);
      await t.db
        .updateTable("model_run")
        .set({ status: "failed", error: JSON.stringify({ code: "interrupted", message: "" }) })
        .where("id", "=", last?.id as string)
        .execute();
      last = (await runs()).at(-1);
    }
    await step();
    expect((await runs()).at(-1)?.status).toBe("succeeded");
    expect(await rowsOf("cu/t", "ref")).toMatchObject([{ ref: "e1" }]);
  });

  test.each([
    ["57P01", "terminating connection due to administrator command", /connection .* was lost/],
    ["08006", "", /connection .* was lost/],
    ["ENOTFOUND", "getaddrinfo ENOTFOUND db", /connection .* was lost/],
    [undefined, "timeout exceeded when trying to connect", /no free connection/],
    ["25006", "cannot execute INSERT in a read-only transaction", /takes no writes now/],
    [undefined, "Connection terminated unexpectedly", /connection .* was lost/],
    ["40P01", "deadlock detected", /waiting for each other/],
    ["53100", "could not extend file", /disk is full/],
    ["53200", "out of memory", /no memory left/],
    ["53300", "too many clients", /no free connection/],
  ])("%s says nothing about the model, and is said in plain words", (code, message, words) => {
    const found = interrupted(Object.assign(new Error(message), { code }));
    expect(found).toMatchObject({ status: "failed", code: "interrupted" });
    expect(found?.message).toMatch(words);
  });

  test("a fault of the model or of Volvel is not taken for one of the database's", () => {
    for (const code of ["22012", "42P01", "XX000", undefined]) {
      expect(interrupted(Object.assign(new Error("no"), { code }))).toBeUndefined();
    }
    const spilled = Object.assign(new Error("temporary file size exceeds temp_file_limit"), {
      code: "53400",
    });
    expect(stopped(spilled, 1000, 100)).toMatchObject({ code: "temp_files" });
  });

  test("two replicas that see one change start one run", async () => {
    await insert([{ ref: "t1", amount: 1, note: "two" }]);
    await deploy([failing("tw/o", "two")]);
    await foldAllChanges(t.kernel);
    const later = new Date(Date.now() + 3_600_000);
    await Promise.all(Array.from({ length: 4 }, () => startChangedModels(t.kernel, later)));
    await drain();
    expect(await statuses("tw/o")).toEqual(["succeeded"]);
  });
});

describe("a model that was renamed", () => {
  test("keeps its runs, and what they read", async () => {
    await insert([{ ref: "n1", note: "ren" }]);
    const body = {
      sql: "select ref from events where note = 'ren'",
      freshness: { withinSeconds: 60 },
      ...INPUTS,
    };
    await deploy([manifest("model", "ren/old", body)]);
    const id = await start(["ren/old"]);
    const before = await statusOf("ren/old");
    // It goes stale under its old path.
    const staleAt = new Date(Date.now() + 120_000);
    expect(await checkFreshness(t.kernel, staleAt)).toBeGreaterThan(0);
    models.delete("ren/old");
    await deploy([{ ...manifest("model", "ren/new", body), key: "ren/old" } as Any]);
    const after = await statusOf("ren/new");
    expect(after.last).toEqual(before.last);
    expect(after.lastSucceededAt).toBe(before.lastSucceededAt);
    expect(after.inputsChanged).toBe(false);
    await step();
    expect(await statuses("ren/new")).toEqual([]);
    const listed = await alice.get(`${ws()}/pipeline-runs?model=ren/new`);
    expect(listed.body.items.map((one: Any) => one.id)).toEqual([id]);
    // It is stale already, so it is not said a second time; its next run makes it fresh.
    expect(await checkFreshness(t.kernel, staleAt)).toBe(0);
    await start(["ren/new"]);
    const open = await t.db
      .selectFrom("model_freshness")
      .select("id")
      .where("model_path", "like", "ren/%")
      .where("fresh_at", "is", null)
      .execute();
    expect(open).toEqual([]);
  });

  test("has one run at a time, also when one was made before the rename", async () => {
    const body = { sql: "select ref from events where note = 'mv'" };
    await deploy([manifest("model", "mv/old", body)]);
    const { id: first } = await runModels(t.kernel, {
      workspaceId: dev,
      models: ["mv/old"],
      trigger: { type: "manual" },
      ...by,
    });
    models.delete("mv/old");
    await deploy([{ ...manifest("model", "mv/new", body), key: "mv/old" } as Any]);
    expect(await onSchedule("mv/new")).toEqual({ skipped: "overlap" });
    const { id: second } = await runModels(t.kernel, {
      workspaceId: dev,
      models: ["mv/new"],
      trigger: { type: "manual" },
      ...by,
    });
    const runs = await t.db
      .selectFrom("model_run")
      .select(["id", "pipeline_run_id", "status", "waiting_for"])
      .where("pipeline_run_id", "in", [first, second])
      .execute();
    const of = (id: string) => runs.find((one) => one.pipeline_run_id === id);
    expect(of(first)?.status).toBe("queued");
    expect(of(second)).toMatchObject({ status: "waiting", waiting_for: of(first)?.id });
    await drain();
    expect(await refs("mv/new")).toEqual([]);
  });

  test("is found by a table that was stale before the upgrade", async () => {
    await deploy([
      manifest("model", "up/old", { sql: "select ref from events where note = 'up'" }),
    ]);
    const { id } = await t.db
      .selectFrom("resource")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("path", "=", "up/old")
      .executeTakeFirstOrThrow();
    await t.db
      .insertInto("model_freshness")
      .values({
        id: randomUUID(),
        tenant_id: tenant,
        workspace_id: dev,
        model_path: "up/old",
        resource_id: null,
        stale_since: new Date(),
      })
      .execute();
    // The statement of the migration that fills it in.
    const migration = await readFile(
      new URL("../../../packages/db/migrations/0148_model_run_version.sql", import.meta.url),
      "utf8",
    );
    const fill = /update model_freshness[^;]+;/.exec(migration)?.[0] as string;
    await sql.raw(fill).execute(t.db);
    const row = await t.db
      .selectFrom("model_freshness")
      .select("resource_id")
      .where("model_path", "=", "up/old")
      .executeTakeFirstOrThrow();
    expect(row.resource_id).toBe(id);
  });

  test("a stale time that a replica of the version before writes is the model's, and its next run ends it", async () => {
    await deploy([
      manifest("model", "up/mixed", {
        sql: "select ref from events where note = 'mixed'",
        freshness: { withinSeconds: 60 },
      }),
    ]);
    await start(["up/mixed"]);
    const stale = () =>
      t.db
        .selectFrom("model_freshness")
        .select("fresh_at")
        .where("model_path", "=", "up/mixed")
        .execute();
    await t.db
      .insertInto("model_freshness")
      .values({
        id: randomUUID(),
        tenant_id: tenant,
        workspace_id: dev,
        model_path: "up/mixed",
        resource_id: null,
        stale_since: new Date(),
      })
      .execute();
    // It is known to be stale already: no second row, and no second alert.
    await checkFreshness(t.kernel, new Date(Date.now() + 3_600_000));
    expect(await stale()).toEqual([{ fresh_at: null }]);
    await start(["up/mixed"]);
    expect((await stale())[0]?.fresh_at).not.toBeNull();
  });
});

describe("a write whose answer to its commit was lost", () => {
  const MODES = {
    append: { writeMode: "append" },
    merge: { writeMode: "merge", mergeKey: ["ref"] },
    history: { writeMode: "history", mergeKey: ["ref"] },
  };

  /** The next write is kept or rolled back, and then its connection is lost. */
  async function losingTheAnswer(kept: boolean, work: () => Promise<void>) {
    const { models: pool } = await t.kernel.data.forTenant(tenant);
    const begin = pool.transaction;
    pool.transaction = (() => ({
      execute: async (write: Any) => {
        const lost = new Error("Connection terminated unexpectedly");
        await begin
          .call(pool)
          .execute(async (trx: Any) => {
            await write(trx);
            if (!kept) throw lost;
          })
          .catch((error: unknown) => {
            if (error !== lost) throw error;
          });
        throw lost;
      },
    })) as Any;
    try {
      await work();
    } finally {
      pool.transaction = begin;
    }
  }

  /** While it lasts, the tenant's database gives no answer to who asks if a write was kept. */
  function away() {
    const data = t.kernel.data;
    const real = data.forTenant;
    data.forTenant = (async (id: string) => {
      const store = await real.call(data, id);
      const owner = new Proxy(store.owner, {
        get(on, name) {
          if (name === "transaction") {
            throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
          }
          const value = Reflect.get(on, name, on);
          return typeof value === "function" ? value.bind(on) : value;
        },
      });
      return Object.assign(Object.create(store), { owner });
    }) as typeof real;
    return () => {
      data.forTenant = real;
    };
  }

  const runsOf = (path: string) =>
    t.db
      .selectFrom("model_run")
      .select(["status", "error"])
      .where("model_path", "=", path)
      .orderBy("id")
      .execute();
  /** Each time an hour further on, so that what waits to be asked again is due. */
  let hours = 0;
  const later = () => {
    hours += 1;
    return new Date(Date.now() + hours * 3_600_000);
  };

  /** A model of its own table with one new row, started by it, whose answer is lost. */
  async function lost(name: string, more: Record<string, unknown>, kept: boolean) {
    while ((await step()) > 0);
    await deploy([
      manifest("table", `src_${name}`, { columns: { ref: { type: "text" } } }),
      manifest("model", `ans/${name}`, { sql: `select ref from src_${name}`, ...INPUTS, ...more }),
    ]);
    const made = await alice.post(`${ws()}/rows/src_${name}`, { rows: [{ ref: "one" }] });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    await foldAllChanges(t.kernel);
    await losingTheAnswer(kept, async () => {
      expect(await startChangedModels(t.kernel, later())).toBe(1);
      await runModelJobs(t.kernel);
      await settleModelJobs(t.kernel);
    });
    return `ans/${name}`;
  }

  test.each(Object.entries(MODES))(
    "%s: the rows are kept once, and nothing runs until the database has said so",
    async (mode, more) => {
      const back = away();
      let path: string;
      try {
        path = await lost(mode, more, true);
        expect(await runsOf(path)).toMatchObject([
          { status: "running", error: { code: "asking" } },
        ]);
        // Asked again and again: no answer, and no run is started by the change.
        for (let i = 0; i < 3; i += 1) {
          await askUnansweredModelRuns(t.kernel, later());
          expect(await startChangedModels(t.kernel, later())).toBe(0);
        }
        // A person's run waits behind it.
        await runModels(t.kernel, {
          workspaceId: dev,
          models: [path],
          trigger: { type: "manual" },
          ...by,
        });
        await runModelJobs(t.kernel);
        await settleModelJobs(t.kernel);
        expect((await runsOf(path)).map((one) => one.status)).toEqual(["running", "waiting"]);
      } finally {
        back();
      }
      expect(await rowsOf(path, "ref")).toHaveLength(1);
      await askUnansweredModelRuns(t.kernel, later());
      expect((await runsOf(path))[0]).toMatchObject({
        status: "succeeded",
        error: { code: "record_lost" },
      });
      await drain();
      expect((await runsOf(path)).map((one) => one.status)).toEqual(["succeeded", "succeeded"]);
      // The person's run did what a second run does: only an append adds the row again.
      expect(await rowsOf(path, "ref")).toHaveLength(mode === "append" ? 2 : 1);
      await step();
      expect(await runsOf(path)).toHaveLength(2);
    },
  );

  test("append: with the database back at once, it is settled at once, and the row is there once", async () => {
    const path = await lost("quick", MODES.append, true);
    expect(await runsOf(path)).toMatchObject([
      { status: "succeeded", error: { code: "record_lost" } },
    ]);
    await step();
    expect(await runsOf(path)).toHaveLength(1);
    expect(await rowsOf(path, "ref")).toHaveLength(1);
  });

  test("append: a write that was not kept says so, and is run again", async () => {
    const path = await lost("gone", MODES.append, false);
    const [run] = await runsOf(path);
    expect(run).toMatchObject({ status: "failed", error: { code: "interrupted" } });
    expect((run?.error as Any)?.message).toContain("Nothing was written.");
    await step();
    expect((await runsOf(path)).map((one) => one.status)).toEqual(["failed", "succeeded"]);
    expect(await rowsOf(path, "ref")).toHaveLength(1);
  });

  const errorOf = async (path: string): Promise<Any> => (await runsOf(path))[0]?.error;
  const pipelineOf = async (path: string) =>
    t.db
      .selectFrom("pipeline_run as p")
      .innerJoin("model_run as m", "m.pipeline_run_id", "p.id")
      .select(["p.id", "p.status", "p.finished_at", "p.alert"])
      .where("m.model_path", "=", path)
      .orderBy("p.id")
      .executeTakeFirstOrThrow();

  test("a person can end a run whose database gives no answer, and its change does not add the row again", async () => {
    const back = away();
    let path: string;
    try {
      path = await lost("ended", MODES.append, true);
      const { id } = await pipelineOf(path);
      expect((await alice.post(`${ws()}/pipeline-runs/${id}/cancel`, {})).status).toBe(200);
      expect(await runsOf(path)).toMatchObject([
        { status: "cancelled", error: { code: "not_known" } },
      ]);
      expect((await errorOf(path)).message).toContain(
        "Volvel does not know if the rows were saved",
      );
      const ended = await pipelineOf(path);
      expect(ended.status).toBe("cancelled");
      expect(ended.finished_at).not.toBeNull();
    } finally {
      back();
    }
    await askUnansweredModelRuns(t.kernel, later());
    await step();
    expect(await runsOf(path)).toHaveLength(1);
    expect(await rowsOf(path, "ref")).toHaveLength(1);
  });

  test("a cancel says what the database says, when it answers by then", async () => {
    const back = away();
    let path: string;
    try {
      path = await lost("told", MODES.append, true);
    } finally {
      back();
    }
    await cancelPipelineRun(t.kernel, (await pipelineOf(path)).id);
    expect(await runsOf(path)).toMatchObject([
      { status: "succeeded", error: { code: "record_lost" } },
    ]);
    expect((await pipelineOf(path)).finished_at).not.toBeNull();
  });

  test("a canceled run that wrote nothing is canceled, and its trigger does not start it again", async () => {
    const back = away();
    let path: string;
    try {
      path = await lost("undone", MODES.append, false);
    } finally {
      back();
    }
    await cancelPipelineRun(t.kernel, (await pipelineOf(path)).id);
    expect(await runsOf(path)).toMatchObject([
      { status: "cancelled", error: { code: "cancelled" } },
    ]);
    expect((await errorOf(path)).message).toContain("Nothing was written");
    expect((await pipelineOf(path)).status).toBe("cancelled");
    expect(await startChangedModels(t.kernel, later())).toBe(0);
    expect(await rowsOf(path, "ref")).toHaveLength(0);
  });

  test("a cancel of three models with no answer waits once, and is in the audit log before that", async () => {
    const back = away();
    let path: string;
    try {
      path = await lost("three", MODES.append, true);
    } finally {
      back();
    }
    const { id } = await pipelineOf(path);
    for (const n of [1, 2]) {
      await sql`insert into model_run select (jsonb_populate_record(null::model_run,
        to_jsonb(x) || ${JSON.stringify({ id: newId(), position: n, job_id: null })}::jsonb)).*
        from model_run x where x.pipeline_run_id = ${id} and x.position = 0`.execute(t.db);
    }
    const real = t.kernel.data.forTenant;
    t.kernel.data.forTenant = (() => new Promise(() => {})) as unknown as typeof real;
    try {
      const from = Date.now();
      const asked = alice.post(`${ws()}/pipeline-runs/${id}/cancel`, {});
      await sleep(3000);
      const entries = await t.db
        .selectFrom("audit_entry")
        .select("id")
        .where("action", "=", "pipeline_run.cancelled")
        .where("target_id", "=", id)
        .execute();
      expect((await asked).status).toBe(200);
      expect(Date.now() - from).toBeLessThan(15_000);
      expect(entries).toHaveLength(1);
    } finally {
      t.kernel.data.forTenant = real;
    }
    expect((await runsOf(path)).map((one) => (one.error as Any).code)).toEqual(
      Array(3).fill("not_known"),
    );
  }, 60_000);

  test("a cancel does not wait for a connection that was dropped in silence", async () => {
    const back = away();
    let path: string;
    try {
      path = await lost("silent", MODES.append, true);
    } finally {
      back();
    }
    const real = t.kernel.data.forTenant;
    t.kernel.data.forTenant = (() => new Promise(() => {})) as unknown as typeof real;
    try {
      await cancelPipelineRun(t.kernel, (await pipelineOf(path)).id);
    } finally {
      t.kernel.data.forTenant = real;
    }
    expect(await runsOf(path)).toMatchObject([
      { status: "cancelled", error: { code: "not_known" } },
    ]);
    expect((await pipelineOf(path)).finished_at).not.toBeNull();
  }, 30_000);

  test("people are told once, after five minutes", async () => {
    await t.db
      .updateTable("workspace")
      .set({ failure_alert: JSON.stringify({ notify: "nowhere" }) })
      .where("id", "=", dev)
      .execute();
    const back = away();
    try {
      const path = await lost("alerted", MODES.append, true);
      const inMinutes = (n: number) => new Date(Date.now() + n * 60_000);
      await askUnansweredModelRuns(t.kernel, inMinutes(4));
      expect((await pipelineOf(path)).alert).toBeNull();
      await askUnansweredModelRuns(t.kernel, inMinutes(6));
      const first = (await pipelineOf(path)).alert as Any;
      expect(first.alertedAt).toBeDefined();
      await askUnansweredModelRuns(t.kernel, inMinutes(60));
      expect((await pipelineOf(path)).alert).toEqual(first);
      await cancelPipelineRun(t.kernel, (await pipelineOf(path)).id);
    } finally {
      back();
      await t.db
        .updateTable("workspace")
        .set({ failure_alert: JSON.stringify({}) })
        .where("id", "=", dev)
        .execute();
    }
  });

  test("the wait grows with each ask that has no answer", async () => {
    const back = away();
    try {
      const path = await lost("patient", MODES.append, true);
      const waits: number[] = [];
      let now = new Date();
      for (let i = 0; i < 9; i += 1) {
        now = new Date(now.getTime() + 3_600_000);
        await askUnansweredModelRuns(t.kernel, now);
        const error = await errorOf(path);
        waits.push((Date.parse(error.next) - now.getTime()) / 1000);
        // Not due yet: nothing is asked.
        await askUnansweredModelRuns(t.kernel, new Date(now.getTime() + 1000));
        expect((await errorOf(path)).asks).toBe(error.asks);
      }
      expect(waits[0]).toBeGreaterThanOrEqual(5);
      expect(waits[2]).toBe((waits[1] as number) * 2);
      expect(waits.at(-1)).toBe(300);
      await cancelPipelineRun(t.kernel, (await pipelineOf(path)).id);
    } finally {
      back();
    }
  });

  test("a stop of Volvel right after it takes a dead job leaves the question open, and it is asked", async () => {
    while ((await step()) > 0);
    await deploy([
      manifest("table", "src_dead", { columns: { ref: { type: "text" } } }),
      manifest("model", "ans/dead", { sql: "select ref from src_dead", ...MODES.append }),
    ]);
    await runModels(t.kernel, {
      workspaceId: dev,
      models: ["ans/dead"],
      trigger: { type: "manual" },
      ...by,
    });
    const job = await t.kernel.queue.claim("models");
    await t.kernel.queue.fail("models", job?.id as string, {});
    // The job is taken, and Volvel stops here.
    expect(await takeDeadJob(t.kernel)).not.toBeNull();
    expect(await runsOf("ans/dead")).toMatchObject([{ error: { code: "asking" } }]);
    await askUnansweredModelRuns(t.kernel, later());
    expect(await runsOf("ans/dead")).toMatchObject([{ status: "failed", error: { code: "lost" } }]);
    expect((await pipelineOf("ans/dead")).finished_at).not.toBeNull();
  });

  test("one database that is away does not delay another's runs, and is asked once for all of its own", async () => {
    const path = "ans/dead";
    const [model] = await t.db
      .selectFrom("model_run")
      .selectAll()
      .where("model_path", "=", path)
      .execute();
    const gone = await createTestDatabase();
    await t.admin.put("/instance/database-locations/gone-db", {
      connectionString: gone.connectionString,
    });
    const other = (
      await t.admin.post("/tenants", {
        slug: "gone",
        name: "Gone",
        dataLocation: "gone-db",
        addCreator: true,
      })
    ).body.id as string;
    const main = (
      await t.admin.post(`/tenants/${other}/workspaces`, {
        slug: "main",
        name: "Main",
        type: "production",
      })
    ).body.id as string;
    await t.kernel.data.forget("gone-db");
    await gone.drop();

    const pipeline = await t.db
      .selectFrom("pipeline_run")
      .selectAll()
      .where("id", "=", model?.pipeline_run_id as string)
      .executeTakeFirstOrThrow();
    const long = new Date(Date.now() - 60_000);
    /** An unanswered run of a tenant, as a copy of the one above. */
    const unanswered = async (tenantId: string, workspaceId: string) => {
      const [p, m] = [newId(), newId()];
      await sql`insert into pipeline_run select (jsonb_populate_record(null::pipeline_run,
        to_jsonb(x) || ${JSON.stringify({ id: p, tenant_id: tenantId, workspace_id: workspaceId, status: "running", finished_at: null, error: null })}::jsonb)).*
        from pipeline_run x where x.id = ${pipeline.id}`.execute(t.db);
      await sql`insert into model_run select (jsonb_populate_record(null::model_run,
        to_jsonb(x) || ${JSON.stringify({ id: m, tenant_id: tenantId, workspace_id: workspaceId, pipeline_run_id: p, resource_id: null, job_id: null, status: "running", finished_at: null, error: asking("stopped", long) })}::jsonb)).*
        from model_run x where x.id = ${model?.id as string}`.execute(t.db);
      return m;
    };
    const away_: string[] = [];
    for (let i = 0; i < 5; i += 1) away_.push(await unanswered(other, main));
    const here = await unanswered(tenant, dev);
    const real = t.kernel.data.forTenant;
    let opened = 0;
    t.kernel.data.forTenant = (async (id: string) => {
      if (id === other) opened += 1;
      return real.call(t.kernel.data, id);
    }) as typeof real;
    try {
      await askUnansweredModelRuns(t.kernel);
    } finally {
      t.kernel.data.forTenant = real;
    }
    expect(opened).toBe(1);
    const now = await t.db
      .selectFrom("model_run")
      .select(["id", "status", "error"])
      .where("id", "in", [here, ...away_])
      .execute();
    expect(now.find((one) => one.id === here)?.status).toBe("failed");
    const waiting = now.filter((one) => one.id !== here);
    expect(waiting.map((one) => one.status)).toEqual(Array(5).fill("running"));
    expect(new Set(waiting.map((one) => (one.error as Any).next)).size).toBe(1);

    // The tenant can still be deleted with its tables left behind, with no cancel before it.
    const deletion = (more: object) =>
      t.admin.post(`/tenants/${other}/deletion`, { confirm: "gone", ...more });
    expect((await deletion({})).status).toBe(409);
    const done = await deletion({ tablesLeftBehind: true });
    expect(done.status, JSON.stringify(done.body)).toBe(204);
  });

  test("a write that ends while it is asked about is seen, whatever isolation the server gives by default", async () => {
    const id = randomUUID();
    const store = await t.kernel.data.forTenant(tenant);
    const writing = await store.owner.startTransaction().execute();
    try {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`vx_model_run:${id}`}, 0))`.execute(
        writing,
      );
      await sql`insert into data_model_write (model_run_id, table_id) values (${id}, ${randomUUID()})`.execute(
        writing,
      );
      // Every connection of the pool takes the default as a new one would.
      const owner = new Proxy(store.owner, {
        get(on, name) {
          if (name !== "transaction") {
            const value = Reflect.get(on, name, on);
            return typeof value === "function" ? value.bind(on) : value;
          }
          return () => {
            let level = "repeatable read";
            const made = {
              setIsolationLevel(given: string) {
                level = given;
                return made;
              },
              execute: (work: Any) =>
                on
                  .transaction()
                  .setIsolationLevel(level as Any)
                  .execute(work),
            };
            return made;
          };
        },
      });
      const asked = writeKept(Object.assign(Object.create(store), { owner }), id);
      await sleep(300);
      await writing.commit().execute();
      expect(await asked).toBe(true);
    } finally {
      if (!writing.isCommitted) await writing.rollback().execute();
    }
  });

  test("a write that has not ended is waited for, not taken for one that wrote nothing", async () => {
    const id = randomUUID();
    const { owner } = await t.kernel.data.forTenant(tenant);
    const writing = await owner.startTransaction().execute();
    try {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`vx_model_run:${id}`}, 0))`.execute(
        writing,
      );
      await expect(writeKept(await t.kernel.data.forTenant(tenant), id)).rejects.toMatchObject({
        code: "55P03",
      });
    } finally {
      await writing.rollback().execute();
    }
    expect(await writeKept(await t.kernel.data.forTenant(tenant), id)).toBe(false);
  });
});
