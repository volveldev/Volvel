import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { createModelRun, runModel } from "./kernel/data/model-run.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The history write mode (#523, decision 0020): a history model keeps each version of a key's
 * row. A run closes the current versions whose tracked values changed and opens new ones in one
 * statement, changes untracked values in place, closes the keys a full read no longer gives, and
 * fails for an empty key, a repeated key or a change dated before its current version. Its tests
 * look at the current versions it wrote; its key's index is partial; and a merge becomes a
 * history with its rows as current versions, while a history with closed versions cannot become a
 * merge.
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
const CUSTOMERS = manifest("table", "customers", {
  columns: {
    code: { type: "integer" },
    name: { type: "text" },
    region: { type: "text" },
    changed: { type: "timestamp" },
  },
});
// Something listens for the table's event, so that it is kept and can be read back.
const LISTENER = [
  manifest("script", "sink", {
    entry: "sink",
    input: { type: "object" },
    output: { type: "object" },
    timeoutSeconds: 30,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    uses: { connections: [], secrets: [], variables: [] },
  }),
  manifest("trigger", "on-table", {
    type: "event",
    script: "sink",
    event: "platform/table-changed",
  }),
];

const models = new Map<string, BundleManifest>();

async function deployed(given: BundleManifest[]) {
  for (const one of given) models.set(one.path, one);
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [CUSTOMERS, ...LISTENER, ...models.values()],
    code: "export const sink = { execute: async () => ({}) };\n",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  // A bundle already stored is answered 200, and deployed again as it is.
  if (stored.status !== 201 && stored.status !== 200) return stored;
  return alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
}

async function deploy(given: BundleManifest[]) {
  const done = await deployed(given);
  expect(done.status, JSON.stringify(done.body)).toBe(201);
}

async function run(path: string) {
  return runModel(t.kernel, await createModelRun(t.kernel, { workspaceId: dev, path }));
}

const data = async () => (await t.kernel.data.forTenant(tenant)).owner;

async function physicalOf(path: string) {
  return (
    await (
      await data()
    )
      .selectFrom("data_table")
      .select("physical_name")
      .where("workspace_id", "=", dev)
      .where("name", "=", path)
      .where("status", "=", "active")
      .executeTakeFirstOrThrow()
  ).physical_name;
}

/** Changes the source rows straight in the database, as an app's writes would. */
async function change(set: string, where: string) {
  const table = `"${workspaceSchema(dev)}"."${await physicalOf("customers")}"`;
  await sql.raw(`update ${table} set ${set} where ${where}`).execute(await data());
}

async function remove(where: string) {
  const table = `"${workspaceSchema(dev)}"."${await physicalOf("customers")}"`;
  await sql.raw(`delete from ${table} where ${where}`).execute(await data());
}

/** Every version a table holds, as a person reads them: by key, then by when it began. */
async function versionsOf(path: string): Promise<Any[]> {
  const page = await alice.get(`${ws()}/rows/${path}?limit=1000`);
  expect(page.status, JSON.stringify(page.body)).toBe(200);
  return (page.body.items as Any[]).sort(
    (a, b) => a.code - b.code || String(a.valid_from).localeCompare(String(b.valid_from)),
  );
}

async function events(path: string): Promise<Any[]> {
  return (
    (await alice.get(`${ws()}/events?name=platform/table-changed&limit=200`)).body.items as Any[]
  ).filter((one) => one.payload.table === path);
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
  const made = await alice.post(`${ws()}/rows/customers`, {
    rows: [
      { code: 1, name: "Ada", region: "north", changed: "2026-12-01T10:00:00Z" },
      { code: 2, name: "Bo", region: "south", changed: "2026-12-01T10:00:00Z" },
      { code: 3, name: "Cy", region: "east", changed: "2026-12-01T10:00:00Z" },
    ],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
});

afterAll(async () => {
  await t?.stop();
});

const HISTORY = manifest("model", "dim/customers", {
  sql: "select code, name, region from customers",
  writeMode: "history",
  mergeKey: ["code"],
  tests: [
    { type: "not_null", column: "region" },
    { type: "unique", columns: ["code"] },
  ],
});

describe("a history model's table", () => {
  test("has the three columns of the platform's, and a key index that holds among current versions", async () => {
    await deploy([HISTORY]);
    const table = await alice.get(`${ws()}/tables/dim/customers`);
    expect(table.status, JSON.stringify(table.body)).toBe(200);
    const columns = (table.body.columns as Any[]).filter((one) => one.status === "active");
    expect(columns.map((one) => [one.name, one.type])).toEqual([
      ["code", "integer"],
      ["name", "text"],
      ["region", "text"],
      ["valid_from", "timestamp"],
      ["valid_to", "timestamp"],
      ["is_current", "boolean"],
    ]);
    expect(columns.find((one) => one.name === "is_current").required).toBe(true);
    expect(table.body.model).toMatchObject({ writeMode: "history", mergeKey: ["code"] });
    const indexes = await sql<{ indexdef: string }>`
      select indexdef from pg_indexes
      where schemaname = ${workspaceSchema(dev)} and tablename = ${await physicalOf("dim/customers")}
        and indexname like 'ux\\_%'`.execute(await data());
    expect(indexes.rows).toHaveLength(1);
    expect(indexes.rows[0]?.indexdef).toMatch(
      /UNIQUE INDEX .* NULLS NOT DISTINCT WHERE is_current$/,
    );
  });

  test("is refused a SELECT that gives a column of the platform's, or no key", async () => {
    const named = await deployed([
      manifest("model", "dim/named", {
        sql: "select code, region as valid_from from customers",
        writeMode: "history",
        mergeKey: ["code"],
      }),
    ]);
    models.delete("dim/named");
    expect(named.status).toBe(400);
    expect(JSON.stringify(named.body)).toContain(
      "`valid_from` is a column Volvel writes for each version of a history model's rows",
    );
    const keyless = await deployed([
      manifest("model", "dim/keyless", {
        sql: "select code, region from customers",
        writeMode: "history",
      }),
    ]);
    models.delete("dim/keyless");
    expect(keyless.status).toBe(400);
    expect(JSON.stringify(keyless.body)).toContain("A history needs a key");
  });
});

describe("a history model's run", () => {
  test("opens a version of each key, then writes nothing while nothing changes", async () => {
    const first = await run("dim/customers");
    expect(first.status, JSON.stringify(first.error)).toBe("succeeded");
    expect(first).toMatchObject({
      write_mode: "history",
      rows_given: "3",
      rows_inserted: "3",
      rows_updated: "0",
      rows_deleted: "0",
      rows_closed: "0",
      rows_gone: "0",
    });
    expect(first.statement).toMatch(/^with vx_m as materialized/);
    const versions = await versionsOf("dim/customers");
    expect(versions.map((one) => [one.code, one.region, one.is_current, one.valid_to])).toEqual([
      [1, "north", true, null],
      [2, "south", true, null],
      [3, "east", true, null],
    ]);
    // Valid from the run's time: the time its rows were written.
    for (const one of versions) expect(one.valid_from).toBe(one.created_at);

    const heard = (await events("dim/customers")).length;
    const same = await run("dim/customers");
    expect(same).toMatchObject({
      status: "succeeded",
      rows_given: "3",
      rows_inserted: "0",
      rows_closed: "0",
      rows_gone: "0",
    });
    expect(await events("dim/customers")).toHaveLength(heard);
  });

  test("closes a key's version when it changes and opens the next, with no gap, and closes a key no longer given", async () => {
    await change("region = 'west'", "code = 2");
    await remove("code = 3");
    const ran = await run("dim/customers");
    expect(ran.status, JSON.stringify(ran.error)).toBe("succeeded");
    expect(ran).toMatchObject({
      rows_given: "2",
      rows_inserted: "1",
      rows_closed: "1",
      rows_gone: "1",
      rows_updated: "0",
      rows_deleted: "0",
    });
    const versions = await versionsOf("dim/customers");
    expect(versions.map((one) => [one.code, one.region, one.is_current])).toEqual([
      [1, "north", true],
      [2, "south", false],
      [2, "west", true],
      [3, "east", false],
    ]);
    const [, closed, opened, gone] = versions;
    // The version closed and the one opened for it meet exactly.
    expect(closed.valid_to).toBe(opened.valid_from);
    expect(opened.valid_to).toBeNull();
    expect(gone.valid_to).toBe(opened.valid_from);

    const heard = await events("dim/customers");
    expect(heard.find((one) => one.payload.run === ran.id)?.payload).toEqual({
      table: "dim/customers",
      model: "dim/customers",
      run: ran.id,
      mode: "history",
      inserted: 1,
      updated: 0,
      deleted: 0,
      closed: 1,
      gone: 1,
    });

    // The table's page says what the run did.
    const page = await alice.get(`${ws()}/tables/dim/customers`);
    expect(page.body.model.runs[0]).toMatchObject({
      id: ran.id,
      writeMode: "history",
      rows: { inserted: 1, updated: 0, deleted: 0, closed: 1, gone: 1 },
    });
    // Its versions, current and closed, and the status's last run with its closes (#528).
    expect(page.body.model.versions).toEqual({ current: 2, closed: 2 });
    const status = (await alice.get(`${ws()}/models/status?model=dim/customers`)).body;
    expect(status.models[0].last.rows).toMatchObject({ inserted: 1, closed: 1, gone: 1 });
  });

  test("is referred to by its current versions: a key only closed is a broken reference", async () => {
    await deploy([
      manifest("model", "facts/refs", {
        sql: "select 3 as code",
        tests: [{ type: "references", column: "code", table: "dim/customers", to: "code" }],
      }),
    ]);
    const failed = await run("facts/refs");
    expect(failed.status).toBe("tests_failed");
    expect((failed.tests as Any[])[0]).toMatchObject({ passed: false, failing: 1 });
    models.delete("facts/refs");
  });

  test("opens a new version for a key that comes back", async () => {
    await alice.post(`${ws()}/rows/customers`, {
      rows: [{ code: 3, name: "Cy", region: "east", changed: "2026-12-02T10:00:00Z" }],
    });
    const ran = await run("dim/customers");
    expect(ran).toMatchObject({ status: "succeeded", rows_inserted: "1", rows_closed: "0" });
    const three = (await versionsOf("dim/customers")).filter((one) => one.code === 3);
    expect(three.map((one) => one.is_current)).toEqual([false, true]);
  });

  test("tests the current versions it wrote, and `unique` among current versions", async () => {
    // The key repeats among all versions, never among current ones: the unique test holds.
    const ran = await run("dim/customers");
    expect(ran.status).toBe("succeeded");
    expect((ran.tests as Any[]).map((one) => [one.test.type, one.passed])).toEqual([
      ["not_null", true],
      ["unique", true],
    ]);
    // A change that breaks a test is not kept: the closed version stays current.
    await change("region = null", "code = 1");
    const failed = await run("dim/customers");
    expect(failed.status).toBe("tests_failed");
    expect((failed.tests as Any[])[0]).toMatchObject({ passed: false, failing: 1 });
    const one = (await versionsOf("dim/customers")).filter((row) => row.code === 1);
    expect(one.map((row) => [row.region, row.is_current])).toEqual([["north", true]]);
    await change("region = 'north'", "code = 1");
  });

  test("refuses an empty key and a repeated one, writing nothing", async () => {
    await alice.post(`${ws()}/rows/customers`, {
      rows: [{ code: null, name: "Nobody", region: "north" }],
    });
    const empty = await run("dim/customers");
    expect(empty.status).toBe("failed");
    expect(empty.error?.code).toBe("empty_key");
    expect(empty.error?.message).toMatch(/^The key \(code\) is empty in 1 row the SELECT gives\./);
    await remove("code is null");

    await alice.post(`${ws()}/rows/customers`, {
      rows: [
        { code: 9, name: "Nine", region: "north" },
        { code: 9, name: "Nine again", region: "south" },
      ],
    });
    const twice = await run("dim/customers");
    expect(twice.status).toBe("failed");
    expect(twice.error?.code).toBe("repeated_key");
    expect(twice.error?.message).toMatch(
      /^The key \(code\) is given more than once by the SELECT: one key, in 2 rows, such as \(9\)\./,
    );
    expect((await versionsOf("dim/customers")).some((one) => one.code === 9)).toBe(false);
    await remove("code = 9");
  });
});

describe("a history with settings", () => {
  test("tracks only the listed columns, and changes the others in place", async () => {
    await deploy([
      manifest("model", "dim/tracked", {
        sql: "select code, name, region from customers",
        writeMode: "history",
        mergeKey: ["code"],
        history: { track: ["region"] },
      }),
    ]);
    expect((await run("dim/tracked")).status).toBe("succeeded");
    const before = await versionsOf("dim/tracked");
    await change("name = 'Ada L.'", "code = 1");
    const ran = await run("dim/tracked");
    expect(ran).toMatchObject({
      status: "succeeded",
      rows_inserted: "0",
      rows_updated: "1",
      rows_closed: "0",
    });
    const after = await versionsOf("dim/tracked");
    expect(after).toHaveLength(before.length);
    const ada = after.find((one) => one.code === 1);
    expect(ada).toMatchObject({ name: "Ada L.", is_current: true });
    expect(ada.id).toBe(before.find((one) => one.code === 1).id);
  });

  test("keeps a key no longer given current with `gone: keep`", async () => {
    await deploy([
      manifest("model", "dim/kept", {
        sql: "select code, region from customers",
        writeMode: "history",
        mergeKey: ["code"],
        history: { gone: "keep" },
      }),
    ]);
    expect((await run("dim/kept")).status).toBe("succeeded");
    await remove("code = 3");
    const ran = await run("dim/kept");
    expect(ran).toMatchObject({ status: "succeeded", rows_gone: "0", rows_closed: "0" });
    expect((await versionsOf("dim/kept")).find((one) => one.code === 3)?.is_current).toBe(true);
    expect(ran.statement).not.toContain("vx_gone");
  });

  test("dates versions by `at`, and refuses a change dated before its current version", async () => {
    await deploy([
      manifest("model", "dim/dated", {
        sql: "select code, region, changed from customers",
        writeMode: "history",
        mergeKey: ["code"],
        history: { at: "changed" },
      }),
    ]);
    expect((await run("dim/dated")).status).toBe("succeeded");
    const first = await versionsOf("dim/dated");
    expect(first.find((one) => one.code === 1).valid_from).toBe("2026-12-01T10:00:00.000Z");

    // A move dated after its version began: closed and opened at that time.
    await change("region = 'south', changed = '2026-12-03T08:00:00Z'", "code = 1");
    const moved = await run("dim/dated");
    expect(moved).toMatchObject({ status: "succeeded", rows_closed: "1", rows_inserted: "1" });
    const ada = (await versionsOf("dim/dated")).filter((one) => one.code === 1);
    expect(ada.map((one) => [one.region, one.valid_from, one.valid_to])).toEqual([
      ["north", "2026-12-01T10:00:00.000Z", "2026-12-03T08:00:00.000Z"],
      ["south", "2026-12-03T08:00:00.000Z", null],
    ]);

    // A change dated before the version it would close cannot be placed.
    await change("region = 'east', changed = '2026-12-02T08:00:00Z'", "code = 1");
    const early = await run("dim/dated");
    expect(early.status).toBe("failed");
    expect(early.error?.code).toBe("dated_early");
    expect(early.error?.message).toBe(
      "The change of (code 1) is dated 2 Dec 2026, 08:00 UTC, which is not after the date of its current version (3 Dec 2026, 08:00 UTC). Versions are written in time order, so it cannot be placed. Nothing was written.",
    );
    expect((await versionsOf("dim/dated")).filter((one) => one.code === 1)).toHaveLength(2);
    await change("region = 'south', changed = '2026-12-03T08:00:00Z'", "code = 1");
  });
});

describe("changing the mode", () => {
  test("a merge becomes a history: its rows are current versions, valid from the deploy", async () => {
    const merge = manifest("model", "dim/switch", {
      sql: "select code, region from customers",
      writeMode: "merge",
      mergeKey: ["code"],
    });
    await deploy([merge]);
    expect((await run("dim/switch")).status).toBe("succeeded");
    const rows = await versionsOf("dim/switch");
    const before = Date.now();
    await deploy([manifest("model", "dim/switch", { ...merge.body, writeMode: "history" } as Any)]);
    const versions = await versionsOf("dim/switch");
    expect(versions.map((one) => one.id)).toEqual(rows.map((one) => one.id));
    for (const one of versions) {
      expect(one.is_current).toBe(true);
      expect(one.valid_to).toBeNull();
      expect(new Date(one.valid_from).getTime()).toBeGreaterThanOrEqual(before - 1000);
    }
    // And a run carries on from them: nothing changed, nothing written.
    expect(await run("dim/switch")).toMatchObject({ status: "succeeded", rows_inserted: "0" });
  });

  test("a history with closed versions cannot become a merge", async () => {
    await change("region = 'north'", "code = 2");
    expect((await run("dim/switch")).rows_closed).toBe("1");
    const refused = await deployed([
      manifest("model", "dim/switch", {
        sql: "select code, region from customers",
        writeMode: "merge",
        mergeKey: ["code"],
      }),
    ]);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.detail ?? refused.body.message).toMatch(
      /keeps 1 closed version of its rows, and a merge holds one row for each key/,
    );
    models.set(
      "dim/switch",
      manifest("model", "dim/switch", {
        sql: "select code, region from customers",
        writeMode: "history",
        mergeKey: ["code"],
      }),
    );
  });

  test("a history that became a replace for a while is a history again, its rows current", async () => {
    await deploy([manifest("model", "dim/switch", { sql: "select code, region from customers" })]);
    expect((await run("dim/switch")).status).toBe("succeeded");
    await deploy([
      manifest("model", "dim/switch", {
        sql: "select code, region from customers",
        writeMode: "history",
        mergeKey: ["code"],
      }),
    ]);
    const versions = await versionsOf("dim/switch");
    expect(versions.length).toBeGreaterThan(0);
    for (const one of versions) expect(one.is_current).toBe(true);
    expect(await run("dim/switch")).toMatchObject({ status: "succeeded", rows_inserted: "0" });
  });
});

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

describe("an incremental history", () => {
  const RECENT = manifest("model", "dim/recent", {
    sql: "select code, region, changed from customers where code >= 10",
    writeMode: "history",
    mergeKey: ["code"],
    incremental: { by: "changed", lookback: "1 hour" },
  });

  test("reads a window, closes no key it did not read, and changes `by` in place", async () => {
    const made = await alice.post(`${ws()}/rows/customers`, {
      rows: [
        { code: 10, name: "Di", region: "north", changed: "2026-12-02T10:00:00Z" },
        { code: 11, name: "Ed", region: "south", changed: "2026-12-02T10:00:00Z" },
        { code: 12, name: "Fa", region: "east", changed: "2026-11-20T10:00:00Z" },
      ],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    await deploy([RECENT]);
    // The first run reads every row: the table holds no `changed` yet.
    const first = await run("dim/recent");
    expect(first).toMatchObject({ status: "succeeded", rows_inserted: "3", window_from: null });

    // Ed moves; Fa is gone, but before the window, so it is not read and stays current.
    await change("region = 'west', changed = '2026-12-02T10:30:00Z'", "code = 11");
    await remove("code = 12");
    const moved = await run("dim/recent");
    expect(moved).toMatchObject({
      status: "succeeded",
      rows_closed: "1",
      rows_inserted: "1",
      rows_gone: "0",
    });
    expect(moved.window_from).not.toBeNull();
    expect(moved.statement).toContain("$1");
    expect(moved.statement).not.toContain("vx_gone");
    let versions = await versionsOf("dim/recent");
    expect(versions.find((one) => one.code === 12)?.is_current).toBe(true);
    expect(versions.filter((one) => one.code === 11).map((one) => one.region)).toEqual([
      "south",
      "west",
    ]);

    // Only `changed` moves for Di: in place, never a new version.
    await change("changed = '2026-12-02T10:45:00Z'", "code = 10");
    const touched = await run("dim/recent");
    expect(touched).toMatchObject({ status: "succeeded", rows_updated: "1", rows_inserted: "0" });
    versions = await versionsOf("dim/recent");
    const di = versions.filter((one) => one.code === 10);
    expect(di).toHaveLength(1);
    expect(di[0].changed).toBe("2026-12-02T10:45:00.000Z");
  });

  test("a full refresh is a full read written as history: it closes gone keys and keeps every version", async () => {
    const started = await alice.post(`${ws()}/models/run`, { model: "dim/recent", full: true });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    await drain();
    const detail = (await alice.get(`${ws()}/pipeline-runs/${started.body.pipelineRun.id}`)).body;
    const [one] = detail.modelRuns;
    expect(one).toMatchObject({ status: "succeeded", writeMode: "history" });
    expect(one.rows).toMatchObject({ inserted: 0, deleted: 0, closed: 0, gone: 1 });
    expect(one.statement).not.toContain("$2");
    const versions = await versionsOf("dim/recent");
    expect(versions.filter((v) => v.code === 11)).toHaveLength(2);
    expect(versions.find((v) => v.code === 12)?.is_current).toBe(false);
  });

  test("refuses `by` in `track`", async () => {
    const refused = await deployed([
      manifest("model", "dim/recent", {
        ...(RECENT.body as Record<string, unknown>),
        history: { track: ["region", "changed"] },
      }),
    ]);
    expect(refused.status).not.toBe(201);
    expect(JSON.stringify(refused.body)).toContain(
      "is what an incremental model reads new rows by",
    );
    models.set("dim/recent", RECENT);
  });
});

describe("two changes of a key on one day (decision 0036)", () => {
  const add = async (code: number, changed: string) => {
    const made = await alice.post(`${ws()}/rows/customers`, {
      rows: [{ code, name: "first", region: "north", changed }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
  };
  const history = (path: string, code: number, at: string, more: Record<string, unknown> = {}) =>
    manifest("model", path, {
      sql: `select code, name, region, ${at} as changed from customers where code = ${code}`,
      writeMode: "history",
      mergeKey: ["code"],
      history: { at: "changed" },
      ...more,
    });
  const set = (code: number, name: string, changed: string) =>
    change(`name = '${name}', changed = '${changed}'`, `code = ${code}`);
  const spans = async (path: string) =>
    (await versionsOf(path)).map((one) => [one.name, one.valid_from, one.valid_to, one.is_current]);
  const midnight = (day: string) => `${day}T00:00:00.000Z`;

  test("the version of a day holds the day's last state, and is not added to", async () => {
    await add(80, "2026-12-01T08:00:00Z");
    await deploy([history("dim/one-day", 80, "changed::date")]);
    await run("dim/one-day");
    // The first version's day too, and then twice more on the day of the second.
    await set(80, "opened", "2026-12-01T09:00:00Z");
    expect(await run("dim/one-day")).toMatchObject({ status: "succeeded", rows_updated: "1" });
    await set(80, "morning", "2026-12-05T08:00:00Z");
    expect(await run("dim/one-day")).toMatchObject({ rows_closed: "1", rows_inserted: "1" });
    for (const name of ["noon", "evening"]) {
      await set(80, name, "2026-12-05T18:00:00Z");
      const next = await run("dim/one-day");
      expect(next, JSON.stringify(next.error)).toMatchObject({
        status: "succeeded",
        rows_updated: "1",
        rows_closed: "0",
        rows_inserted: "0",
      });
    }
    const versions = [
      ["opened", midnight("2026-12-01"), midnight("2026-12-05"), false],
      ["evening", midnight("2026-12-05"), null, true],
    ];
    expect(await spans("dim/one-day")).toEqual(versions);

    // A run of the same rows, and a full refresh, change nothing.
    expect(await run("dim/one-day")).toMatchObject({ rows_updated: "0", rows_inserted: "0" });
    const started = await alice.post(`${ws()}/models/run`, { model: "dim/one-day", full: true });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    for (let i = 0; i < 20; i += 1) {
      await runModelJobs(t.kernel);
      await settleModelJobs(t.kernel);
    }
    const refreshed = (await alice.get(`${ws()}/pipeline-runs/${started.body.pipelineRun.id}`))
      .body;
    expect(refreshed.pipelineRun.status).toBe("succeeded");
    expect(await spans("dim/one-day")).toEqual(versions);

    // A change of the next day opens a version, as before.
    await set(80, "next", "2026-12-06T00:00:00Z");
    expect(await run("dim/one-day")).toMatchObject({ rows_closed: "1", rows_inserted: "1" });
  });

  test("a change of an earlier day that comes late is refused, by its day", async () => {
    await add(81, "2026-12-05T08:00:00Z");
    await deploy([history("dim/late-day", 81, "changed::date")]);
    await run("dim/late-day");
    const before = await versionsOf("dim/late-day");
    await set(81, "late", "2026-12-04T23:59:59Z");
    const late = await run("dim/late-day");
    expect(late).toMatchObject({ status: "failed", error: { code: "dated_early" } });
    expect((late.error as Any).message).toBe(
      "The change of (code 81) is dated 4 Dec 2026, which is before the day of its current version (5 Dec 2026). Versions are written in time order, so it cannot be placed. Nothing was written.",
    );
    expect(await versionsOf("dim/late-day")).toEqual(before);
  });

  test("two changes at the same time are refused, and two times of one day are two versions", async () => {
    await add(82, "2026-12-05T08:00:00Z");
    await deploy([history("dim/one-time", 82, "changed")]);
    await run("dim/one-time");
    await set(82, "same time", "2026-12-05T08:00:00Z");
    const same = await run("dim/one-time");
    expect(same).toMatchObject({ status: "failed", error: { code: "dated_early" } });
    expect((same.error as Any).message).toContain(
      "is dated 5 Dec 2026, 08:00 UTC, which is not after the date of its current version (5 Dec 2026, 08:00 UTC)",
    );
    await set(82, "a minute later", "2026-12-05T08:01:00Z");
    expect(await run("dim/one-time")).toMatchObject({ rows_closed: "1", rows_inserted: "1" });
    expect(await versionsOf("dim/one-time")).toHaveLength(2);
  });

  test("a run that gives two changes of one day cannot tell which is later: it is refused", async () => {
    await add(83, "2026-12-05T08:00:00Z");
    await add(83, "2026-12-05T09:00:00Z");
    await deploy([history("dim/two-rows", 83, "changed::date")]);
    expect(await run("dim/two-rows")).toMatchObject({
      status: "failed",
      error: { code: "repeated_key" },
    });
  });

  test("an incremental history does the same in its window", async () => {
    await add(84, "2026-12-05T08:00:00Z");
    await deploy([
      history("dim/day-window", 84, "changed::date", {
        incremental: { by: "changed", lookback: "1 day" },
      }),
    ]);
    await run("dim/day-window");
    await set(84, "evening", "2026-12-05T18:00:00Z");
    expect(await run("dim/day-window")).toMatchObject({ status: "succeeded", rows_updated: "1" });
    expect(await spans("dim/day-window")).toEqual([
      ["evening", midnight("2026-12-05"), null, true],
    ]);
  });

  test("a day is the one the SELECT gives: a reader's day is taken there, and begins at 00:00 UTC", async () => {
    // 03:00 UTC on the 6th is the evening of the 5th in Chicago.
    await add(85, "2026-12-05T18:00:00Z");
    const chicago = "(changed at time zone 'America/Chicago')::date";
    await deploy([
      history("dim/in-chicago", 85, chicago),
      history("dim/in-utc", 85, "changed::date"),
    ]);
    for (const path of ["dim/in-chicago", "dim/in-utc"]) await run(path);
    await set(85, "evening", "2026-12-06T03:00:00Z");
    for (const path of ["dim/in-chicago", "dim/in-utc"]) {
      expect((await run(path)).status).toBe("succeeded");
    }
    expect(await spans("dim/in-chicago")).toEqual([
      ["evening", midnight("2026-12-05"), null, true],
    ]);
    expect(await spans("dim/in-utc")).toEqual([
      ["first", midnight("2026-12-05"), midnight("2026-12-06"), false],
      ["evening", midnight("2026-12-06"), null, true],
    ]);
  });

  test("a version that has no day of its own is dated by the day it began", async () => {
    const today = new Date().toISOString().slice(0, 10);
    await add(86, `${today}T00:00:00Z`);
    const model = (how: Record<string, unknown>) =>
      manifest("model", "dim/was-merge-day", {
        sql: "select code, name, changed::date as changed_on from customers where code = 86",
        mergeKey: ["code"],
        ...how,
      });
    // Valid from the deploy, some time today: with no date, the column being new to the table.
    await deploy([
      manifest("model", "dim/was-merge-day", {
        sql: "select code, name from customers where code = 86",
        mergeKey: ["code"],
        writeMode: "merge",
      }),
    ]);
    await run("dim/was-merge-day");
    await deploy([model({ writeMode: "history", history: { at: "changed_on" } })]);
    await set(86, "today", `${today}T00:00:00Z`);
    const next = await run("dim/was-merge-day");
    expect(next, JSON.stringify(next.error)).toMatchObject({
      status: "succeeded",
      rows_updated: "1",
    });
  });
});

describe("one version of a key is true at a time (decision 0035)", () => {
  const model = (path: string, codes: string, history: Record<string, unknown>) =>
    manifest("model", path, {
      sql: `select code, name, region, changed from customers where code in (${codes})`,
      writeMode: "history",
      mergeKey: ["code"],
      history,
    });
  const add = async (rows: Record<string, unknown>[]) => {
    const made = await alice.post(`${ws()}/rows/customers`, { rows });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
  };

  test("a key that comes back with its old `at` starts where its last version ended", async () => {
    const old = { code: 70, name: "Gu", region: "north", changed: "2020-01-01T00:00:00Z" };
    await add([old, { ...old, code: 71 }]);
    await deploy([model("dim/back", "70, 71", { at: "changed" })]);
    await run("dim/back");
    // It goes and comes back twice, each time dated years before it was closed.
    for (const _ of [1, 2]) {
      await remove("code = 70");
      expect(await run("dim/back")).toMatchObject({ status: "succeeded", rows_gone: "1" });
      await add([old]);
      expect(await run("dim/back")).toMatchObject({ status: "succeeded", rows_inserted: "1" });
    }
    const versions = (await versionsOf("dim/back")).filter((one) => one.code === 70);
    expect(versions).toHaveLength(3);
    expect(versions[0].valid_from).toBe("2020-01-01T00:00:00.000Z");
    expect(versions[1].valid_from).toBe(versions[0].valid_to);
    expect(versions[2].valid_from).toBe(versions[1].valid_to);
    expect(versions.map((one) => one.is_current)).toEqual([false, false, true]);

    // An `at` after its last version ended is its start: the key was gone in between.
    await remove("code = 70");
    await run("dim/back");
    const now = new Date().toISOString();
    await add([{ ...old, changed: now }]);
    await run("dim/back");
    const last = (await versionsOf("dim/back")).filter((one) => one.code === 70).at(-1);
    expect(last).toMatchObject({ valid_from: now, is_current: true });
  });

  /** A key that went and came back with its old date, so its version begins when it had gone. */
  const cameBack = async (path: string, code: number, at: string) => {
    const old = { code, name: "Ida", region: "north", changed: "2020-01-01T00:00:00Z" };
    await add([old]);
    await deploy([
      manifest("model", path, {
        sql: `select code, name, region, ${at} as changed from customers where code = ${code}`,
        writeMode: "history",
        mergeKey: ["code"],
        history: { at: "changed" },
      }),
    ]);
    await run(path);
    await remove(`code = ${code}`);
    await run(path);
    await add([old]);
    expect(await run(path)).toMatchObject({ status: "succeeded", rows_inserted: "1" });
    const [closed, back] = await versionsOf(path);
    expect(back.valid_from).toBe(closed.valid_to);
    return { closed, back };
  };

  test("a change of today, after a key came back today, is made in place when `at` is a day", async () => {
    const { closed, back } = await cameBack("dim/back-day", 73, "changed::date");
    const today = new Date().toISOString().slice(0, 10);
    await change(`name = 'Ivy', changed = '${today}T00:00:00Z'`, "code = 73");
    const next = await run("dim/back-day");
    expect(next, JSON.stringify(next.error)).toMatchObject({
      status: "succeeded",
      rows_inserted: "0",
      rows_closed: "0",
      rows_updated: "1",
    });
    expect(await versionsOf("dim/back-day")).toEqual([
      closed,
      { ...back, name: "Ivy", changed: today, updated_at: expect.anything() },
    ]);
    // A second change of the day too: the version holds the day's last state (decision 0036).
    await change("name = 'Iris'", "code = 73");
    expect(await run("dim/back-day")).toMatchObject({ status: "succeeded", rows_updated: "1" });
    const [, still, ...none] = await versionsOf("dim/back-day");
    expect([still.name, still.valid_from, none]).toEqual(["Iris", back.valid_from, []]);
    // The next day's opens a version, once this one has begun.
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    await change(`name = 'Io', changed = '${tomorrow}T00:00:00Z'`, "code = 73");
    expect(await run("dim/back-day")).toMatchObject({ status: "succeeded", rows_closed: "1" });
    const last = (await versionsOf("dim/back-day")).slice(-2);
    expect(last.map((one) => [one.name, one.valid_from, one.valid_to])).toEqual([
      ["Iris", back.valid_from, `${tomorrow}T00:00:00.000Z`],
      ["Io", `${tomorrow}T00:00:00.000Z`, null],
    ]);
  });

  test("a change dated between the old `at` and the closing is made in place, and an early one refused", async () => {
    const { closed, back } = await cameBack("dim/back-time", 74, "changed");
    for (const [name, changed] of [
      ["Jo", "2023-05-01T00:00:00.000Z"],
      ["Jay", "2024-05-01T00:00:00.000Z"],
    ]) {
      await change(`name = '${name}', changed = '${changed}'`, "code = 74");
      const next = await run("dim/back-time");
      expect(next, JSON.stringify(next.error)).toMatchObject({
        status: "succeeded",
        rows_updated: "1",
      });
      expect(await versionsOf("dim/back-time")).toEqual([
        closed,
        { ...back, name, changed, updated_at: expect.anything() },
      ]);
    }
    await change("name = 'Jim', changed = '2024-01-01T00:00:00Z'", "code = 74");
    const early = await run("dim/back-time");
    expect(early).toMatchObject({ status: "failed", error: { code: "dated_early" } });
    expect((early.error as Any).message).toContain(
      "The change of (code 74) is dated 1 Jan 2024, 00:00 UTC, which is not after the date of its current version (1 May 2024, 00:00 UTC).",
    );
    // One dated after the key came back opens a version, and closes that one, at its own time.
    const now = new Date().toISOString();
    await change(`changed = '${now}'`, "code = 74");
    expect(await run("dim/back-time")).toMatchObject({ rows_closed: "1", rows_inserted: "1" });
    const [, before, after] = await versionsOf("dim/back-time");
    expect([before.valid_to, after.valid_from, after.name]).toEqual([now, now, "Jim"]);
  });

  test("a merge that became a history takes a change dated before the deploy in place", async () => {
    await add([{ code: 77, name: "Mia", region: "north", changed: "2020-01-01T00:00:00Z" }]);
    const model = (how: Record<string, unknown>) =>
      manifest("model", "dim/was-merge", {
        sql: "select code, name, changed from customers where code = 77",
        mergeKey: ["code"],
        ...how,
      });
    await deploy([model({ writeMode: "merge" })]);
    await run("dim/was-merge");
    await deploy([model({ writeMode: "history", history: { at: "changed" } })]);
    const [was] = await versionsOf("dim/was-merge");
    // It is valid from the deploy, and its row is dated 2020.
    expect(was.valid_from > "2026").toBe(true);
    await change("name = 'Max', changed = '2023-01-01T00:00:00Z'", "code = 77");
    const next = await run("dim/was-merge");
    expect(next, JSON.stringify(next.error)).toMatchObject({
      status: "succeeded",
      rows_updated: "1",
      rows_inserted: "0",
    });
    expect(await versionsOf("dim/was-merge")).toEqual([
      { ...was, name: "Max", changed: "2023-01-01T00:00:00.000Z", updated_at: expect.anything() },
    ]);
  });

  test("a version with no `at` of its own is dated by its start, as before", async () => {
    await add([{ code: 76, name: "Lea", region: "north", changed: "2020-01-01T00:00:00Z" }]);
    const dated = (name: string) =>
      manifest("model", "dim/renamed", {
        sql: `select code, name, changed as ${name} from customers where code = 76`,
        writeMode: "history",
        mergeKey: ["code"],
        history: { at: name },
      });
    await deploy([dated("changed_on")]);
    await run("dim/renamed");
    // Another name is another column, empty in the versions there are.
    await deploy([dated("moved_on")]);
    await change("name = 'Lou', changed = '2019-01-01T00:00:00Z'", "code = 76");
    expect(await run("dim/renamed")).toMatchObject({ status: "failed" });
    await change("changed = '2021-01-01T00:00:00Z'", "code = 76");
    expect(await run("dim/renamed")).toMatchObject({ status: "succeeded", rows_closed: "1" });
  });

  test("a key given twice is refused, also when both rows match the current version", async () => {
    await add([{ code: 72, name: "Hal", region: "north" }]);
    await deploy([model("dim/twice", "72", { track: ["region"] })]);
    await run("dim/twice");
    await add([{ code: 72, name: "Hel", region: "north" }]);
    const refused = await run("dim/twice");
    expect(refused).toMatchObject({ status: "failed", error: { code: "repeated_key" } });
    expect((refused.error as Any).message).toContain(
      "The key (code) is given more than once by the SELECT: one key, in 2 rows, such as (72).",
    );
    expect((await versionsOf("dim/twice")).map((one) => one.name)).toEqual(["Hal"]);
  });
});
