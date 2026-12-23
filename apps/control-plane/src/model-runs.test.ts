import { randomUUID } from "node:crypto";
import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { createModelRun, runModel, stopped } from "./kernel/data/model-run.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A model's run (#400, decision 0012): the platform writes the SELECT's rows into the derived
 * table in each write mode, in one transaction; tests run inside it and roll it back when they
 * fail; a merge's repeated key, the row cap and the timeout stop it with words; and the database
 * lets only the run write the table.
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
const ORDERS = manifest("table", "orders", {
  columns: {
    amount: { type: "integer" },
    region: { type: "text" },
    status: { type: "text" },
    customer: { type: "uuid" },
  },
});
const CUSTOMERS = manifest("table", "customers", { columns: { name: { type: "text" } } });
// Orders as a supplier's API gives them, each document in one json column (#518).
const RAW = manifest("table", "raw/orders", { columns: { payload: { type: "json" } } });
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

/** The models deployed so far: each deploy keeps them, and changes or adds the ones it is given. */
const models = new Map<string, BundleManifest>();

async function deploy(given: BundleManifest[]) {
  for (const one of given) models.set(one.path, one);
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [ORDERS, CUSTOMERS, RAW, ...LISTENER, ...models.values()],
    code: "export const sink = { execute: async () => ({}) };\n",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect(stored.status, JSON.stringify(stored.body)).toBe(201);
  const deployed = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
}

async function run(path: string) {
  return runModel(t.kernel, await createModelRun(t.kernel, { workspaceId: dev, path }));
}

/** The derived table's catalog row. */
async function tableOf(path: string) {
  return t.db
    .selectFrom("data_table")
    .selectAll()
    .where("workspace_id", "=", dev)
    .where("name", "=", path)
    .where("status", "=", "active")
    .executeTakeFirstOrThrow();
}

/** Rows of a table as a person reads them, ordered by a column, an empty value last. */
async function rowsOf(path: string, order = "id"): Promise<Any[]> {
  const page = await alice.get(`${ws()}/rows/${path}?limit=1000`);
  expect(page.status, JSON.stringify(page.body)).toBe(200);
  const key = (row: Any) => (row[order] === null ? "\uffff" : String(row[order]));
  return (page.body.items as Any[]).sort((a, b) => key(a).localeCompare(key(b)));
}

async function events(): Promise<Any[]> {
  return (await alice.get(`${ws()}/events?name=platform/table-changed&limit=200`)).body.items;
}

let customerA: string;
let customerB: string;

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
      // The table's event is kept only where something may hear it.
      triggersPaused: false,
    })
  ).body.id;
  await deploy([]);
  const customers = await alice.post(`${ws()}/rows/customers`, {
    rows: [{ name: "A" }, { name: "B" }],
  });
  [customerA, customerB] = customers.body.items.map((one: Any) => one.id);
  const orders = await alice.post(`${ws()}/rows/orders`, {
    rows: [
      { amount: 10, region: "north", status: "paid", customer: customerA },
      { amount: 5, region: "north", status: "paid", customer: customerA },
      { amount: 7, region: "south", status: "open", customer: customerB },
      { amount: 1, region: null, status: "paid", customer: customerB },
    ],
  });
  expect(orders.status, JSON.stringify(orders.body)).toBe(201);
});

afterAll(async () => {
  await t?.stop();
});

const BY_REGION = "select region, sum(amount) as total, count(*) as n from orders group by region";

describe("a replace", () => {
  test("puts the SELECT's rows in place of the ones there were, in one run, with one event", async () => {
    await deploy([manifest("model", "sales/by-region", { sql: BY_REGION })]);
    const first = await run("sales/by-region");
    expect(first.status, JSON.stringify(first.error)).toBe("succeeded");
    expect(first).toMatchObject({
      write_mode: "replace",
      rows_given: "3",
      rows_inserted: "3",
      rows_updated: "0",
      rows_deleted: "0",
      rows_read: { orders: 4 },
      error: null,
    });
    expect(first.statement).toMatch(/^delete from "ws_[0-9a-f]+"\."[^"]+";\ninsert into/);
    expect(first.statement).toContain("vx.uuid7()");
    expect(first.input_marks).toHaveProperty("orders");
    const rows = await rowsOf("sales/by-region", "region");
    expect(rows.map((row) => [row.region, row.total, row.n])).toEqual([
      ["north", 15, 2],
      ["south", 7, 1],
      [null, 1, 1],
    ]);
    // A UUIDv7 for each row, and one time for the whole run.
    for (const row of rows) expect(row.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(new Set(rows.map((row) => row.created_at)).size).toBe(1);

    const second = await run("sales/by-region");
    expect(second).toMatchObject({ status: "succeeded", rows_inserted: "3", rows_deleted: "3" });
    const again = await rowsOf("sales/by-region", "region");
    expect(again.map((row) => row.id)).not.toEqual(rows.map((row) => row.id));

    // One event for each run, never one for each row.
    const heard = (await events()).filter((one) => one.payload.table === "sales/by-region");
    expect(heard).toHaveLength(2);
    expect(heard.map((one) => one.payload)).toContainEqual({
      table: "sales/by-region",
      model: "sales/by-region",
      run: second.id,
      mode: "replace",
      inserted: 3,
      updated: 0,
      deleted: 3,
    });
    // The write marked the table changed, as every write does (#423).
    const table = await tableOf("sales/by-region");
    const marks = await sql<{ n: string }>`
      select (select count(*) from data_change where table_id = ${table.id})
        + coalesce((select sequence from data_mark where table_id = ${table.id}), 0) as n
    `.execute(t.db);
    expect(Number(marks.rows[0]?.n)).toBeGreaterThan(0);
  });
});

describe("the rows read (#1201)", () => {
  test("are never more than the table holds, however often the SELECT goes over it", async () => {
    await deploy([
      // Goes over the customers once for each order.
      manifest("model", "read/again", {
        sql: "select o.region, (select count(*) from customers c where c.name <> coalesce(o.region, '')) as others from orders o",
      }),
      // Reads the orders twice.
      manifest("model", "read/twice", {
        sql: "select a.amount, count(*) as lower from orders a join orders b on b.amount < a.amount group by a.amount",
      }),
      manifest("table", "many", { columns: { n: { type: "integer" } } }),
      manifest("model", "read/many", {
        sql: "select a.n % 10 as digit, count(*) as pairs from many a join many b on b.n = a.n where b.n <> 7 group by 1",
      }),
      manifest("model", "read/part", { sql: "select region from orders where amount > 5" }),
    ]);
    const again = await run("read/again");
    expect(again.status, JSON.stringify(again.error)).toBe("succeeded");
    expect(again.rows_read).toEqual({ orders: 4, customers: 2 });
    expect((await run("read/twice")).rows_read).toEqual({ orders: 4 });
    // Many rows: the plan says how many the table holds, those that a filter left out as well.
    const wide = sql.table(`${workspaceSchema(dev)}.${(await tableOf("many")).physical_name}`);
    await sql`insert into ${wide} (id, n) select gen_random_uuid(), g from generate_series(1, 60000) g`.execute(
      t.db,
    );
    const many = await run("read/many");
    expect(many.status, JSON.stringify(many.error)).toBe("succeeded");
    expect(many.rows_read).toEqual({ many: 60000 });
    // A part of the table is still said as a part.
    expect((await run("read/part")).rows_read).toEqual({ orders: 2 });
  });
});

describe("an append", () => {
  test("adds the SELECT's rows to the ones there are", async () => {
    await deploy([
      manifest("model", "sales/log", {
        sql: "select region, amount from orders where amount > 5",
        writeMode: "append",
      }),
    ]);
    expect(await run("sales/log")).toMatchObject({ status: "succeeded", rows_inserted: "2" });
    expect(await run("sales/log")).toMatchObject({
      status: "succeeded",
      rows_inserted: "2",
      rows_deleted: "0",
    });
    expect(await rowsOf("sales/log")).toHaveLength(4);
  });
});

describe("a merge", () => {
  const MERGE = manifest("model", "sales/merged", {
    sql: BY_REGION,
    writeMode: "merge",
    mergeKey: ["region"],
  });

  test("adds a row whose key is new, changes only the rows whose values changed, and keeps their IDs", async () => {
    await deploy([MERGE]);
    const first = await run("sales/merged");
    expect(first).toMatchObject({ status: "succeeded", rows_inserted: "3", rows_updated: "0" });
    const before = await rowsOf("sales/merged", "region");

    // Nothing changed: nothing is written, and nothing is announced.
    const heard = (await events()).length;
    const same = await run("sales/merged");
    expect(same).toMatchObject({
      status: "succeeded",
      rows_given: "3",
      rows_inserted: "0",
      rows_updated: "0",
    });
    expect(await events()).toHaveLength(heard);

    // One region changes. The key that holds a null is one key, merged into its own row.
    await alice.post(`${ws()}/rows/orders`, { amount: 3, region: "south", status: "paid" });
    const changed = await run("sales/merged");
    expect(changed).toMatchObject({ status: "succeeded", rows_inserted: "0", rows_updated: "1" });
    const after = await rowsOf("sales/merged", "region");
    expect(after.map((row) => row.id)).toEqual(before.map((row) => row.id));
    const south = after.find((row) => row.region === "south");
    expect(south.total).toBe(10);
    expect(south.updated_at).not.toBe(before.find((row) => row.region === "south").updated_at);
    expect(after.find((row) => row.region === "north").updated_at).toBe(
      before.find((row) => row.region === "north").updated_at,
    );
  });

  test("whose key the SELECT repeats writes nothing and says how many rows repeat it", async () => {
    await deploy([
      MERGE,
      manifest("model", "sales/twice", {
        sql: "select region, status, amount from orders",
        writeMode: "merge",
        mergeKey: ["region"],
      }),
    ]);
    const failed = await run("sales/twice");
    expect(failed.status).toBe("failed");
    expect(failed.error?.code).toBe("repeated_key");
    // north twice, south twice, the null region once: two keys, in four rows.
    expect(failed.error?.message).toMatch(
      /^The key \(region\) is given more than once by the SELECT: 2 keys, in 4 rows, such as \((north|south)\), \((north|south)\)\./,
    );
    expect(failed.rows_inserted).toBeNull();
    expect(await rowsOf("sales/twice")).toHaveLength(0);
  });
});

describe("tests", () => {
  test("that hold let the rows be kept, and say so on the run", async () => {
    await deploy([
      manifest("model", "checked/orders", {
        sql: "select region, status, customer from orders where region is not null",
        tests: [
          { type: "not_null", column: "region" },
          { type: "accepted_values", column: "status", values: ["paid", "open"] },
          { type: "references", column: "customer", table: "customers" },
        ],
      }),
    ]);
    const done = await run("checked/orders");
    expect(done.status, JSON.stringify(done.error)).toBe("succeeded");
    expect((done.tests as Any[]).map((one) => [one.test.type, one.passed, one.failing])).toEqual([
      ["not_null", true, 0],
      ["accepted_values", true, 0],
      ["references", true, 0],
    ]);
  });

  test("that fail roll the write back, so the table keeps the rows it had, with a sample kept", async () => {
    await deploy([
      manifest("model", "checked/strict", {
        sql: "select region, status, amount, customer from orders",
        tests: [{ type: "not_null", column: "amount" }],
      }),
    ]);
    // A first run whose rows pass.
    expect((await run("checked/strict")).status).toBe("succeeded");
    const kept = await rowsOf("checked/strict");
    expect(kept.length).toBeGreaterThan(0);

    // Then the model is held to more, which the rows do not meet.
    await deploy([
      manifest("model", "checked/strict", {
        sql: "select region, status, amount, customer from orders",
        tests: [
          { type: "not_null", column: "customer" },
          { type: "not_null", column: "region" },
          { type: "unique", columns: ["region"] },
          { type: "accepted_values", column: "status", values: ["paid"] },
          { type: "references", column: "customer", table: "customers", to: "id" },
        ],
      }),
    ]);
    const failed = await run("checked/strict");
    expect(failed.status).toBe("tests_failed");
    expect(failed.error?.code).toBe("tests_failed");
    expect(failed.error?.message).toMatch(/^4 tests of the rows failed, so they were not kept/);
    // What the plan counted is kept for the run's page; nothing is counted as written (#494).
    expect(Number(failed.rows_given)).toBeGreaterThan(0);
    expect(failed.rows_read).toEqual({ orders: expect.any(Number) });
    expect((failed.rows_read as Record<string, number>).orders).toBeGreaterThan(0);
    expect([failed.rows_inserted, failed.rows_updated, failed.rows_deleted]).toEqual([
      null,
      null,
      null,
    ]);
    const results = failed.tests as Any[];
    expect(results.map((one) => [one.test.type, one.passed, one.failing])).toEqual([
      // The order added with no customer in the merge above, and the one with no region.
      ["not_null", false, 1],
      ["not_null", false, 1],
      ["unique", false, 2],
      ["accepted_values", false, 1],
      ["references", true, 0],
    ]);
    expect(results[1].sample).toEqual([
      expect.objectContaining({ region: null, status: "paid", amount: 1 }),
    ]);
    expect(results[2].sample).toEqual(
      expect.arrayContaining([
        { region: "north", rows: 2 },
        { region: "south", rows: 2 },
      ]),
    );
    expect(results[3].sample).toEqual([expect.objectContaining({ status: "open" })]);
    // The rows readers see are the ones there were.
    expect((await rowsOf("checked/strict")).map((row) => row.id)).toEqual(
      kept.map((row) => row.id),
    );
  });

  test("of a reference find a value the other table lacks", async () => {
    await deploy([
      manifest("model", "checked/refs", {
        sql: "select region, '00000000-0000-4000-8000-000000000000'::uuid as customer from orders where region = 'north'",
        tests: [{ type: "references", column: "customer", table: "customers" }],
      }),
    ]);
    const failed = await run("checked/refs");
    expect(failed.status).toBe("tests_failed");
    expect((failed.tests as Any[])[0]).toMatchObject({ passed: false, failing: 2 });
  });
});

describe("a rule in SQL (#629)", () => {
  const SELECT = "select region, status, amount from orders";

  test("that gives no row lets the rows be kept; one that gives rows fails the run and keeps the rows there were", async () => {
    await deploy([
      manifest("model", "ruled/orders", {
        sql: SELECT,
        tests: [
          {
            type: "sql",
            name: "no_big_orders",
            description: "No order is over 100.",
            sql: "select amount from this where amount > 100",
          },
        ],
      }),
    ]);
    const passed = await run("ruled/orders");
    expect(passed.status, JSON.stringify(passed.error)).toBe("succeeded");
    expect((passed.tests as Any[])[0]).toMatchObject({ passed: true, failing: 0, sample: [] });
    const kept = await rowsOf("ruled/orders");
    expect(kept.length).toBeGreaterThan(0);

    // Every row breaks it ten times over: counted whole, and the first 20 kept, in its columns' order.
    await deploy([
      manifest("model", "ruled/orders", {
        sql: SELECT,
        tests: [
          {
            type: "sql",
            name: "no_small_orders",
            description: "No order is under 100.",
            sql: "select status, amount, g as copy from this, generate_series(1, 10) as g where amount < 100",
          },
        ],
      }),
    ]);
    const failed = await run("ruled/orders");
    expect(failed.status).toBe("tests_failed");
    expect(failed.error?.message).toContain(
      `The test "no_small_orders" found ${kept.length * 10} rows that break its rule: No order is under 100.`,
    );
    const [result] = failed.tests as Any[];
    expect(result).toMatchObject({ passed: false, failing: kept.length * 10 });
    expect(result.sample).toHaveLength(20);
    expect(result.columns).toEqual(["status", "amount", "copy"]);
    expect([failed.rows_inserted, failed.rows_updated, failed.rows_deleted]).toEqual([
      null,
      null,
      null,
    ]);
    // Readers keep the rows of the last good run.
    expect((await rowsOf("ruled/orders")).map((row) => row.id)).toEqual(kept.map((row) => row.id));
  });

  test("sees only the rows the run wrote: a merge that changed nothing gives it none", async () => {
    const merged = (tests: unknown[]) =>
      manifest("model", "ruled/by_region", {
        sql: "select region, sum(amount)::integer as total from orders where region is not null group by region",
        writeMode: "merge",
        mergeKey: ["region"],
        tests,
      });
    await deploy([merged([])]);
    expect((await run("ruled/by_region")).status).toBe("succeeded");
    // A rule every row breaks, but the next run changes no row, so it reads none.
    await deploy([
      merged([{ type: "sql", name: "any_row", sql: "select region from this where total > 0" }]),
    ]);
    const again = await run("ruled/by_region");
    expect(again.status, JSON.stringify(again.error)).toBe("succeeded");
    expect((again.tests as Any[])[0]).toMatchObject({ passed: true, failing: 0 });
  });

  test("reads the tables the model may read, by path, beside `this`", async () => {
    await deploy([
      manifest("model", "ruled/customers", {
        sql: "select customer, amount from orders",
        tests: [
          {
            type: "sql",
            name: "known_customers",
            sql: "select t.customer from this t left join customers c on c.id = t.customer where t.customer is not null and c.id is null",
          },
        ],
      }),
    ]);
    const done = await run("ruled/customers");
    expect(done.status, JSON.stringify(done.error)).toBe("succeeded");
  });

  test("is refused at deploy when it writes, calls what it may not, names what is not there, or a column the table lacks", async () => {
    const refused = async (sql: string) => {
      const bundle = {
        formatVersion: 1 as const,
        sdkVersion: "0.5.0",
        core: { min: "0.0.0", below: "99.0.0" },
        manifests: [
          ORDERS,
          CUSTOMERS,
          RAW,
          ...LISTENER,
          ...models.values(),
          manifest("model", "ruled/refused", {
            sql: SELECT,
            tests: [{ type: "sql", name: "the_rule", sql }],
          }),
        ],
        code: "export const sink = { execute: async () => ({}) };\n",
      };
      const stored = await alice.post(`${ws()}/bundles`, {
        ...bundle,
        digest: bundleDigest(bundle),
      });
      if (stored.status !== 201) return JSON.stringify(stored.body);
      const deployed = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
      expect(deployed.status, JSON.stringify(deployed.body)).toBeGreaterThanOrEqual(400);
      return JSON.stringify(deployed.body);
    };
    expect(await refused("delete from this")).toContain("Only SELECT is allowed");
    expect(await refused("select pg_sleep(1) from this")).toContain(
      "The function pg_sleep() is not one a query may call",
    );
    expect(await refused("select * from this join secrets on true")).toContain(
      'There is no table \\"secrets\\" in this workspace',
    );
    expect(await refused("select * from this where colour = 'red'")).toContain(
      'Postgres cannot run the test `the_rule`: column \\"colour\\" does not exist',
    );
    // Nothing of a refused deploy is there.
    const table = await t.db
      .selectFrom("data_table")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("name", "=", "ruled/refused")
      .executeTakeFirst();
    expect(table).toBeUndefined();
  });
});

describe("limits", () => {
  test("a run past the temporary files' limit says which setting stopped it (#494)", () => {
    const said = stopped(
      {
        code: "53400",
        message: "temporary file size exceeds temp_file_limit (1048576kB)",
      },
      300_000,
      1024,
    ) as { status: string; code: string; message: string };
    expect(said).toMatchObject({ status: "failed", code: "temp_files" });
    expect(said.message).toBe(
      "The run needed more than 1,024 MB of Postgres's temporary files, the most one statement may use (MODEL_TEMP_FILE_LIMIT_MB), and was stopped. Nothing was written. Narrow the SELECT, or add an index on what it joins, groups and sorts by.",
    );
  });

  test("a run over the most rows fails, saying which limit, and writes nothing", async () => {
    await deploy([
      manifest("model", "big/rows", { sql: "select g from generate_series(1, 10) g" }),
    ]);
    const limits = t.kernel.config.limits;
    const most = limits.modelRowsMost;
    limits.modelRowsMost = 9;
    try {
      const failed = await run("big/rows");
      expect(failed.status).toBe("failed");
      expect(failed.error).toEqual({
        code: "too_many_rows",
        message: expect.stringMatching(
          /^The SELECT gives more than 9 rows, the most one run may write \(MODEL_ROWS_MOST\)\./,
        ),
      });
      limits.modelRowsMost = 10;
      expect(await run("big/rows")).toMatchObject({ status: "succeeded", rows_inserted: "10" });
    } finally {
      limits.modelRowsMost = most;
    }
  });

  test("a run past its statement timeout fails, saying which limit, and keeps the rows there were", async () => {
    await deploy([
      manifest("model", "big/slow", {
        sql: "select count(*) as n from generate_series(1, 400000000) g",
      }),
    ]);
    const limits = t.kernel.config.limits;
    const timeout = limits.modelStatementTimeoutMs;
    limits.modelStatementTimeoutMs = 1000;
    try {
      const failed = await run("big/slow");
      expect(failed.status).toBe("failed");
      expect(failed.error?.code).toBe("timeout");
      expect(failed.error?.message).toMatch(
        /^The run took longer than 1 second, the most one statement may take \(MODEL_STATEMENT_TIMEOUT_MS\)/,
      );
    } finally {
      limits.modelStatementTimeoutMs = timeout;
    }
  });

  test("a second run of a model while one writes fails, saying so", async () => {
    const table = await tableOf("sales/by-region");
    const holder = await t.db.connection().execute(async (db) => {
      await sql`select pg_advisory_lock(hashtextextended(${`vx_model:${table.id}`}, 0))`.execute(
        db,
      );
      try {
        return await run("sales/by-region");
      } finally {
        await sql`select pg_advisory_unlock(hashtextextended(${`vx_model:${table.id}`}, 0))`.execute(
          db,
        );
      }
    });
    expect(holder.status).toBe("failed");
    expect(holder.error?.code).toBe("busy");
  });

  test("a run already started or ended is not run again", async () => {
    const id = await createModelRun(t.kernel, { workspaceId: dev, path: "sales/by-region" });
    const first = await runModel(t.kernel, id);
    const second = await runModel(t.kernel, id);
    expect(second.finished_at).toEqual(first.finished_at);
  });
});

describe("JSON landed as it comes (#518)", () => {
  const order = (id: string, lines: unknown[], delivery: unknown = null) => ({
    payload: {
      id,
      status: "delivered",
      placed_at: "2026-09-01T15:00:00.000Z",
      total_cents: 9840,
      lines,
      delivery,
    },
  });
  const FLAT = manifest("model", "flat/order-lines", {
    sql: `select o.payload ->> 'id' as order_id, o.payload #>> '{delivery,clinic}' as clinic,
        (o.payload ->> 'placed_at')::timestamptz as placed_at,
        (o.payload #>> '{delivery,eta}')::date as eta,
        l.sku, l.quantity, l.unit_price_cents::numeric / 100 as unit_price,
        o.payload -> 'delivery' as delivery
      from "raw/orders" o
      cross join lateral jsonb_to_recordset(o.payload -> 'lines')
        as l(sku text, quantity int, unit_price_cents int)`,
    writeMode: "merge",
    mergeKey: ["order_id", "sku"],
  });
  // The issue's own example, over the same documents. Its `id` is named `order_id`: every derived
  // table has an `id` of its own.
  const ITEMS = manifest("model", "flat/items", {
    sql: `select p.payload->>'id' as order_id, (p.payload->>'total_cents')::numeric as amount,
        i.value->>'sku' as sku
      from "raw/orders" p cross join lateral jsonb_array_elements(p.payload->'lines') as i`,
  });

  test("a SQL model flattens it: its columns are described typed at deploy, and its run writes typed rows", async () => {
    const landed = await alice.post(`${ws()}/rows/raw/orders`, {
      rows: [
        order(
          "VSD-800000",
          [
            { sku: "VAC-DHPP", quantity: 12, unit_price_cents: 820 },
            { sku: "MED-AMOX", quantity: 60, unit_price_cents: 1332, note: "a field added later" },
          ],
          { clinic: "northside", eta: "2026-09-03", carrier: null },
        ),
        order("VSD-800001", [{ sku: "SUP-GLOVE", quantity: 6, unit_price_cents: 690 }]),
      ],
    });
    expect(landed.status, JSON.stringify(landed.body)).toBe(201);

    // Before it is deployed, the check passes it and the preview shows typed values.
    const checked = await alice.post(`${ws()}/models/check`, {
      path: "flat/order-lines",
      body: FLAT.body,
    });
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    expect(checked.body.problems).toEqual([]);
    expect(checked.body.inputs.map((one: Any) => one.name)).toEqual(["raw/orders"]);
    const preview = await alice.post(`${ws()}/models/preview`, {
      sql: (FLAT.body as { sql: string }).sql,
    });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.columns.map((one: Any) => [one.name, one.type])).toEqual([
      ["order_id", "text"],
      ["clinic", "text"],
      ["placed_at", "timestamp"],
      ["eta", "date"],
      ["sku", "text"],
      ["quantity", "number"],
      ["unit_price", "number"],
      ["delivery", "json"],
    ]);
    expect(preview.body.rows).toHaveLength(3);

    await deploy([FLAT, ITEMS]);

    const columns = await t.db
      .selectFrom("data_column")
      .select(["name", "type"])
      .where("table_id", "=", (await tableOf("flat/order-lines")).id)
      .where("status", "=", "active")
      .orderBy("position")
      .execute();
    expect(columns.map((one) => [one.name, one.type])).toEqual([
      ["order_id", "text"],
      ["clinic", "text"],
      ["placed_at", "timestamp"],
      ["eta", "date"],
      ["sku", "text"],
      ["quantity", "integer"],
      ["unit_price", "number"],
      ["delivery", "json"],
    ]);

    const done = await run("flat/order-lines");
    expect(done, JSON.stringify(done.error)).toMatchObject({
      status: "succeeded",
      rows_given: "3",
      rows_inserted: "3",
      rows_read: { "raw/orders": 2 },
    });
    const rows = await rowsOf("flat/order-lines", "sku");
    expect(
      rows.map((row) => [row.order_id, row.clinic, row.eta, row.sku, row.quantity, row.unit_price]),
    ).toEqual([
      ["VSD-800000", "northside", "2026-09-03", "MED-AMOX", 60, 13.32],
      ["VSD-800001", null, null, "SUP-GLOVE", 6, 6.9],
      ["VSD-800000", "northside", "2026-09-03", "VAC-DHPP", 12, 8.2],
    ]);
    expect(new Date(rows[0].placed_at).toISOString()).toBe("2026-09-01T15:00:00.000Z");
    expect(rows[0].delivery).toEqual({ clinic: "northside", eta: "2026-09-03", carrier: null });
    expect(rows[1].delivery).toBeNull();

    const items = await run("flat/items");
    expect(items, JSON.stringify(items.error)).toMatchObject({
      status: "succeeded",
      rows_given: "3",
    });
    expect(
      (await rowsOf("flat/items", "sku")).map((row) => [row.order_id, row.amount, row.sku]),
    ).toEqual([
      ["VSD-800000", 9840, "MED-AMOX"],
      ["VSD-800001", 9840, "SUP-GLOVE"],
      ["VSD-800000", 9840, "VAC-DHPP"],
    ]);
  });

  test("a value that will not cast fails the run, saying the value, and keeps the rows there were", async () => {
    const before = await rowsOf("flat/order-lines", "sku");
    expect(before).toHaveLength(3);
    const bad = await alice.post(`${ws()}/rows/raw/orders`, {
      rows: [order("VSD-800002", [{ sku: "VAC-FEL", quantity: "a dozen", unit_price_cents: 710 }])],
    });
    expect(bad.status, JSON.stringify(bad.body)).toBe(201);
    const failed = await run("flat/order-lines");
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatchObject({ code: "write_failed" });
    expect((failed.error as Any).message).toContain('"a dozen"');
    expect((failed.error as Any).message).toContain("Nothing was written");
    expect(await rowsOf("flat/order-lines", "sku")).toEqual(before);
  });
});

describe("the database", () => {
  test("lets only the model's own run write its derived table", async () => {
    const table = await tableOf("sales/by-region");
    const store = await t.kernel.data.forTenant(tenant);
    const target = sql.id(workspaceSchema(dev), table.physical_name);
    const exp = Math.floor(Date.now() / 1000) + 600;
    const as = async (claim: Record<string, unknown>, write: (trx: Any) => Promise<unknown>) =>
      store.rows
        .transaction()
        .execute(async (trx) => {
          await sql`select set_config('app.claim', ${store.sign(JSON.stringify({ tenant, workspace: dev, principal: "", groups: [], attrs: {}, exp, ...claim }))}, true)`.execute(
            trx,
          );
          return write(trx);
        })
        .then(
          (result) => result,
          (error) => ({ code: (error as { code?: string }).code }),
        );
    const insert = (trx: Any) =>
      sql`insert into ${target} (id) values (gen_random_uuid())`.execute(trx);
    const remove = async (trx: Any) =>
      Number((await sql`delete from ${target}`.execute(trx)).numAffectedRows);

    // A script without `.as()`, a person, and another model's run are refused by the database.
    expect(await as({ all: true }, insert)).toEqual({ code: "42501" });
    expect(await as({ all: true }, remove)).toBe(0);
    expect(await as({ principal: "someone", all: false }, insert)).toEqual({ code: "42501" });
    const other = await tableOf("sales/log");
    expect(await as({ all: true, build: other.id }, insert)).toEqual({ code: "42501" });
    // Its own build, signed for another workspace, is refused too (decision 0032).
    expect(await as({ all: true, build: table.id, workspace: randomUUID() }, insert)).toEqual({
      code: "42501",
    });
    // Reading it is as its rules say: open here.
    const read = await as({ all: false }, async (trx) =>
      Number(
        (await sql<{ n: string }>`select count(*) as n from ${target}`.execute(trx)).rows[0]?.n,
      ),
    );
    expect(read).toBeGreaterThan(0);
    // An ordinary table is written as before by a claim that may see every row.
    const orders = await tableOf("orders");
    expect(
      await as({ all: true }, (trx) =>
        sql`update ${sql.id(workspaceSchema(dev), orders.physical_name)} set updated_at = updated_at where false`.execute(
          trx,
        ),
      ),
    ).not.toHaveProperty("code");
  });
});

describe("tests on a preview (#669)", () => {
  const SELECT = "select region, status, amount, customer from orders";
  const TESTS = [
    { type: "not_null", column: "region" },
    { type: "unique", columns: ["region"] },
    { type: "accepted_values", column: "status", values: ["paid"] },
    { type: "references", column: "customer", table: "customers" },
    {
      type: "sql",
      name: "no_small_orders",
      description: "No order is under 6.",
      sql: "select region, amount from this where amount < 6",
    },
  ];

  test("count each test as a run of a replace counts it, on the whole result, writing nothing", async () => {
    await deploy([manifest("model", "tried/orders", { sql: SELECT, tests: TESTS })]);
    const done = await run("tried/orders");
    expect(done.status).toBe("tests_failed");
    const ran = (done.tests as Any[]).map((one) => [one.passed, one.failing]);

    // A sample of one row: the tests still read every row the SELECT gives.
    const preview = await alice.post(`${ws()}/models/preview`, {
      sql: SELECT,
      limit: 1,
      tests: TESTS,
      path: "tried/orders",
    });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.rows).toHaveLength(1);
    expect(preview.body).toMatchObject({ scope: "whole_result", readAs: "caller" });
    const tried = preview.body.tests as Any[];
    expect(tried.map((one) => [one.passed, one.broke])).toEqual(ran);
    expect(tried.map((one) => [one.index, one.type, one.error, one.ran])).toEqual([
      [0, "not_null", null, true],
      [1, "unique", null, true],
      [2, "accepted_values", null, true],
      [3, "references", null, true],
      [4, "sql", null, true],
    ]);
    expect(tried[4].name).toBe("no_small_orders");
    expect(tried[0].examples).toEqual([expect.objectContaining({ region: null, amount: 1 })]);
    expect(tried[1].examples).toEqual(
      expect.arrayContaining([expect.objectContaining({ region: "north", rows: 2 })]),
    );
    expect(tried[4].examples).toEqual(
      expect.arrayContaining([
        { region: "north", amount: 5 },
        { region: null, amount: 1 },
      ]),
    );

    // The audit entry names the tests, never their rows.
    const entry = await t.db
      .selectFrom("audit_entry")
      .select("details")
      .where("action", "=", "sql.run")
      .where("workspace_id", "=", dev)
      .orderBy("occurred_at", "desc")
      .executeTakeFirstOrThrow();
    expect((entry.details as Any).tests).toEqual([
      "not_null region",
      "unique (region)",
      "accepted_values status",
      "references customer → customers.id",
      "no_small_orders",
    ]);
  });

  test("try one SQL test before it is added, and say a passing one passes", async () => {
    const tried = await alice.post(`${ws()}/models/preview`, {
      sql: SELECT,
      tests: [{ type: "sql", name: "draft", sql: "select * from this where amount > 1000" }],
    });
    expect(tried.status, JSON.stringify(tried.body)).toBe(200);
    expect(tried.body.tests).toEqual([
      {
        index: 0,
        type: "sql",
        name: "draft",
        passed: true,
        broke: 0,
        examples: [],
        error: null,
        ran: true,
      },
    ]);
  });

  test("refuse an SQL test on that test in the deploy's words, and the others still answer", async () => {
    const refused = [
      { type: "sql", name: "writes", sql: "delete from this" },
      { type: "sql", name: "elsewhere", sql: "select * from this join nowhere on true" },
      { type: "sql", name: "sleeps", sql: "select pg_sleep(1) from this" },
      { type: "sql", name: "broken", sql: "select missing_column from this" },
      { type: "not_null", column: "amount" },
    ];
    const checked = await alice.post(`${ws()}/models/check`, {
      path: "tried/refused",
      body: { sql: SELECT, tests: refused },
    });
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    const said = (index: number) =>
      (checked.body.problems as Any[])
        .filter((one) => one.field === `/body/tests/${index}/sql`)
        .map((one) => one.sentence)
        .join(" ");
    const preview = await alice.post(`${ws()}/models/preview`, {
      sql: SELECT,
      tests: refused,
      path: "tried/refused",
    });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const tests = preview.body.tests as Any[];
    for (const index of [0, 1, 2]) {
      expect(said(index)).not.toBe("");
      expect(tests[index]).toMatchObject({ error: said(index), ran: false, passed: false });
    }
    // Postgres's own words, on that test only.
    expect(tests[3]).toMatchObject({ ran: false, passed: false });
    expect(tests[3].error).toMatch(/column "missing_column" does not exist/);
    expect(tests[4]).toMatchObject({ ran: true, passed: true, broke: 0, error: null });
  });

  test("past the SQL time limit, say which tests did not run", async () => {
    const limits = t.kernel.config.limits as { sqlStatementTimeoutMs: number };
    const was = limits.sqlStatementTimeoutMs;
    limits.sqlStatementTimeoutMs = 1500;
    try {
      const preview = await alice.post(`${ws()}/models/preview`, {
        sql: SELECT,
        tests: [
          { type: "not_null", column: "amount" },
          {
            type: "sql",
            name: "slow",
            sql: "select g from this, generate_series(1, 1000000000) as g where g < 0",
          },
          { type: "not_null", column: "status" },
        ],
      });
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
      const tests = preview.body.tests as Any[];
      expect(tests[0]).toMatchObject({ ran: true, passed: true });
      for (const index of [1, 2]) {
        expect(tests[index]).toMatchObject({ ran: false, passed: false, broke: 0 });
        expect(tests[index].error).toMatch(
          /did not run: the preview reached the instance's SQL time limit/,
        );
      }
    } finally {
      limits.sqlStatementTimeoutMs = was;
    }
  });

  test("refuse tests the schema refuses, before anything runs", async () => {
    const bad = await alice.post(`${ws()}/models/preview`, {
      sql: SELECT,
      tests: [{ type: "not_null" }],
    });
    expect(bad.status).toBe(400);
  });

  test("leave a preview without tests as it was", async () => {
    const plain = await alice.post(`${ws()}/models/preview`, { sql: SELECT });
    expect(plain.status).toBe(200);
    expect(Object.keys(plain.body).sort()).toEqual(
      ["columns", "keyRepeats", "rows", "tables", "timeoutSeconds", "tookMs", "truncated"].sort(),
    );
  });
});
