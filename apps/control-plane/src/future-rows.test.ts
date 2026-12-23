import { setTimeout as sleep } from "node:timers/promises";
import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { createModelRun, runModel } from "./kernel/data/model-run.js";
import { modelPartitions } from "./kernel/partitions.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Rows whose `by` is in the future (#1068, decision 0034): every read of an incremental model
 * leaves them until their time, so none is the highest value a next run starts from. A table that
 * holds some already, written before the model read by `by` or by an older release, goes on from
 * the rows whose time had come when they were written.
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
      .select(["id", "model_path", "status", "slice", "error"])
      .where("workspace_id", "=", dev)
      .where("status", "in", ["waiting", "queued", "running"])
      .executeTakeFirst();
    if (!going) return;
    if (i === 49) throw new Error(`the model runs did not end: ${JSON.stringify(going)}`);
  }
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

/** The derived table, or the input, as SQL names it. */
async function physicalOf(path: string) {
  const found = await t.db
    .selectFrom("data_table")
    .select("physical_name")
    .where("workspace_id", "=", dev)
    .where("name", "=", path)
    .where("status", "=", "active")
    .executeTakeFirstOrThrow();
  return `"${workspaceSchema(dev)}"."${found.physical_name}"`;
}

/** As if `days` had passed: every time a table keeps, its rows' own included, is that much older. */
async function age(path: string, columns: string[], days: number, where = "true") {
  const older = ["created_at", "updated_at", ...columns].map(
    (name) => `${name} = ${name} - ${name === "day" ? days : `interval '${days} days'`}`,
  );
  await sql
    .raw(`update ${await physicalOf(path)} set ${older.join(", ")} where ${where}`)
    .execute(t.db);
}

const refs = async (path: string) => (await rowsOf(path, "ref")).map((one) => one.ref);

async function started(model: string, more: Record<string, unknown>) {
  const asked = await alice.post(`${ws()}/models/run`, { model, ...more });
  expect(asked.status, JSON.stringify(asked.body)).toBe(201);
  await drain();
  const { body } = await alice.get(`${ws()}/pipeline-runs/${asked.body.pipelineRun.id}`);
  expect(body.pipelineRun.status, JSON.stringify(body.modelRuns)).toBe("succeeded");
  return body.modelRuns as Any[];
}

const DAY = 24 * 60;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const HOW = {
  merge: { writeMode: "merge", mergeKey: ["ref"] },
  replace: { writeMode: "replace" },
  history: { writeMode: "history", mergeKey: ["ref"], history: { at: "happened" } },
} as const;
const MODES = ["merge", "replace", "history"] as const;
/** A model of the events with a note; read by `happened` unless it is not incremental yet. */
const model = (path: string, note: string, mode: (typeof MODES)[number], incremental = true) =>
  manifest("model", path, {
    sql: `select ref, amount, happened from events where note = '${note}'`,
    ...HOW[mode],
    ...(incremental ? { incremental: { by: "happened", lookback: "1 day" } } : {}),
  });

describe.each(MODES)("a row in the future, %s", (mode) => {
  test("waits at the first run and a full refresh, and is read once when its time comes", async () => {
    const note = `wait-${mode}`;
    const path = `wait/${mode}`;
    await insert([
      { ref: "old", amount: 1, happened: minutes(-60), note },
      { ref: "soon", amount: 1, happened: new Date(Date.now() + 4_000).toISOString(), note },
      { ref: "year", amount: 1, happened: minutes(365 * DAY), note },
    ]);
    await deploy([model(path, note, mode)]);
    const first = await run(path);
    expect(first.status, JSON.stringify(first.error)).toBe("succeeded");
    expect(await refs(path)).toEqual(["old"]);
    expect(first).toMatchObject({ window_from: null, rows_given: "1" });
    expect(first.window_to).not.toBeNull();

    await insert([{ ref: "new", amount: 1, happened: minutes(-1), note }]);
    expect((await run(path)).status).toBe("succeeded");
    expect(await refs(path)).toEqual(["new", "old"]);
    const [full] = await started(path, { full: true });
    expect(full.window.from).toBeNull();
    // A key whose row waits is still given: a history does not close it.
    expect(full.rows.gone ?? 0).toBe(0);
    expect(await refs(path)).toEqual(["new", "old"]);

    await sleep(4_000);
    expect((await run(path)).status).toBe("succeeded");
    expect((await run(path)).status).toBe("succeeded");
    expect(await refs(path)).toEqual(["new", "old", "soon"]);
  });

  test("a table that holds some goes on from the rows before them, with none skipped or doubled", async () => {
    const note = `held-${mode}`;
    const path = `held/${mode}`;
    await insert([
      { ref: "old", amount: 1, happened: minutes(-60), note },
      { ref: "moved", amount: 1, happened: minutes(300 * DAY), note },
      { ref: "ten", amount: 1, happened: minutes(10 * DAY), note },
      { ref: "year", amount: 1, happened: minutes(365 * DAY), note },
    ]);
    // Not incremental yet: every row is written, those to come too.
    await deploy([model(path, note, mode, false)]);
    expect((await run(path)).status).toBe("succeeded");
    expect(await refs(path)).toHaveLength(4);
    await deploy([model(path, note, mode)]);

    // Twenty days on, "ten" is ten days old. A row of fifteen days ago has not been read, and
    // the highest value before now would pass over it.
    const times = ["happened", ...(mode === "history" ? ["valid_from", "valid_to"] : [])];
    await age(path, times, 20);
    await age("events", ["happened"], 20, `note = '${note}'`);
    await insert([{ ref: "between", amount: 1, happened: minutes(-15 * DAY), note }]);
    // And one of the rows to come was moved to a day that has.
    const at = new Date(Date.now() - 60_000).toISOString();
    await sql
      .raw(`update ${await physicalOf("events")} set happened = '${at}', amount = 7
        where note = '${note}' and ref = 'moved'`)
      .execute(t.db);
    const next = await run(path);
    expect(next.status, JSON.stringify(next.error)).toBe("succeeded");
    const kept = mode === "merge" ? ["year"] : [];
    expect(await refs(path)).toEqual(["between", "moved", "old", "ten", ...kept]);
    expect((await rowsOf(path, "ref")).find((one) => one.ref === "moved").amount).toBe(7);

    // The year passes. The row comes back, once.
    await age(path, times, 350);
    await age("events", ["happened"], 350, `note = '${note}'`);
    expect((await run(path)).status).toBe("succeeded");
    expect(await refs(path)).toEqual(["between", "moved", "old", "ten", "year"]);
  });
});

describe("a history's versions to come", () => {
  const versions = async (path: string) =>
    (await rowsOf(path, "valid_from")).map((one) => ({
      ref: one.ref,
      amount: one.amount,
      from: one.valid_from,
      current: one.is_current,
    }));
  const corrected = async (note: string, ref: string, set: string) =>
    sql
      .raw(
        `update ${await physicalOf("events")} set ${set} where note = '${note}' and ref = '${ref}'`,
      )
      .execute(t.db);

  test("go when the row was corrected since to a time that has come, with or without another change", async () => {
    const note = "corrected";
    const path = "corrected/history";
    const [old, soon] = [minutes(-60), minutes(-5)];
    await insert([
      { ref: "old", amount: 1, happened: old, note },
      { ref: "dated", amount: 1, happened: minutes(300 * DAY), note },
      { ref: "both", amount: 1, happened: minutes(300 * DAY), note },
    ]);
    await deploy([model(path, note, "history", false)]);
    expect((await run(path)).status).toBe("succeeded");
    await corrected(note, "dated", `happened = '${soon}'`);
    // A run between, by the write as it was: only the date differs, so the version is left as it is.
    expect((await run(path)).status).toBe("succeeded");
    await corrected(note, "both", `happened = '${soon}', amount = 2`);

    await deploy([model(path, note, "history")]);
    const next = await run(path);
    expect(next, JSON.stringify(next.error)).toMatchObject({
      status: "succeeded",
      rows_deleted: "2",
    });
    expect(new Set(await versions(path))).toEqual(
      new Set([
        { ref: "old", amount: 1, from: old, current: true },
        { ref: "dated", amount: 1, from: soon, current: true },
        { ref: "both", amount: 2, from: soon, current: true },
      ]),
    );
  });

  test("dated by another column before are taken out by a full refresh", async () => {
    const note = "redated";
    const path = "redated/history";
    const happened = minutes(-60);
    await insert([{ ref: "one", amount: 1, happened, day: day(300), note }]);
    const by = (at: "day" | "happened") =>
      manifest("model", path, {
        sql: `select ref, amount, happened, day from events where note = '${note}'`,
        writeMode: "history",
        mergeKey: ["ref"],
        history: { at, track: ["amount"] },
        incremental: { by: "happened", lookback: "1 day" },
      });
    await deploy([by("day")]);
    expect((await run(path)).status).toBe("succeeded");
    await deploy([by("happened")]);
    await corrected(note, "one", "amount = 2");
    // A window looks where the index does. It refuses the change, and loses nothing.
    expect(await run(path)).toMatchObject({ status: "failed", error: { code: "dated_early" } });
    await started(path, { full: true });
    expect(await versions(path)).toEqual([
      { ref: "one", amount: 2, from: happened, current: true },
    ]);
  });
});

describe("what a next run starts from", () => {
  test("a merge that leaves a held row as it is still moves on, and does not read more each time", async () => {
    const note = "same";
    await insert([
      { ref: "old", amount: 1, happened: minutes(-60), note },
      { ref: "ten", amount: 1, happened: minutes(10 * DAY), note },
    ]);
    await deploy([model("same/merged", note, "merge", false)]);
    await run("same/merged");
    await deploy([model("same/merged", note, "merge")]);
    const pass = async (days: number) => {
      await age("same/merged", ["happened"], days);
      await age("events", ["happened"], days, `note = '${note}'`);
      return run("same/merged");
    };
    // "ten" is the newest row, and never written again: the window stays where it was, and holds
    // the same two rows however long nothing new comes.
    for (const days of [20, 100, 1000]) {
      expect(await pass(days)).toMatchObject({
        status: "succeeded",
        rows_given: "2",
        rows_updated: "0",
      });
    }
    // One new row, and the window starts at it.
    await insert([{ ref: "new", amount: 1, happened: minutes(-5), note }]);
    expect(await run("same/merged")).toMatchObject({ rows_given: "3", rows_inserted: "1" });
    expect(await run("same/merged")).toMatchObject({ rows_given: "1", rows_inserted: "0" });
  });

  test("a table whose every row was written ahead of its time is read whole again, and loses none", async () => {
    const note = "ahead";
    await insert([{ ref: "ten", amount: 1, happened: minutes(10 * DAY), note }]);
    for (const mode of ["merge", "replace"] as const) {
      const path = `ahead/${mode}`;
      await deploy([model(path, note, mode, false)]);
      await run(path);
      await deploy([model(path, note, mode)]);
      await age(path, ["happened"], 20);
    }
    await age("events", ["happened"], 20, `note = '${note}'`);
    await insert([{ ref: "nine", amount: 1, happened: minutes(-19 * DAY), note }]);
    for (const path of ["ahead/merge", "ahead/replace"]) {
      expect(await run(path)).toMatchObject({ status: "succeeded", window_from: null });
      expect(await refs(path)).toEqual(["nine", "ten"]);
    }
  });

  test("a backfill of old days does not move it, and one into the future writes nothing to come", async () => {
    const note = "fill";
    await insert([
      { ref: "a", day: day(-40), note },
      { ref: "b", day: day(-3), note },
      { ref: "c", day: day(20), note },
    ]);
    await deploy([
      manifest("model", "fill/days", {
        sql: "select ref, day from events where note = 'fill'",
        incremental: { by: "day", lookback: "1 day" },
      }),
    ]);
    await run("fill/days");
    await started("fill/days", { range: { from: day(-41), to: day(-39) } });
    expect(await run("fill/days")).toMatchObject({ window_from: day(-4), watermark: day(-3) });
    const slices = await started("fill/days", {
      range: { from: day(-3), to: day(70) },
      slice: "month",
    });
    // No slice reads past today; one of days to come is empty.
    expect(slices.length).toBeGreaterThan(2);
    for (const { window } of slices) {
      expect(window.to <= day(1) || window.to === window.from, JSON.stringify(window)).toBe(true);
    }
    await insert([{ ref: "d", day: day(0), note }]);
    expect((await run("fill/days")).status).toBe("succeeded");
    expect(await refs("fill/days")).toEqual(["a", "b", "d"]);
  });

  test("an integer has no time to wait for: its highest value is the table's", async () => {
    await insert([
      { ref: "a", seq: 1, note: "seq" },
      { ref: "b", seq: 9_000_000, note: "seq" },
    ]);
    await deploy([
      manifest("model", "seq/merged", {
        sql: "select ref, seq from events where note = 'seq'",
        writeMode: "merge",
        mergeKey: ["ref"],
        incremental: { by: "seq", lookback: 10 },
      }),
    ]);
    const first = await run("seq/merged");
    expect(first).toMatchObject({ rows_given: "2", window_to: null, watermark: "9000000" });
    expect(first.statement).not.toContain("$1");
  });

  test("a row with no `by` is read by a full read, as before", async () => {
    await insert([
      { ref: "none", note: "null" },
      { ref: "old", happened: minutes(-60), note: "null" },
    ]);
    await deploy([model("null/merged", "null", "merge")]);
    await run("null/merged");
    expect(await refs("null/merged")).toEqual(["none", "old"]);
  });
});

test("the partitions of days to come go with their rows", async () => {
  const note = "cells";
  const parts = (partition: boolean) =>
    manifest("model", "cells/days", {
      sql: "select ref, day from events where note = 'cells'",
      ...(partition ? { incremental: { by: "day", lookback: "1 day" }, partition: "day" } : {}),
    });
  await insert([
    { ref: "a", day: day(-1), note },
    { ref: "b", day: day(5), note },
  ]);
  await deploy([parts(false)]);
  await run("cells/days");
  await deploy([parts(true)]);
  const cell = async () =>
    (
      await modelPartitions(t.kernel, { id: dev, tenantId: tenant }, "cells/days", {
        from: day(5),
        to: day(5),
      })
    ).partitions[0];
  expect(await cell()).toMatchObject({ state: "built_no_record", rows: 1 });
  // As a release before this one recorded it.
  const { id } = await t.db
    .selectFrom("resource")
    .select("id")
    .where("path", "=", "cells/days")
    .executeTakeFirstOrThrow();
  await t.db
    .insertInto("model_partition")
    .values({
      tenant_id: tenant,
      workspace_id: dev,
      resource_id: id,
      grain: "day",
      starts: day(5),
      status: "succeeded",
      rows: 1,
      model_run_id: null,
      pipeline_run_id: null,
      succeeded_at: new Date(),
      finished_at: new Date(),
    })
    .execute();
  expect(await run("cells/days")).toMatchObject({ status: "succeeded", rows_deleted: "2" });
  expect(await cell()).toMatchObject({ state: "never_run", rows: null });
});
