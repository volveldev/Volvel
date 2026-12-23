import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { createModelRun, runModel } from "./kernel/data/model-run.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Incremental models (#522, decision 0019): a run reads the rows whose `by` is in a window, from
 * the highest value its table holds less the lookback (included) to the run's start (excluded),
 * with the bounds bound and never written into the statement. A merge merges the window, a
 * replace replaces it, an append is refused. The first run and a full refresh read every row.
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
    formatVersion: 1 as const,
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

async function run(path: string) {
  return runModel(t.kernel, await createModelRun(t.kernel, { workspaceId: dev, path }));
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

/** A time some minutes from now, as the API takes one. */
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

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
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  await deploy([]);
});

afterAll(async () => {
  await t?.stop();
});

describe("the check", () => {
  test("refuses an append, a column the SELECT does not give, and a type that cannot order", async () => {
    const appended = await deployed([
      manifest("model", "bad/appended", {
        sql: "select ref, happened from events",
        writeMode: "append",
        incremental: { by: "happened" },
      }),
    ]);
    expect(appended.status).toBe(400);
    expect(JSON.stringify(appended.body)).toContain(
      "An incremental model merges or replaces the rows it reads",
    );

    const missing = await deployed([
      manifest("model", "bad/missing", {
        sql: "select ref, happened from events",
        incremental: { by: "changed_at" },
      }),
    ]);
    expect(missing.status).toBe(400);
    expect(JSON.stringify(missing.body)).toContain(
      "names `changed_at`, which the SELECT does not give",
    );

    const text = await deployed([
      manifest("model", "bad/text", {
        sql: "select ref, note from events",
        incremental: { by: "note" },
      }),
    ]);
    expect(text.status).toBe(400);
    expect(JSON.stringify(text.body)).toContain(
      "A model reads past the highest value of a timestamp, a date or an integer column",
    );

    // An integer has no lookback of its own; a date has no hours.
    const integer = await deployed([
      manifest("model", "bad/integer", {
        sql: "select ref, seq from events",
        incremental: { by: "seq" },
      }),
    ]);
    expect(integer.status).toBe(400);
    expect(JSON.stringify(integer.body)).toContain("which has no lookback of its own");
    const hours = await deployed([
      manifest("model", "bad/hours", {
        sql: "select ref, day from events",
        incremental: { by: "day", lookback: "6 hours" },
      }),
    ]);
    expect(hours.status).toBe(400);
    expect(JSON.stringify(hours.body)).toContain("which has no hours");
  });
});

describe("a merge by a timestamp", () => {
  test("reads its window, merges late rows as updated, and keeps the bounds out of the statement", async () => {
    const made = await insert([
      { ref: "a", amount: 1, happened: minutes(-180) },
      { ref: "b", amount: 2, happened: minutes(-120) },
      { ref: "c", amount: 3, happened: minutes(-90) },
    ]);
    await deploy([
      manifest("model", "inc/merged", {
        sql: "select ref, amount, happened from events where note is null",
        writeMode: "merge",
        mergeKey: ["ref"],
        incremental: { by: "happened", lookback: "1 hour" },
        tests: [{ type: "not_null", column: "amount" }],
      }),
    ]);
    // The platform keeps an index on `by`.
    const table = await t.db
      .selectFrom("data_table")
      .select(["physical_name", "id"])
      .where("workspace_id", "=", dev)
      .where("name", "=", "inc/merged")
      .where("status", "=", "active")
      .executeTakeFirstOrThrow();
    const indexes = await sql<{ indexdef: string }>`
      select indexdef from pg_indexes where schemaname = ${workspaceSchema(dev)} and tablename = ${table.physical_name}
    `.execute(t.db);
    expect(indexes.rows.some((one) => /^CREATE INDEX ix_.*\(happened\)$/.test(one.indexdef))).toBe(
      true,
    );

    // The first run reads every row: the table holds no value to start from.
    const first = await run("inc/merged");
    expect(first.status, JSON.stringify(first.error)).toBe("succeeded");
    expect(first).toMatchObject({
      rows_inserted: "3",
      window_by: "happened",
      window_from: null,
      // Every row up to its start (decision 0034).
      window_to: expect.any(String),
    });
    expect(first.watermark).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
    expect(first.statement).toContain(
      `(vx_q."happened" < $1::timestamp with time zone) is not false`,
    );
    expect(first.statement).not.toContain("$2");

    // A late row inside the lookback, one outside it, and a change in the window.
    await insert([
      { ref: "late", amount: 4, happened: minutes(-110) },
      { ref: "old", amount: 5, happened: minutes(-300) },
    ]);
    const changed = await alice.patch(`${ws()}/row/${made[2].id}/events`, { amount: 30 });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const second = await run("inc/merged");
    expect(second.status, JSON.stringify(second.error)).toBe("succeeded");
    // b (−120), late (−110) and c (−90) are in [−150, now): b is read again and left, late is
    // new, c changed. a and old are below the window.
    expect(second).toMatchObject({ rows_given: "3", rows_inserted: "1", rows_updated: "1" });
    expect(second.window_from).not.toBeNull();
    expect(second.window_to).not.toBeNull();
    expect(new Date(`${String(second.window_from).replace(" ", "T")}:00`).getTime()).toBeLessThan(
      new Date(`${String(first.watermark).replace(" ", "T")}:00`).getTime(),
    );
    // The bounds are bound values: the statement says `$1` and `$2`, never the times.
    expect(second.statement).toContain(`vx_q."happened" >= $1::timestamp with time zone`);
    expect(second.statement).toContain(`vx_q."happened" < $2::timestamp with time zone`);
    expect(second.statement).not.toContain(second.window_from);
    // The window comes before the cap.
    expect(second.statement).toMatch(/< \$2::timestamp with time zone limit \d+\) as vx_m/);
    const rows = await rowsOf("inc/merged", "ref");
    expect(rows.map((one) => [one.ref, one.amount])).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 30],
      ["late", 4],
    ]);
  });

  test("reads a row with the same value as the highest again, and leaves one in the future", async () => {
    const at = minutes(-30);
    await insert([{ ref: "t1", amount: 1, happened: at, note: "ties" }]);
    await deploy([
      manifest("model", "inc/ties", {
        sql: "select ref, happened from events where note = 'ties'",
        writeMode: "merge",
        mergeKey: ["ref"],
        incremental: { by: "happened", lookback: "0 minutes" },
      }),
    ]);
    expect(await run("inc/ties")).toMatchObject({ status: "succeeded", rows_inserted: "1" });
    // Written after the run, at the same time as the highest value: the lower bound is included.
    await insert([
      { ref: "t2", amount: 1, happened: at, note: "ties" },
      { ref: "future", amount: 1, happened: minutes(60 * 24), note: "ties" },
    ]);
    const second = await run("inc/ties");
    expect(second).toMatchObject({ status: "succeeded", rows_inserted: "1" });
    expect((await rowsOf("inc/ties", "ref")).map((one) => one.ref)).toEqual(["t1", "t2"]);
    // A value in the future waits for its time, so the watermark does not jump past rows to come.
    expect(second.watermark).toBe(second.window_from);
  });
});

describe("a replace by a date", () => {
  test("replaces the rows of its window, and leaves the days before it", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const dayBefore = (n: number) =>
      new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    await insert([
      { ref: "d1", amount: 10, day: dayBefore(5), note: "days" },
      { ref: "d2", amount: 10, day: dayBefore(1), note: "days" },
      { ref: "d3", amount: 10, day: today, note: "days" },
    ]);
    await deploy([
      manifest("model", "inc/daily", {
        sql: "select day, sum(amount) as total from events where note = 'days' group by day",
        incremental: { by: "day", lookback: "1 day" },
        tests: [{ type: "not_null", column: "total" }],
      }),
    ]);
    const first = await run("inc/daily");
    expect(first).toMatchObject({ status: "succeeded", rows_inserted: "3", watermark: today });
    const before = await rowsOf("inc/daily", "day");

    // A late row for yesterday: the window is [yesterday, tomorrow), so the day's total is whole.
    await insert([{ ref: "d4", amount: 5, day: dayBefore(1), note: "days" }]);
    const second = await run("inc/daily");
    expect(second.status, JSON.stringify(second.error)).toBe("succeeded");
    expect(second).toMatchObject({
      write_mode: "replace",
      window_from: dayBefore(1),
      rows_deleted: "2",
      rows_inserted: "2",
    });
    expect(second.statement).toMatch(
      /^delete from "ws_[0-9a-f]+"\."[^"]+" where "day" >= \$1::date and "day" < \$2::date;\ninsert into/,
    );
    const after = await rowsOf("inc/daily", "day");
    expect(after.map((one) => [one.day, one.total])).toEqual([
      [dayBefore(5), 10],
      [dayBefore(1), 15],
      [today, 10],
    ]);
    // The day before the window is the row it was.
    expect(after[0].id).toBe(before[0].id);
  });
});

describe("a full refresh", () => {
  test("reads every row and replaces the whole table, and its retry does too", async () => {
    const started = await alice.post(`${ws()}/models/run`, { model: "inc/merged", full: true });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    expect(started.body.pipelineRun.fullRefresh).toBe(true);
    await drain();
    const detail = (await alice.get(`${ws()}/pipeline-runs/${started.body.pipelineRun.id}`)).body;
    expect(detail.pipelineRun.status).toBe("succeeded");
    const [one] = detail.modelRuns;
    expect(one).toMatchObject({
      status: "succeeded",
      writeMode: "replace",
      window: { by: "happened", from: null, to: expect.any(String) },
      // As the model said when it ran (#625): a full refresh replaces, on no key.
      reads: { key: [], by: "happened", lookback: "1 hour", partition: null },
    });
    expect(one.window.watermark).not.toBeNull();
    // Every row with a time, the one below the old window too, with new IDs.
    expect(one.rows).toMatchObject({ inserted: 5, deleted: 4 });
    expect(one.statement).not.toContain("$2");

    // What the console says before the next run, and on the table's page (#528).
    const status = (await alice.get(`${ws()}/models/status?model=inc/merged`)).body;
    expect(status.models[0].kept).toMatchObject({
      by: "happened",
      watermark: one.window.watermark,
    });
    const table = (await alice.get(`${ws()}/tables/inc/merged`)).body;
    expect(table.model.incremental).toMatchObject({ by: "happened" });
    expect(table.model.runs[0]).toMatchObject({
      fullRefresh: true,
      window: one.window,
    });

    const retried = await alice.post(
      `${ws()}/pipeline-runs/${started.body.pipelineRun.id}/retry`,
      {},
    );
    expect(retried.status, JSON.stringify(retried.body)).toBe(201);
    const again = await t.db
      .selectFrom("pipeline_run")
      .select("full_refresh")
      .where("retry_of", "=", started.body.pipelineRun.id)
      .executeTakeFirstOrThrow();
    expect(again.full_refresh).toBe(true);
    await drain();
  });

  test("past the most rows, it says to backfill instead", async () => {
    const limits = t.kernel.config.limits;
    const most = limits.modelRowsMost;
    limits.modelRowsMost = 2;
    try {
      const started = await alice.post(`${ws()}/models/run`, { model: "inc/merged", full: true });
      expect(started.status, JSON.stringify(started.body)).toBe(201);
      await drain();
      const detail = (await alice.get(`${ws()}/pipeline-runs/${started.body.pipelineRun.id}`)).body;
      expect(detail.modelRuns[0].error).toEqual({
        code: "too_many_rows",
        message:
          "A full read gives more than 2 rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written. Backfill the model in slices from its first day instead.",
      });
    } finally {
      limits.modelRowsMost = most;
    }
  });
});

test("a full refresh of a merge names the keys its SELECT repeats, as an ordinary run does (#1067)", async () => {
  await insert([
    { ref: "twice", amount: 1, note: "repeats" },
    { ref: "twice", amount: 2, note: "repeats" },
  ]);
  await deploy([
    manifest("model", "full/repeats", {
      sql: "select ref, amount from events where note = 'repeats'",
      writeMode: "merge",
      mergeKey: ["ref"],
    }),
  ]);
  const ordinary = await run("full/repeats");
  expect(ordinary).toMatchObject({ status: "failed", error: { code: "repeated_key" } });
  const started = await alice.post(`${ws()}/models/run`, { model: "full/repeats", full: true });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  await drain();
  const detail = (await alice.get(`${ws()}/pipeline-runs/${started.body.pipelineRun.id}`)).body;
  expect(detail.modelRuns[0].error).toEqual(ordinary.error);
  // It still wrote as a replace, on no key.
  expect(detail.modelRuns[0]).toMatchObject({ writeMode: "replace", reads: { key: [] } });
});
