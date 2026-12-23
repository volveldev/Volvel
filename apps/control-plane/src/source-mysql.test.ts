import { setTimeout as sleep } from "node:timers/promises";
import {
  createTestMysql,
  sourceEngineMissing,
  type TestSourceDatabase,
} from "@volvel/db/testing-sources";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { draftTools } from "./kernel/assistant/draft-tools.js";
import { readTools } from "./kernel/assistant/read-tools.js";
import type { Caller } from "./kernel/assistant/tools.js";
import { check, checkMany } from "./kernel/authorize.js";
import { aggregateRows, countRows } from "./kernel/data/rows.js";
import { onSource, sourceTable } from "./kernel/data/sources.js";
import { forbidden } from "./kernel/errors.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A MySQL source (#590, decision 0023), bound, tested, browsed and extracted, read-only, against
 * #586's MySQL 8.4: the instance reads its tables and rows through the row layer's MySQL dialect,
 * a widget and the assistant read them as they read Postgres's, every write is refused, and an
 * extract reads it on a worker in one snapshot, in full, by watermark and as a backfill. Skipped
 * where MySQL is not running; CI's job "Unit tests against MySQL and SQL Server" runs it.
 */

const PASSWORD = "a-good-long-password";
const READ_ONLY = "Volvel reads MySQL sources and does not write to them.";
let t: TestApp;
let url: string;
let alice: Client;
let aliceId: string;
let tenant: string;
let dev: string;
let workerToken: string;
let worker: Worker | undefined;
let working: Promise<unknown> | undefined;
let db: TestSourceDatabase;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const missing = await sourceEngineMissing("mysql");

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const SOURCE = manifest("data_source", "vetsupply", { connector: "mysql" });
const ORDERS = manifest("model", "supply_orders", {
  extract: {
    source: "vetsupply",
    table: "orders",
    rename: { id: "order_id", updated_at: "changed_at" },
    zones: { placed_at: "Europe/Madrid" },
  },
  writeMode: "merge",
  mergeKey: ["order_id"],
  incremental: { by: "changed_at", lookback: "1 hour" },
});

async function deploy(manifests: BundleManifest[]) {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  const answer = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body;
}

/** Runs the models step, as the background loop would, until the pipeline run has ended. */
async function ran(body: Record<string, unknown>): Promise<{ pipelineRun: Any; modelRuns: Any[] }> {
  const started = await alice.post(`${ws()}/models/run`, body);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const id = started.body.pipelineRun.id as string;
  for (let i = 0; i < 600; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const now = await alice.get(`${ws()}/pipeline-runs/${id}`);
    if (now.body.pipelineRun.finishedAt) return now.body;
    await sleep(100);
  }
  throw new Error("the pipeline run did not end");
}
const runOf = (detail: { modelRuns: Any[] }, path: string) =>
  detail.modelRuns.find((one) => one.path === path);

/** Alice, as the assistant's tools check her. */
/** An assistant's answer less why the source is read-only, which says how it is reached. */
const withoutReadOnly = ({ readOnly: _readOnly, ...rest }: Any) => rest;

const caller = (): Caller => {
  const principal = { type: "member" as const, id: aliceId };
  return {
    principal,
    allowed: async (permission, target) =>
      (await check(t.db, principal, permission, target)).allowed,
    allowedMany: async (permission, targets) =>
      (await checkMany(t.db, principal, permission, targets)).map((one) => one.allowed),
    authorize: async (permission, target) => {
      if (!(await check(t.db, principal, permission, target)).allowed) throw forbidden(permission);
    },
    mutate: async () => {
      throw new Error("Nothing is written here.");
    },
  };
};

beforeAll(async () => {
  if (missing) return;
  t = await startTestApp();
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "fernhill", name: "Fernhill" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@fernhill.example",
    name: "alice",
    password: PASSWORD,
  });
  aliceId = member.body.id;
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: aliceId,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@fernhill.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "dev",
      name: "Dev",
      type: "dev",
      triggersPaused: false,
    })
  ).body.id;

  // VetSupply's catalog and orders, as its own MySQL keeps them.
  db = await createTestMysql();
  await db.query(`
    create table products (
      sku varchar(20) primary key,
      name varchar(80) not null,
      price decimal(10, 2) not null,
      in_stock tinyint(1) not null,
      added datetime(6) not null,
      photo blob
    );
    insert into products values
      ('BIS-1', 'Biscuits', 4.50, 1, '2026-03-01 08:00:00', null),
      ('BAL-2', 'Ball', 2.00, 0, '2026-03-02 09:30:00', null),
      ('PIN-3', 'Piñata', 12.00, 1, '2026-03-03 10:45:00', null),
      ('PIN-4', 'Pin', 1.00, 1, '2026-03-04 11:00:00', null);
    create table orders (
      id int primary key,
      sku varchar(20) not null,
      qty int not null,
      placed_at datetime not null,
      updated_at timestamp(6) not null,
      key by_update (updated_at)
    );
    create table serials (id int primary key, serial bigint unsigned);
    insert into serials values (1, 5), (2, 18446744073709551615), (3, 7);
  `);
  const values = Array.from(
    { length: 300 },
    (_, at) =>
      `(${at + 1}, '${["BIS-1", "BAL-2", "PIN-3"][at % 3]}', ${1 + (at % 5)}, timestamp('2026-03-01 10:00:00') + interval ${at} hour, timestamp('2026-03-01 00:00:00') + interval ${at} minute)`,
  ).join(", ");
  await db.query(`insert into orders values ${values}`);

  await deploy([SOURCE]);
  const bound = await alice.put(`${ws()}/data-source-bindings/vetsupply`, {
    config: {
      host: db.host,
      port: db.port,
      database: db.database,
      user: db.readUser,
      // The test server signs its own certificate.
      tls: "encrypt",
    },
    password: db.readPassword,
  });
  expect(bound.status, JSON.stringify(bound.body)).toBe(204);
  workerToken = (await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "reader" })).body
    .token;
  worker = new Worker({ url, token: workerToken, claimWaitSeconds: 1 });
  working = worker.run();
  await deploy([SOURCE, ORDERS]);
}, 120_000);

afterAll(async () => {
  if (missing) return;
  worker?.stop();
  await working;
  await t?.stop();
  await db?.drop();
});

describe.skipIf(missing)("a MySQL source the instance reaches", () => {
  test("Test reaches it, and its health is kept", async () => {
    const checked = await alice.post(`${ws()}/data-source-checks/vetsupply`, {});
    expect(checked.status).toBe(200);
    expect(checked.body).toMatchObject({ ok: true, problem: null });
    const listed = (await alice.get(`${ws()}/data-source-bindings`)).body.items.find(
      (one: Any) => one.path === "vetsupply",
    );
    expect(listed).toMatchObject({ connector: "mysql", health: { ok: true } });
  });

  test("a password it refuses is said in the shared words", async () => {
    await alice.put(`${ws()}/data-source-bindings/vetsupply`, {
      config: {
        host: db.host,
        port: db.port,
        database: db.database,
        user: db.readUser,
        tls: "encrypt",
      },
      password: "not-it",
    });
    try {
      const checked = await alice.post(`${ws()}/data-source-checks/vetsupply`, {});
      expect(checked.body).toMatchObject({
        ok: false,
        problem: 'The data source "vetsupply" refused the user name or password.',
      });
      const rows = await alice.get(`${ws()}/source-rows/products/vetsupply`);
      expect(rows.status).toBe(502);
      expect(rows.body).toMatchObject({ code: "source_refused" });
    } finally {
      await alice.put(`${ws()}/data-source-bindings/vetsupply`, {
        config: {
          host: db.host,
          port: db.port,
          database: db.database,
          user: db.readUser,
          tls: "encrypt",
        },
        password: db.readPassword,
      });
    }
  });

  test("its tables are listed with each column's platform type, and say they are read-only", async () => {
    const tables = await alice.get(`${ws()}/data-source-tables/vetsupply`);
    expect(tables.status, JSON.stringify(tables.body)).toBe(200);
    expect(tables.body.items.map((one: Any) => one.name)).toEqual([
      "orders",
      "products",
      "serials",
    ]);
    const products = tables.body.items.find((one: Any) => one.name === "products");
    expect(products).toMatchObject({
      key: "sku",
      writes: { insert: false, update: false, delete: false },
      readOnly: READ_ONLY,
    });
    expect(
      products.columns.map((one: Any) => [one.name, one.type, one.required, one.writable]),
    ).toEqual([
      ["sku", "text", true, false],
      ["name", "text", true, false],
      ["price", "number", true, false],
      ["in_stock", "boolean", true, false],
      ["added", "timestamp", true, false],
      // Left out of an extract, and shown here as its bytes.
      ["photo", "blob", false, false],
    ]);
  });

  test("its tables say about how many rows they hold, and the copy that suits each (#672)", async () => {
    await db.query("analyze table orders, products");
    const tables = await alice.get(`${ws()}/data-source-tables/vetsupply`);
    expect(tables.status, JSON.stringify(tables.body)).toBe(200);
    const orders = tables.body.items.find((one: Any) => one.name === "orders");
    expect(orders.rows).toMatchObject({ exact: false });
    expect(orders.rows.estimate).toBeGreaterThan(100);
    // A timestamp is a moment in MySQL: no zone to name.
    expect(orders.changes).toEqual({ column: "updated_at", type: "timestamp(6)" });
    expect(orders.suggestion).toEqual({
      copy: "changed",
      by: "updated_at",
      key: ["id"],
      reason:
        "Rows whose updated_at is newer than the last copy, matched on id. The first run copies everything.",
    });
    const products = tables.body.items.find((one: Any) => one.name === "products");
    expect(products.changes).toBeNull();
    expect(products.suggestion).toEqual({
      copy: "whole",
      reason: "No column says when a row changed, so each run copies the whole table.",
    });
  });

  test("its rows page, filter, sort and search, and one row opens", async () => {
    const page = await alice.get(`${ws()}/source-rows/products/vetsupply?sort=-price&limit=2`);
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(page.body.items).toEqual([
      {
        sku: "PIN-3",
        name: "Piñata",
        price: 12,
        in_stock: true,
        added: "2026-03-03T10:45:00.000Z",
        photo: null,
      },
      {
        sku: "BIS-1",
        name: "Biscuits",
        price: 4.5,
        in_stock: true,
        added: "2026-03-01T08:00:00.000Z",
        photo: null,
      },
    ]);
    const next = await alice.get(
      `${ws()}/source-rows/products/vetsupply?sort=-price&limit=2&cursor=${page.body.nextCursor}`,
    );
    expect(next.body.items.map((row: Any) => row.sku)).toEqual(["BAL-2", "PIN-4"]);
    // Case-blind and accent-keeping, as Postgres's `ilike`: "pin" is not "Piñ".
    const filter = (value: unknown) =>
      encodeURIComponent(JSON.stringify({ column: "name", op: "contains", value }));
    const found = await alice.get(`${ws()}/source-rows/products/vetsupply?filter=${filter("PIN")}`);
    expect(found.body.items.map((row: Any) => row.sku)).toEqual(["PIN-4"]);
    const accented = await alice.get(
      `${ws()}/source-rows/products/vetsupply?filter=${filter("ñ")}`,
    );
    expect(accented.body.items.map((row: Any) => row.sku)).toEqual(["PIN-3"]);
    const flagged = encodeURIComponent(
      JSON.stringify({ column: "in_stock", op: "eq", value: false }),
    );
    expect(
      (await alice.get(`${ws()}/source-rows/products/vetsupply?filter=${flagged}`)).body.items,
    ).toHaveLength(1);
    const timed = encodeURIComponent(
      JSON.stringify({ column: "added", op: "gte", value: "2026-03-03T10:45:00.000Z" }),
    );
    expect(
      (await alice.get(`${ws()}/source-rows/products/vetsupply?filter=${timed}`)).body.items.map(
        (row: Any) => row.sku,
      ),
    ).toEqual(["PIN-3", "PIN-4"]);
    // Sorted by a time, a page follows the last row to the microsecond.
    const byTime = await alice.get(
      `${ws()}/source-rows/orders/vetsupply?sort=updated_at&limit=100`,
    );
    const after = await alice.get(
      `${ws()}/source-rows/orders/vetsupply?sort=updated_at&limit=100&cursor=${byTime.body.nextCursor}`,
    );
    expect(after.body.items[0].id).toBe(101);
    const one = await alice.get(`${ws()}/source-row/products/PIN-3/vetsupply`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ sku: "PIN-3", in_stock: true });
  });

  test("every write is refused, in the words the page says", async () => {
    const said = (answer: Any) => [answer.status, answer.body.code, answer.body.detail];
    const refused = [409, "source_read_only", READ_ONLY];
    expect(
      said(await alice.post(`${ws()}/source-rows/products/vetsupply`, { sku: "NEW-9" })),
    ).toEqual(refused);
    expect(
      said(await alice.patch(`${ws()}/source-row/products/PIN-3/vetsupply`, { name: "Party" })),
    ).toEqual(refused);
    expect(
      said(
        await alice.post(`${ws()}/source-row-changes/products/PIN-3/vetsupply`, {
          values: { name: "Party" },
          from: { name: "Piñata" },
        }),
      ),
    ).toEqual(refused);
    expect(said(await alice.delete(`${ws()}/source-row/products/PIN-3/vetsupply`))).toEqual(
      refused,
    );
    expect(await db.query("select name from products where sku = 'PIN-3'")).toEqual([
      { name: "Piñata" },
    ]);
  });

  test("totals are worked out in MySQL, by day and month at midnight UTC", async () => {
    const totals = await onSource(
      t.kernel,
      t.kernel.db,
      { tenantId: tenant, workspaceId: dev },
      "vetsupply",
      async (source) => {
        const target = await sourceTable(source.db, source.schema, "vetsupply", "orders");
        return {
          byDay: await aggregateRows(source.db, target, {
            group: [{ column: "placed_at", bucket: "day" }],
            measures: [{ fn: "count" }, { fn: "sum", column: "qty" }],
            sort: ["placed_at:day"],
            limit: 2,
          }),
          byMonth: await aggregateRows(source.db, target, {
            group: [{ column: "updated_at", bucket: "month" }],
          }),
          byWeek: await aggregateRows(source.db, target, {
            group: [{ column: "placed_at", bucket: "week" }],
            limit: 1,
          }),
          count: await countRows(source.db, target),
        };
      },
    );
    expect(totals.count).toBe(300);
    // 10:00 on 1 March to 23:00 is 14 orders; the next day has 24.
    expect(totals.byDay.items).toEqual([
      { by: { "placed_at:day": "2026-03-01T00:00:00.000Z" }, values: { count: 14, "sum:qty": 40 } },
      { by: { "placed_at:day": "2026-03-02T00:00:00.000Z" }, values: { count: 24, "sum:qty": 71 } },
    ]);
    expect(totals.byMonth.items).toEqual([
      { by: { "updated_at:month": "2026-03-01T00:00:00.000Z" }, values: { count: 300 } },
    ]);
    // 1 March 2026 is a Sunday: its week began on Monday 23 February.
    expect(totals.byWeek.items[0]?.by).toEqual({ "placed_at:week": "2026-02-23T00:00:00.000Z" });
  });

  test("a widget lists its rows, as it lists a Postgres source's", async () => {
    const made = await alice.post(`${ws()}/dashboards`, { title: "Supplies" });
    const saved = await alice.put(`${ws()}/dashboards/${made.body.id}`, {
      body: {
        widgets: [
          {
            id: "w",
            type: "core/table",
            at: { x: 0, y: 0, w: 12, h: 6 },
            data: {
              rows: {
                source: {
                  visual: {
                    table: "vetsupply/products",
                    columns: ["sku", "price"],
                    sort: [{ by: "price", descending: true }],
                    limit: 2,
                  },
                },
              },
            },
          },
        ],
      },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const read = await alice.get(`${ws()}/widget-data?of=dashboard&path=${made.body.id}&widget=w`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.inputs.rows.rows.map((row: Any) => row.sku)).toEqual(["PIN-3", "BIS-1"]);
  });

  test("the assistant lists, describes, reads and counts its tables", async () => {
    const tools = await readTools(t.kernel, caller(), { id: dev, tenantId: tenant, slug: "dev" });
    const call = (name: string, input: Record<string, unknown>) => {
      const found = tools.find((one) => one.name === name);
      if (!found) throw new Error(`no ${name}`);
      return found.call(input) as Promise<Any>;
    };
    expect(JSON.stringify(await call("list_tables", { source: "vetsupply" }))).toContain(
      "products",
    );
    expect(
      JSON.stringify(await call("describe_table", { source: "vetsupply", table: "products" })),
    ).toContain("in_stock");
    const rows = await call("read_rows", { source: "vetsupply", table: "products", limit: 2 });
    expect(JSON.stringify(rows)).toContain("BIS-1");
    expect(
      JSON.stringify(await call("count_rows", { source: "vetsupply", table: "orders" })),
    ).toContain("300");
  });

  test("the assistant is told it only reads it, in the words a refused write says (#601)", async () => {
    const tools = await readTools(t.kernel, caller(), { id: dev, tenantId: tenant, slug: "dev" });
    const call = (name: string, input: Record<string, unknown>) =>
      tools.find((one) => one.name === name)?.call(input) as Promise<Any>;
    const words = "Volvel reads MySQL sources and does not write to them.";
    expect((await call("list_tables", { source: "vetsupply" })).readOnly).toBe(words);
    expect((await call("describe_table", { source: "vetsupply", table: "orders" })).readOnly).toBe(
      words,
    );
    expect(
      (await call("read_rows", { source: "vetsupply", table: "orders", limit: 1 })).readOnly,
    ).toBe(words);
    // Reached by the instance, nothing waits on a worker.
    expect(
      await tools.find((one) => one.name === "read_rows")?.waiting?.({ source: "vetsupply" }),
    ).toBeUndefined();
  });

  test("the assistant's draft of an extract says what its deploy review says: a datetime is read as UTC unless `zones:` names its zone (#601)", async () => {
    const tools = await draftTools(t.kernel, caller(), { id: dev, tenantId: tenant, slug: "dev" });
    const draft = tools.find((one) => one.name === "draft_resource");
    const body = (zones?: Record<string, string>) => ({
      extract: {
        source: "vetsupply",
        table: "orders",
        rename: { id: "order_id", updated_at: "changed_at" },
        ...(zones ? { zones } : {}),
      },
      writeMode: "merge",
      mergeKey: ["order_id"],
      incremental: { by: "changed_at" },
    });
    const summary = await draft?.describe?.({
      kind: "model",
      path: "vetsupply_orders",
      create: true,
      body: body(),
    });
    const card = (summary?.diff as Any)?.model;
    expect(card.extract).toMatchObject({ source: "vetsupply", table: "orders" });
    expect(card.problems).toEqual([]);
    expect(card.extract.notes).toContain(
      "`placed_at` is a time without a time zone: it is read as UTC. Name its zone under `extract.zones` if it is another. A zero date (0000-00-00) is read as empty.",
    );
    // Named, the line says the zone, and asks for nothing.
    const zoned = await draft?.describe?.({
      kind: "model",
      path: "vetsupply_orders",
      create: true,
      body: body({ placed_at: "Europe/Madrid" }),
    });
    expect(JSON.stringify((zoned?.diff as Any)?.model.extract.notes)).not.toContain(
      "Name its zone",
    );
  });
});

describe.skipIf(missing)("an extract of a MySQL table, on a worker", () => {
  test("reads every row first, then by watermark, each time in one snapshot", async () => {
    const first = await ran({ model: "supply_orders" });
    const read = runOf(first, "supply_orders");
    expect(read.status, JSON.stringify(read.error)).toBe("succeeded");
    expect(read.rows).toMatchObject({ given: 300, inserted: 300 });
    expect(read.snapshot).toMatchObject({ source: "vetsupply", table: "orders", rows: 300 });
    expect(read.snapshot.isolation).toBeUndefined();
    expect(read.window.watermark).toBe("2026-03-01 04:59:00+00");
    const rows = (await alice.get(`${ws()}/rows/supply_orders?limit=1000&sort=order_id`)).body
      .items;
    expect(rows).toHaveLength(300);
    // A datetime is read in the zone `zones:` names (Madrid is UTC+1 in March); a timestamp is
    // the moment MySQL keeps.
    expect(rows[0]).toMatchObject({
      order_id: 1,
      sku: "BIS-1",
      qty: 1,
      placed_at: "2026-03-01T09:00:00.000Z",
      changed_at: "2026-03-01T00:00:00.000Z",
    });

    await db.query(
      "update orders set qty = 99, updated_at = '2026-03-02 00:00:00' where id = 7; insert into orders values (301, 'PIN-3', 2, '2026-03-20 08:00:00', '2026-03-02 00:30:00'); insert into orders values (302, 'PIN-4', 2, '2026-03-20 08:00:00', '2037-01-01 00:00:00')",
    );
    const second = runOf(await ran({ model: "supply_orders" }), "supply_orders");
    expect(second.status, JSON.stringify(second.error)).toBe("succeeded");
    // From the highest kept less the lookback, included: the hour before 04:59, the change and
    // the new row.
    expect(second.window).toEqual({
      by: "changed_at",
      from: "2026-03-01 03:59:00+00",
      // The moment the read was asked for (decision 0034).
      to: expect.stringMatching(/^\d{4}-\d{2}-\d{2} .*\+00$/),
      watermark: "2026-03-02 00:30:00+00",
    });
    expect(second.snapshot.rows).toBe(63);
    expect(second.rows).toMatchObject({ given: 63, inserted: 1, updated: 1 });
  }, 120_000);

  test("the extract's editor is told which columns are times without a zone (#602)", async () => {
    const read = (await alice.get(`${ws()}/data-source-reads/vetsupply`)).body;
    const orders = read.items.find((one: Any) => one.name === "orders");
    expect(
      orders.columns.map((one: Any) => [one.name, one.sourceType, one.type, one.zone]),
    ).toEqual(
      expect.arrayContaining([
        // A datetime has no zone: one may be named. A timestamp is a moment MySQL keeps in UTC.
        ["placed_at", "datetime", "timestamp", true],
        ["updated_at", "timestamp(6)", "timestamp", false],
        ["qty", "int", "integer", false],
      ]),
    );
  });

  test("a backfill reads each slice's days alone", async () => {
    const started = await alice.post(`${ws()}/models/run`, {
      model: "supply_orders",
      range: { from: "2026-03-01", to: "2026-03-02", slice: "day" },
    });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const id = started.body.pipelineRun.id as string;
    let done: { modelRuns: Any[] } | undefined;
    for (let i = 0; i < 600 && !done; i += 1) {
      await runModelJobs(t.kernel);
      await settleModelJobs(t.kernel);
      const now = await alice.get(`${ws()}/pipeline-runs/${id}`);
      if (now.body.pipelineRun.finishedAt) done = now.body;
      else await sleep(100);
    }
    const slices = (done?.modelRuns ?? [])
      .filter((one) => one.path === "supply_orders")
      .sort((a, b) => String(a.window?.from).localeCompare(String(b.window?.from)));
    expect(slices.map((one) => [one.status, one.window.from, one.snapshot.rows])).toEqual([
      ["succeeded", "2026-03-01 00:00:00+00", 299],
      ["succeeded", "2026-03-02 00:00:00+00", 2],
    ]);
  }, 120_000);

  test("a value its column cannot hold fails the run, naming the row's key; the table keeps its rows", async () => {
    const SERIALS = manifest("model", "supply_serials", {
      extract: { source: "vetsupply", table: "serials", rename: { id: "serial_id" } },
      writeMode: "merge",
      mergeKey: ["serial_id"],
    });
    const answer = await deploy([SOURCE, ORDERS, SERIALS]);
    expect(JSON.stringify(answer)).toContain("bigint unsigned");
    const done = await ran({ model: "supply_serials" });
    const id = done.pipelineRun.id as string;
    let one: Any;
    for (let i = 0; i < 100; i += 1) {
      one = runOf((await alice.get(`${ws()}/pipeline-runs/${id}`)).body, "supply_serials");
      if (/whose/.test(one.error?.message ?? "")) break;
      await sleep(100);
    }
    expect(one.status).toBe("failed");
    expect(one.error.code).toBe("bad_value");
    expect(one.error.message).toMatch(
      /column "serial".* It is the row of vetsupply\.serials whose id 2\. Nothing was written\.$/,
    );
  }, 120_000);

  test("a column gone at the source fails the run in words that say to deploy again", async () => {
    await db.query("alter table orders rename column qty to quantity");
    try {
      const done = runOf(await ran({ model: "supply_orders" }), "supply_orders");
      expect(done.status).toBe("failed");
      expect(done.error).toMatchObject({ code: "source_changed" });
      expect(done.error.message).toMatch(/Deploy again to read its columns/);
    } finally {
      await db.query("alter table orders rename column quantity to qty");
    }
  }, 120_000);
});

describe.skipIf(missing)("a whole MySQL schema, read through a worker", () => {
  test("1,000 tables are read in parts, each a task's result can hold (#607)", async () => {
    const columns = Array.from({ length: 12 }, (_, at) => `, c${at} varchar(40)`).join("");
    const names = Array.from({ length: 1000 }, (_, at) => `wide_${String(at).padStart(4, "0")}`);
    for (let at = 0; at < names.length; at += 100) {
      await db.query(
        names
          .slice(at, at + 100)
          .map((name) => `create table ${name} (id int primary key${columns});`)
          .join("\n"),
      );
    }
    try {
      const asked = await alice.post(`${ws()}/data-source-reads/vetsupply`);
      expect(asked.status, JSON.stringify(asked.body)).toBe(202);
      let read: Any;
      for (let i = 0; i < 1200; i++) {
        read = (await alice.get(`${ws()}/data-source-reads/vetsupply`)).body;
        if (read.reading === null || read.reading.status === "failed") break;
        await sleep(100);
      }
      expect(read.reading).toBeNull();
      // Its tables are named in its database, as MySQL names them: it has no "public".
      expect(read.schema).toBe(db.database);
      const wide = read.items.filter((one: Any) => one.name.startsWith("wide_"));
      expect(wide.map((one: Any) => one.name)).toEqual(names);
      expect(wide.every((one: Any) => one.columns.length === 13 && one.key === "id")).toBe(true);
      const parts = (
        await t.db
          .selectFrom("task")
          .select(["request", "result"])
          .where("workspace_id", "=", dev)
          .where("kind", "=", "describe-source")
          .orderBy("created_at", "desc")
          .limit(8)
          .execute()
      ).filter((one) => Array.isArray((one.request as Any).tables));
      expect(parts.length).toBeGreaterThanOrEqual(5);
      for (const part of parts) {
        expect((part.request as Any).tables.length).toBeLessThanOrEqual(200);
        expect(Buffer.byteLength(JSON.stringify(part.result))).toBeLessThan(256 * 1024);
      }
    } finally {
      for (let at = 0; at < names.length; at += 100) {
        await db.query(`drop table if exists ${names.slice(at, at + 100).join(", ")}`);
      }
    }
  }, 180_000);
});

describe.skipIf(missing)("a MySQL source only workers reach (decision 0024)", () => {
  test("its Test, health and tables go through a worker of its pool that reads MySQL", async () => {
    const config = {
      host: db.host,
      port: db.port,
      database: db.database,
      user: db.readUser,
      tls: "encrypt",
    };
    const bound = await alice.put(`${ws()}/data-source-bindings/vetsupply`, {
      config,
      reach: "workers",
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(204);
    try {
      // The worker of the default pool says it reads MySQL, and is asked.
      const checked = await alice.post(`${ws()}/data-source-checks/vetsupply`, {});
      expect(checked.status, JSON.stringify(checked.body)).toBe(200);
      expect(checked.body).toMatchObject({ ok: true, problem: null });
      const task = await t.db
        .selectFrom("task")
        .select(["kind", "connector", "request"])
        .where("workspace_id", "=", dev)
        .where("kind", "=", "read-source")
        .orderBy("created_at", "desc")
        .executeTakeFirstOrThrow();
      expect(task).toMatchObject({ connector: "mysql", request: { op: "check" } });
      const listed = (await alice.get(`${ws()}/data-source-bindings`)).body.items.find(
        (one: Any) => one.path === "vetsupply",
      );
      expect(listed).toMatchObject({ connector: "mysql", reach: "workers", health: { ok: true } });

      // Its tables are as a worker read them, every one read-only.
      let tables: Any;
      for (let i = 0; i < 300; i += 1) {
        tables = (await alice.get(`${ws()}/data-source-tables/vetsupply`)).body;
        if (tables.items?.some((one: Any) => one.name === "products")) break;
        if (i === 0) await alice.post(`${ws()}/data-source-reads/vetsupply`);
        await sleep(100);
      }
      expect(tables.reach).toBe("workers");
      const products = tables.items.find((one: Any) => one.name === "products");
      expect(products.columns.map((one: Any) => [one.name, one.type])).toContainEqual([
        "in_stock",
        "boolean",
      ]);
    } finally {
      await alice.put(`${ws()}/data-source-bindings/vetsupply`, {
        config,
        password: db.readPassword,
        reach: "instance",
      });
    }
  }, 120_000);

  test("its rows, a widget's and the assistant's are read through a worker, the same JSON as the instance's (#594)", async () => {
    const config = {
      host: db.host,
      port: db.port,
      database: db.database,
      user: db.readUser,
      tls: "encrypt",
    };
    const filter = encodeURIComponent(
      JSON.stringify({ column: "name", op: "contains", value: "ñ" }),
    );
    const timed = encodeURIComponent(
      JSON.stringify({ column: "added", op: "gte", value: "2026-03-03T10:45:00.000Z" }),
    );
    const tools = await readTools(t.kernel, caller(), { id: dev, tenantId: tenant, slug: "dev" });
    const call = (name: string, input: Record<string, unknown>) =>
      tools.find((one) => one.name === name)?.call(input) as Promise<Any>;
    const answers = async () => {
      const page = await alice.get(`${ws()}/source-rows/products/vetsupply?sort=-price&limit=2`);
      expect(page.status, JSON.stringify(page.body)).toBe(200);
      const byTime = await alice.get(
        `${ws()}/source-rows/orders/vetsupply?sort=updated_at&limit=100`,
      );
      return {
        page: page.body,
        next: (
          await alice.get(
            `${ws()}/source-rows/products/vetsupply?sort=-price&limit=2&cursor=${page.body.nextCursor}`,
          )
        ).body,
        accented: (await alice.get(`${ws()}/source-rows/products/vetsupply?filter=${filter}`)).body,
        timed: (await alice.get(`${ws()}/source-rows/products/vetsupply?filter=${timed}`)).body,
        after: (
          await alice.get(
            `${ws()}/source-rows/orders/vetsupply?sort=updated_at&limit=100&cursor=${byTime.body.nextCursor}`,
          )
        ).body,
        serials: (await alice.get(`${ws()}/source-rows/serials/vetsupply`)).body,
        one: (await alice.get(`${ws()}/source-row/products/PIN-3/vetsupply`)).body,
        // Read-only either way, in the words of how it is reached (#601).
        read: withoutReadOnly(
          await call("read_rows", { source: "vetsupply", table: "products", limit: 3 }),
        ),
        counted: await call("count_rows", {
          source: "vetsupply",
          table: "orders",
          groupBy: ["placed_at:day"],
        }),
      };
    };
    const direct = await answers();
    expect(
      (await alice.put(`${ws()}/data-source-bindings/vetsupply`, { config, reach: "workers" }))
        .status,
    ).toBe(204);
    try {
      for (let i = 0; i < 300; i += 1) {
        const tables = (await alice.get(`${ws()}/data-source-tables/vetsupply`)).body;
        if (tables.items?.some((one: Any) => one.name === "serials")) break;
        if (i === 0) await alice.post(`${ws()}/data-source-reads/vetsupply`);
        await sleep(100);
      }
      expect(await answers()).toEqual(direct);
      const asked = await t.db
        .selectFrom("task")
        .select(["connector", "request"])
        .where("workspace_id", "=", dev)
        .where("kind", "=", "read-source")
        .orderBy("created_at", "desc")
        .executeTakeFirstOrThrow();
      // Compiled in MySQL's dialect, run by a worker that reads MySQL.
      expect(asked.connector).toBe("mysql");
      expect(asked.request).toMatchObject({ op: "select" });
      expect(String(asked.request.sql)).toContain("`vetsupply`".replace("vetsupply", db.database));
      // Still nothing is written to it.
      expect(
        (await alice.patch(`${ws()}/source-row/products/PIN-3/vetsupply`, { name: "Party" })).body
          .code,
      ).toBe("source_read_only");
    } finally {
      await alice.put(`${ws()}/data-source-bindings/vetsupply`, {
        config,
        password: db.readPassword,
        reach: "instance",
      });
    }
  }, 120_000);
});
