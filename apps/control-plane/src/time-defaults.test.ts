import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A timestamp column's default written with no zone means UTC. Releases before 0.15 took the zone
 * of the database server, and Postgres keeps the moment, not the text: a deploy sets it right.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tenant: string;
let dev: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = (workspace = dev) => `/tenants/${tenant}/workspaces/${workspace}`;

const bundle = (columns: Record<string, object> = {}) => {
  const visits: BundleManifest = {
    kind: "table",
    schemaVersion: 1,
    path: "visits",
    ownership: "code",
    body: {
      columns: {
        ref: { type: "text" },
        day: { type: "timestamp", default: "2026-03-04" },
        zoned: { type: "timestamp", default: "2026-03-04T03:00:00-08:00" },
        ...columns,
      },
    },
  };
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [visits],
    code: "",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
};
const stored = async (columns?: Record<string, object>) => {
  const answer = await alice.post(`${ws()}/bundles?preview=true`, bundle(columns));
  expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
  return answer.body.id as string;
};
const preview = async (columns?: Record<string, object>) =>
  (await alice.get(`${ws()}/deployment-preview?bundleId=${await stored(columns)}`)).body.summary
    .data as string[];
const deploy = async (columns?: Record<string, object>) => {
  const answer = await alice.post(`${ws()}/deployments`, { bundleId: await stored(columns) });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body.summary.data as string[];
};
/** The moments a new row gets, by adding one. */
const given = async (ref: string, workspace = dev) => {
  const made = await alice.post(`${ws(workspace)}/rows/visits`, { ref });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const [row] = made.body.items as Any[];
  return [row.day, row.zoned];
};
/** The table's name in the database, or that of one of its columns. */
const physicalOf = async (column?: string) => {
  const found = await (await t.kernel.data.forTenant(tenant)).owner
    .selectFrom("data_table")
    .innerJoin("data_column", "data_column.table_id", "data_table.id")
    .select(["data_table.physical_name as table", "data_column.physical_name as column"])
    .where("data_table.workspace_id", "=", dev)
    .where("data_column.name", "=", column ?? "ref")
    .executeTakeFirstOrThrow();
  return column ? found.column : found.table;
};
/** The default as a release before 0.15 set it, on a server in Los Angeles. */
const asBefore = async () => {
  const db = (await t.kernel.data.forTenant(tenant)).owner;
  const [table, column] = [await physicalOf(), await physicalOf("day")];
  await db.transaction().execute(async (trx) => {
    await sql`set local time zone 'America/Los_Angeles'`.execute(trx);
    await sql`alter table ${sql.id(workspaceSchema(dev), table)} alter column ${sql.id(column)} set default '2026-03-04'::timestamptz`.execute(
      trx,
    );
  });
};

const MEANT = ["2026-03-04T00:00:00.000Z", "2026-03-04T11:00:00.000Z"];
const BEFORE = ["2026-03-04T08:00:00.000Z", "2026-03-04T11:00:00.000Z"];
const LEFT =
  "Table visits: the default of column day is still 2026-03-04 08:00:00+00, because the time zone of the database server was used. The table is in use now. The next deploy sets the default to 2026-03-04 00:00:00+00.";
const SAID =
  "Table visits: the default of column day is now 2026-03-04 00:00:00+00. It was 2026-03-04 08:00:00+00, because the time zone of the database server was used. The rows that are there do not change.";

describe.each([
  ["the instance's own database", false],
  ["a database location", true],
])("with the tables in %s", (_, tablesInOwnDatabase) => {
  beforeAll(async () => {
    t = await startTestApp({ tablesInOwnDatabase });
    const role = await t.db
      .selectFrom("role")
      .select("id")
      .where("builtin", "=", true)
      .where("name", "=", "tenant_admin")
      .executeTakeFirstOrThrow();
    tenant = (await t.admin.post("/tenants", { slug: "acme", name: "acme" })).body.id;
    const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
      reason: "Setup",
      roleId: role.id,
    });
    const member = await t.admin.post(`/tenants/${tenant}/members`, {
      email: "alice@acme.example",
      name: "alice",
      password: PASSWORD,
    });
    await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: member.body.id,
      roleId: role.id,
    });
    await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
    alice = await t.signIn("alice@acme.example", PASSWORD);
    dev = (
      await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
    ).body.id;
  });
  afterAll(() => t?.stop());

  test("a deploy sets a default to what its definition means, says so, and changes no row", async () => {
    expect(await deploy()).toEqual(["Table visits created."]);
    expect(await given("new")).toEqual(MEANT);
    await asBefore();
    expect(await given("old")).toEqual(BEFORE);

    // A preview says it and takes it back.
    expect(await preview()).toEqual([SAID]);
    expect(await given("after a preview")).toEqual(BEFORE);

    expect(await deploy({ more: { type: "text" } })).toEqual([
      "Table visits: column more added.",
      SAID,
    ]);
    expect(await given("after a deploy")).toEqual(MEANT);
    const rows = (await alice.get(`${ws()}/rows/visits?limit=10`)).body.items as Any[];
    expect(Object.fromEntries(rows.map((row) => [row.ref, row.day]))).toEqual({
      new: MEANT[0],
      old: BEFORE[0],
      "after a preview": BEFORE[0],
      "after a deploy": MEANT[0],
    });

    // It is right now, so there is nothing more to say.
    expect(await preview()).toEqual(["Table visits: column more retired. Its values are kept."]);
  });

  test("two deploys at once set it once, and a table in use is left to the next deploy", async () => {
    await deploy();
    await asBefore();
    const id = await stored();
    const both = await Promise.all(
      [1, 2].map(() => alice.post(`${ws()}/deployments`, { bundleId: id })),
    );
    expect(both.map((one) => one.status)).toEqual([201, 201]);
    expect(both.flatMap((one) => one.body.summary.data)).toEqual([SAID]);
    expect(await given("after two deploys")).toEqual(MEANT);

    // A long read of the table, by someone else.
    await asBefore();
    const db = (await t.kernel.data.forTenant(tenant)).owner;
    const reading = await db.startTransaction().execute();
    try {
      await sql`select count(*) from ${sql.id(workspaceSchema(dev), await physicalOf())}`.execute(
        reading,
      );
      const began = Date.now();
      expect(await deploy()).toEqual([LEFT]);
      expect(Date.now() - began).toBeLessThan(5_000);
    } finally {
      await reading.rollback().execute();
    }
    expect(await given("after a deploy that left it")).toEqual(BEFORE);
    expect(await deploy()).toEqual([SAID]);
    expect(await given("after the next deploy")).toEqual(MEANT);
  });

  test("a default for the moment of a row is refused in a definition, and one in the catalog is left", async () => {
    const now = { at: { type: "timestamp", default: "now" } };
    const refused = await alice.post(`${ws()}/bundles?preview=true`, bundle(now));
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body.errors)).toContain("the default does not fit a timestamp");
    // As something else may have left it: the catalog and the database say the time of the row.
    await deploy();
    const db = (await t.kernel.data.forTenant(tenant)).owner;
    await db
      .updateTable("data_column")
      .set({ default_value: JSON.stringify("now") })
      .where("name", "=", "day")
      .execute();
    const column = sql`alter table ${sql.id(workspaceSchema(dev), await physicalOf())} alter column ${sql.id(await physicalOf("day"))}`;
    await sql`${column} set default now()`.execute(db);
    const { settleTimeDefaults } = await import("./kernel/data/apply.js");
    expect(await db.transaction().execute((trx) => settleTimeDefaults(trx, dev))).toEqual([]);
    const [day] = await given("the time of the row");
    expect(Date.now() - Date.parse(day)).toBeLessThan(60_000);
  });
});
