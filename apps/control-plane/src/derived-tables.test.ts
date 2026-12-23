import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { foldChanges } from "./kernel/data/marks.js";
import { createModelRun, runModel } from "./kernel/data/model-run.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A model's derived table (#399, decision 0013): made at deploy from what its SELECT gives, as
 * Postgres describes it; changed as the SELECT changes, never losing a value; read like any
 * table, and refused to every writer but its model.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tenant: string;
let dev: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;

const bundle = (manifests: BundleManifest[]) => {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "export {};\n",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
};
const table = (path: string, columns: object): BundleManifest => ({
  kind: "table",
  schemaVersion: 1,
  path,
  ownership: "code",
  body: { columns },
});
const model = (path: string, body: Record<string, unknown>): BundleManifest => ({
  kind: "model",
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
/** The inputs and models as they are once amount is a number, for the deploys that add to them. */
const NOW = () => [
  table("orders", {
    amount: { type: "number" },
    region: { type: "text" },
    placed: { type: "timestamp" },
    customer: { type: "uuid" },
  }),
  model("sales/top", { sql: 'select region, total from "sales/daily" where total > 10' }),
  model("sales/daily", {
    sql: "select region, max(amount) as total from orders group by region",
    writeMode: "merge",
    mergeKey: ["region"],
  }),
];
const ORDERS = table("orders", {
  amount: { type: "integer" },
  region: { type: "text" },
  placed: { type: "timestamp" },
  customer: { type: "uuid" },
});

async function deploy(manifests: BundleManifest[]) {
  const stored = await alice.post(`${ws()}/bundles`, bundle(manifests));
  if (stored.status !== 201) return stored;
  return alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
}

/** The derived table's columns in the catalog, active and retired, with where each is kept. */
async function catalogOf(path: string) {
  const row = await t.db
    .selectFrom("data_table")
    .selectAll()
    .where("workspace_id", "=", dev)
    .where("name", "=", path)
    .where("status", "=", "active")
    .executeTakeFirstOrThrow();
  const columns = await t.db
    .selectFrom("data_column")
    .select(["name", "physical_name", "type", "status", "reference_table", "on_delete"])
    .where("table_id", "=", row.id)
    .orderBy(sql`coalesce(position, 0)`)
    .orderBy("created_at")
    .execute();
  return { row, columns };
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
});

afterAll(async () => {
  await t?.stop();
});

describe("deploying a model", () => {
  test("makes its table from what the SELECT gives, in the graph's order, and marks it its model's", async () => {
    // The model that reads another comes first in the bundle: the graph orders them.
    const deployed = await deploy([
      ORDERS,
      model("sales/top", {
        sql: 'select region, total from "sales/daily" where total > 10',
        description: "The regions that sell.",
      }),
      model("sales/daily", {
        sql: `select region,
  sum(amount) as total,
  avg(amount) as mean,
  count(*) as n,
  max(placed) as last,
  max(placed)::date as day,
  bool_or(amount > 5) as big,
  jsonb_build_object('r', region) as extra,
  null as nothing,
  min(customer::text)::uuid as customer
from orders group by region`,
        writeMode: "merge",
        mergeKey: ["region"],
        columns: {
          total: { description: "In cents." },
          customer: { references: "orders" },
        },
        indexes: [["day"]],
      }),
    ]);
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect(deployed.body.summary.data).toEqual(
      expect.arrayContaining(["Table sales/daily created.", "Table sales/top created."]),
    );
    const { row, columns } = await catalogOf("sales/daily");
    expect(row.built_by).toBe("sales/daily");
    expect(columns.map((one) => [one.name, one.type])).toEqual([
      ["region", "text"],
      ["total", "number"],
      ["mean", "number"],
      ["n", "integer"],
      ["last", "timestamp"],
      ["day", "date"],
      ["big", "boolean"],
      ["extra", "json"],
      ["nothing", "text"],
      ["customer", "reference"],
    ]);
    // A reference from a derived table never stops a row of what it reads being deleted.
    expect(columns.find((one) => one.name === "customer")).toMatchObject({
      reference_table: "orders",
      on_delete: "set_null",
    });
    // The merge's key is held unique with nulls as one value, and the index it asks for is there.
    const indexes = await sql<{ indexname: string; indexdef: string }>`
      select indexname, indexdef from pg_indexes
      where schemaname = ${workspaceSchema(dev)} and tablename = ${row.physical_name}
      order by indexname
    `.execute(t.db);
    const key = indexes.rows.find((one) => one.indexname.startsWith("ux_"));
    expect(key?.indexdef).toMatch(/UNIQUE INDEX .* \(region\) NULLS NOT DISTINCT/);
    expect(indexes.rows.some((one) => one.indexname.startsWith("ix_"))).toBe(true);
    expect((await catalogOf("sales/top")).row.built_by).toBe("sales/top");
    expect((await catalogOf("sales/top")).columns.map((one) => [one.name, one.type])).toEqual([
      ["region", "text"],
      ["total", "number"],
    ]);
  });

  test("is read like any table, and the console is told which model builds it", async () => {
    const list = (await alice.get(`${ws()}/tables`)).body.items;
    expect(list.find((one: Any) => one.name === "sales/daily")).toMatchObject({
      builtBy: "sales/daily",
      managedIn: "code",
    });
    expect(list.find((one: Any) => one.name === "orders").builtBy).toBeNull();
    const detail = await alice.get(`${ws()}/tables/sales/top`);
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.body).toMatchObject({
      builtBy: "sales/top",
      description: "The regions that sell.",
    });
    const daily = (await alice.get(`${ws()}/tables/sales/daily`)).body;
    expect(daily.columns.find((one: Any) => one.name === "total").description).toBe("In cents.");
    const schema = (await alice.get(`${ws()}/queries/schema`)).body.tables;
    expect(schema.find((one: Any) => one.name === "sales/daily").builtBy).toBe("sales/daily");
    expect(schema.find((one: Any) => one.name === "orders").builtBy).toBeNull();
    // A merge's key is the derived table's, for a "Points to" test to name (#715).
    expect(schema.find((one: Any) => one.name === "sales/daily").key).toEqual(["region"]);
    expect(schema.find((one: Any) => one.name === "sales/top").key).toBeUndefined();
    const rows = await alice.get(`${ws()}/rows/sales/daily`);
    expect(rows.status, JSON.stringify(rows.body)).toBe(200);
    expect(rows.body.items).toEqual([]);
    const query = await alice.post(`${ws()}/queries/run`, {
      sql: 'select count(*) as n from "sales/daily"',
    });
    expect(query.status, JSON.stringify(query.body)).toBe(200);
  });

  test("every row write is refused, with the same words", async () => {
    const { row } = await catalogOf("sales/daily");
    const id = "0192d3c4-0000-7000-8000-000000000001";
    await sql`insert into ${sql.id(workspaceSchema(dev), row.physical_name)} (id, region) values (${id}, 'north')`.execute(
      t.db,
    );
    const refusals = [
      await alice.post(`${ws()}/rows/sales/daily`, { region: "south" }),
      await alice.patch(`${ws()}/row/${id}/sales/daily`, { region: "west" }),
      await alice.delete(`${ws()}/row/${id}/sales/daily`),
      await alice.post(`${ws()}/row-deletions/sales/daily`, { ids: [id] }),
    ];
    for (const refused of refusals) {
      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(refused.body).toMatchObject({
        code: "derived_table",
        detail: "Built by sales/daily. Change the model, not the rows.",
      });
    }
    // The rows are as they were.
    const rows = (await alice.get(`${ws()}/rows/sales/daily`)).body.items;
    expect(rows.map((one: Any) => one.region)).toEqual(["north"]);
  });

  test("a change of SELECT adds, widens, retires and retypes columns, and keeps every value", async () => {
    const deployed = await deploy([
      ORDERS,
      model("sales/top", { sql: 'select region, total from "sales/daily" where total > 10' }),
      model("sales/daily", {
        // `n` widens to text, `big` becomes an integer (no widening: retired with its values,
        // and added again), `extra` goes, and `share` is new.
        sql: `select region,
  sum(amount) as total,
  avg(amount) as mean,
  count(*)::text as n,
  max(placed) as last,
  max(placed)::date as day,
  bool_or(amount > 5)::int as big,
  null as nothing,
  min(customer::text)::uuid as customer,
  1.5 as share
from orders group by region`,
        writeMode: "merge",
        mergeKey: ["region"],
        columns: { customer: { references: "orders" } },
      }),
    ]);
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    // Said in the models' part of the review (#407), for a merge model's rows.
    expect(
      deployed.body.summary.models.find((one: Any) => one.path === "sales/daily").table,
    ).toEqual(
      expect.arrayContaining([
        "Column `n` changes from integer to text, and keeps its values.",
        "Column `big` changes from boolean to integer. Its values on the 1 row it holds move to a retired column, kept and hidden, and the new `big` starts empty. The 1 row already there has no value in it until a run merges into it.",
        "Column `extra` is no longer in the SELECT. It is retired, its values kept.",
        "Column `share` is added. The 1 row already there has no value in it until a run merges into it.",
      ]),
    );
    const { columns } = await catalogOf("sales/daily");
    expect(columns.filter((one) => one.name === "big")).toEqual([
      expect.objectContaining({ physical_name: "big", type: "boolean", status: "retired" }),
      expect.objectContaining({ physical_name: "big__2", type: "integer", status: "active" }),
    ]);
    expect(columns.find((one) => one.name === "n")).toMatchObject({ type: "text" });
    expect(columns.find((one) => one.name === "extra")?.status).toBe("retired");
    // The row written before is still there, with its value.
    const rows = (await alice.get(`${ws()}/rows/sales/daily`)).body.items;
    expect(rows.map((one: Any) => one.region)).toEqual(["north"]);
  });

  test("its page is told how its model writes, its tests, its runs, when it changed and when columns left (#408)", async () => {
    await foldChanges(t.db);
    const daily = (await alice.get(`${ws()}/tables/sales/daily`)).body;
    expect(daily.model).toEqual({
      writeMode: "merge",
      mergeKey: ["region"],
      tests: [],
      keptIn: "repository",
      // The workspace is no copy, and the model has read nothing that changed since.
      copied: false,
      heldSinceCopy: false,
      heldAfterRename: false,
      heldForRows: false,
      inputsChanged: false,
      // No run of it yet.
      runs: [],
    });
    // A run is listed, newest first, with what it wrote by kind.
    const ran = await runModel(
      t.kernel,
      await createModelRun(t.kernel, { workspaceId: dev, path: "sales/daily" }),
    );
    const runs = (await alice.get(`${ws()}/tables/sales/daily`)).body.model.runs;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      id: ran.id,
      pipelineRunId: null,
      status: ran.status,
      trigger: null,
      writeMode: "merge",
    });
    if (ran.status === "succeeded") {
      expect(runs[0].rows).toEqual({
        inserted: Number(ran.rows_inserted ?? 0),
        updated: Number(ran.rows_updated ?? 0),
        deleted: Number(ran.rows_deleted ?? 0),
      });
    }
    // The row written by hand above is the last write the change mark has.
    expect(typeof daily.changedAt).toBe("string");
    const extra = daily.columns.find((one: Any) => one.name === "extra");
    expect(extra.status).toBe("retired");
    expect(Date.parse(extra.retiredAt)).toBeGreaterThan(Date.now() - 10 * 60_000);
    expect(daily.columns.find((one: Any) => one.name === "region").retiredAt).toBeUndefined();
    // A table no model builds says nothing of one.
    const orders = (await alice.get(`${ws()}/tables/orders`)).body;
    expect(orders.model).toBeUndefined();
    expect(orders).toHaveProperty("changedAt");
  });

  test("a model whose input changed is described again, though the model did not change", async () => {
    // amount widens from integer to number: a sum of it is then a double, not a numeric.
    const deployed = await deploy([
      table("orders", {
        amount: { type: "number" },
        region: { type: "text" },
        placed: { type: "timestamp" },
        customer: { type: "uuid" },
      }),
      model("sales/top", { sql: 'select region, total from "sales/daily" where total > 10' }),
      model("sales/daily", {
        sql: "select region, max(amount) as total from orders group by region",
        writeMode: "merge",
        mergeKey: ["region"],
      }),
    ]);
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    const daily = await catalogOf("sales/daily");
    expect(daily.columns.find((one) => one.name === "total" && one.status === "active")?.type).toBe(
      "number",
    );
  });

  test("a SELECT whose columns the table cannot hold is refused, each said where it is", async () => {
    const refused = await deploy([
      ...NOW(),
      model("odd", {
        sql: "select placed::timestamp as at, array[region] as regions, interval '1 day' as span from orders",
      }),
    ]);
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(refused.body.errors.map((one: Any) => one.sentence)).toEqual([
      "`at` is a time without a time zone. Say which time zone it is in: `at at time zone 'UTC'`.",
      "`regions` is text[], which a table's column cannot hold. Cast it, as `to_jsonb(regions)` for a json column, or `array_to_string(regions, ', ')` for text.",
      "`span` is interval, which a table's column cannot hold. Cast it, as `span::text`.",
    ]);
    // A `*` gives the columns of what it reads, `id` among them, which the table has of its own.
    const star = await deploy([...NOW(), model("copy", { sql: "select * from orders" })]);
    expect(star.status).toBe(400);
    expect(star.body.errors.map((one: Any) => one.sentence)).toEqual(
      expect.arrayContaining([
        "`id` is a column every derived table has of its own. Give this one another name with AS.",
      ]),
    );
    // A column a model's SELECT names that its input does not have is Postgres's word.
    const missing = await deploy([
      ...NOW(),
      model("gone", { sql: "select nope as x from orders" }),
    ]);
    expect(missing.status).toBe(400);
    expect(missing.body.errors[0].sentence).toMatch(/Postgres cannot run it: column "nope"/);
    // Nothing of a refused deploy is kept.
    const tables = (await alice.get(`${ws()}/tables`)).body.items.map((one: Any) => one.name);
    expect(tables).not.toContain("odd");
    expect(tables).not.toContain("copy");
  });

  test("a merge key the rows already repeat is refused, and a key that holds is moved", async () => {
    const { row } = await catalogOf("sales/daily");
    const target = sql.id(workspaceSchema(dev), row.physical_name);
    await sql`insert into ${target} (id, region, total) values
      ('0192d3c4-0000-7000-8000-000000000002', 'south', 1),
      ('0192d3c4-0000-7000-8000-000000000003', 'east', 1)`.execute(t.db);
    const inputs = table("orders", {
      amount: { type: "number" },
      region: { type: "text" },
      placed: { type: "timestamp" },
      customer: { type: "uuid" },
    });
    const keyed = (key: string[]) =>
      deploy([
        inputs,
        model("sales/top", { sql: 'select region, total from "sales/daily" where total > 10' }),
        model("sales/daily", {
          sql: "select region, max(amount) as total from orders group by region",
          writeMode: "merge",
          mergeKey: key,
        }),
      ]);
    const repeated = await keyed(["total"]);
    expect(repeated.status, JSON.stringify(repeated.body)).toBe(409);
    expect(repeated.body.detail).toMatch(
      /merges on \(total\), and the rows its table holds already repeat one key/,
    );
    const moved = await keyed(["region", "total"]);
    expect(moved.status, JSON.stringify(moved.body)).toBe(201);
    const keys = await sql<{ indexdef: string }>`
      select indexdef from pg_indexes
      where schemaname = ${workspaceSchema(dev)} and tablename = ${row.physical_name}
        and indexname like 'ux\\_%'
    `.execute(t.db);
    expect(keys.rows.map((one) => one.indexdef)).toEqual([
      expect.stringMatching(/\(region, total\) NULLS NOT DISTINCT/),
    ]);
  });

  test("a model renamed takes its table and rows; removed, the table is retired and stays its model's", async () => {
    const inputs = table("orders", {
      amount: { type: "number" },
      region: { type: "text" },
      placed: { type: "timestamp" },
      customer: { type: "uuid" },
    });
    const renamed = await deploy([
      inputs,
      model("sales/top", { sql: 'select region, total from "sales/by-day" where total > 10' }),
      model("sales/by-day", {
        sql: "select region, max(amount) as total from orders group by region",
        renamedFrom: "sales/daily",
      }),
    ]);
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(201);
    const moved = await catalogOf("sales/by-day");
    expect(moved.row.built_by).toBe("sales/by-day");
    expect((await alice.get(`${ws()}/rows/sales/by-day`)).body.items).toHaveLength(3);
    const removed = await deploy([inputs]);
    expect(removed.status, JSON.stringify(removed.body)).toBe(201);
    const retired = await t.db
      .selectFrom("data_table")
      .select(["status", "built_by"])
      .where("workspace_id", "=", dev)
      .where("name", "=", "sales/by-day")
      .executeTakeFirstOrThrow();
    expect(retired).toEqual({ status: "retired", built_by: "sales/by-day" });
    // A table at its path does not take its rows: they are the model's.
    const taken = await deploy([inputs, table("sales/by-day", { region: { type: "text" } })]);
    expect(taken.status).toBe(409);
    expect(taken.body.detail).toMatch(/cannot take the place of "sales\/by-day"/);
    // The model coming back has its table back, rows and all.
    const back = await deploy([
      inputs,
      model("sales/by-day", {
        sql: "select region, max(amount) as total from orders group by region",
      }),
    ]);
    expect(back.status, JSON.stringify(back.body)).toBe(201);
    expect((await alice.get(`${ws()}/rows/sales/by-day`)).body.items).toHaveLength(3);
  });
});

describe("deploying a code model (decision 0017)", () => {
  // What the tests before left, deployed again so that nothing is taken away.
  const KEPT = model("sales/by-day", {
    sql: "select region, max(amount) as total from orders group by region",
  });
  const inputs = table("orders", {
    amount: { type: "number" },
    region: { type: "text" },
    placed: { type: "timestamp" },
    customer: { type: "uuid" },
  });
  const output = (properties: Record<string, unknown>) => ({
    type: "object",
    properties,
    "x-order": Object.keys(properties),
  });
  const feed = (properties: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    model("shop/feed", {
      language: "typescript",
      entry: "feed",
      output: output(properties),
      reads: ["orders"],
      ...more,
    });

  test("makes its table from its declared output, with no worker, in the graph's order", async () => {
    // No worker runs in the tests: the columns are on the manifest.
    const deployed = await deploy([
      KEPT,
      inputs,
      model("shop/totals", {
        sql: 'select region, sum(amount) as total from "shop/feed" group by 1',
      }),
      feed(
        {
          order_no: { type: "integer", minimum: -9007199254740991 },
          region: { type: "string" },
          amount: { type: "number" },
          placed: { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] },
          day: { type: ["string", "null"], format: "date" },
          paid: { type: "boolean" },
          customer: { type: "string", format: "uuid" },
          lines: { type: "array", items: { type: "object" } },
        },
        {
          writeMode: "merge",
          mergeKey: ["order_no"],
          columns: { customer: { references: "orders" }, amount: { description: "In cents." } },
        },
      ),
    ]);
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    const { row, columns } = await catalogOf("shop/feed");
    expect(row.built_by).toBe("shop/feed");
    expect(columns.map((one) => [one.name, one.type])).toEqual([
      ["order_no", "integer"],
      ["region", "text"],
      ["amount", "number"],
      ["placed", "timestamp"],
      ["day", "date"],
      ["paid", "boolean"],
      ["customer", "reference"],
      ["lines", "json"],
    ]);
    // The SQL model that reads it is described from the table its output made.
    expect((await catalogOf("shop/totals")).columns.map((one) => [one.name, one.type])).toEqual([
      ["region", "text"],
      ["total", "number"],
    ]);
    const lineage = await alice.get(`${ws()}/tables/shop/feed`);
    expect(lineage.status, JSON.stringify(lineage.body)).toBe(200);
    expect(lineage.body.builtBy).toBe("shop/feed");
  });

  test("a change of output adds, widens and retires columns as a SELECT's change does", async () => {
    const changed = await deploy([
      KEPT,
      inputs,
      feed({
        order_no: { type: "number" },
        region: { type: "string" },
        note: { type: "string" },
      }),
    ]);
    expect(changed.status, JSON.stringify(changed.body)).toBe(201);
    const { columns } = await catalogOf("shop/feed");
    const active = columns.filter((one) => one.status === "active");
    expect(active.map((one) => [one.name, one.type])).toEqual([
      ["order_no", "number"],
      ["region", "text"],
      ["note", "text"],
    ]);
    expect(columns.filter((one) => one.status === "retired").map((one) => one.name)).toEqual(
      expect.arrayContaining(["amount", "placed", "paid"]),
    );
  });

  test("an output a column cannot hold, or code beside SQL, is refused in the check's words", async () => {
    const untyped = await deploy([inputs, feed({ order_no: { type: "integer" }, payload: {} })]);
    expect(untyped.status, JSON.stringify(untyped.body)).toBe(400);
    expect(JSON.stringify(untyped.body)).toContain(
      "`payload` declares no type a column can hold. Declare it as a number, a string, a boolean, z.iso.datetime(), z.iso.date(), z.uuid(), an object or an array.",
    );
    const both = await deploy([
      inputs,
      feed({ order_no: { type: "integer" } }, { sql: "select 1 as order_no" }),
    ]);
    expect(both.status, JSON.stringify(both.body)).toBe(400);
    expect(JSON.stringify(both.body)).toContain("A code model's rows come from its code");
  });
});
