import { setTimeout as sleep } from "node:timers/promises";
import { type Kysely, type PlatformSchema, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * What carries a derived table (ADR 0013, section 8): a clone with data, an export and its import,
 * and a tenant's own database. The rows are put there by hand, since what writes them is a later
 * issue; the derived table's catalog row, its rows and its merge key's index have to arrive, and
 * a history model's every version with its partial key index (#523, decision 0020 §12).
 */

const PASSWORD = "a-good-long-password";
const PASSPHRASE = "correct horse battery staple";

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;

let a: TestApp;
let b: TestApp;
let dedicatedDb: TestDatabase;
let tenant: string;
let dev: string;
let alice: Client;
let ownTenant: string;
let ownDev: string;
let ownAlice: Client;

const orders: BundleManifest = {
  kind: "table",
  schemaVersion: 1,
  path: "orders",
  ownership: "code",
  body: { columns: { amount: { type: "number" }, region: { type: "text" } } },
};
const byRegion: BundleManifest = {
  kind: "model",
  schemaVersion: 1,
  path: "sales/by_region",
  ownership: "code",
  body: {
    sql: "select region, sum(amount) as total from orders group by region",
    writeMode: "merge",
    mergeKey: ["region"],
  },
};
// A history model's table holds every version of a key, unique only among current ones (#523).
const regionHistory: BundleManifest = {
  kind: "model",
  schemaVersion: 1,
  path: "sales/region_history",
  ownership: "code",
  body: {
    sql: "select region, sum(amount) as total from orders group by region",
    writeMode: "history",
    mergeKey: ["region"],
  },
};
const bundle = (): Bundle => {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [orders, byRegion, regionHistory],
    code: "export {};\n",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
};
const ws = (tenantId: string, id: string) => `/tenants/${tenantId}/workspaces/${id}`;

async function deploy(client: Client, tenantId: string, workspace: string) {
  const uploaded = await client.post(`${ws(tenantId, workspace)}/bundles`, bundle());
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
  const deployed = await client.post(`${ws(tenantId, workspace)}/deployments`, {
    bundleId: uploaded.body.id,
  });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
}

async function setUp(app: TestApp, slug: string, extra: Record<string, unknown> = {}) {
  const roles = Object.fromEntries(
    (
      await app.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const created = await app.admin.post("/tenants", { slug, name: slug, ...extra });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.id as string;
  const grant = await app.admin.post(`/tenants/${id}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const admin = await app.admin.post(`/tenants/${id}/members`, {
    email: `alice@${slug}.example`,
    name: "alice",
    password: PASSWORD,
  });
  await app.admin.post(`/tenants/${id}/bindings`, {
    principalType: "member",
    principalId: admin.body.id,
    roleId: roles.tenant_admin,
  });
  await app.admin.delete(`/tenants/${id}/access-grants/${grant.body.id}`);
  const client = await app.signIn(`alice@${slug}.example`, PASSWORD);
  const workspace = (
    await client.post(`/tenants/${id}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id as string;
  return { id, client, workspace };
}

/**
 * When a run wrote the rows. It is carried with them: an incremental model's next run starts from
 * the rows whose time had come when they were written (decision 0034).
 */
const WRITTEN = "2026-11-30 10:00:00+00";
async function writtenAt(app: TestApp, tenantId: string, workspace: string) {
  const row = await derivedRow(app, tenantId, workspace);
  const table = sql.table(`${workspaceSchema(workspace)}.${row.physical_name}`);
  const read = await sql<{ at: Date }>`select distinct updated_at as at from ${table}`.execute(
    await dataOf(app, tenantId),
  );
  return read.rows.map((one) => one.at.toISOString());
}

const dataOf = async (app: TestApp, tenantId: string): Promise<Kysely<PlatformSchema>> =>
  (await app.kernel.data.forTenant(tenantId)).owner;

/** The catalog row of the derived table, and the name of its physical table. */
async function derivedRow(
  app: TestApp,
  tenantId: string,
  workspace: string,
  name = "sales/by_region",
) {
  const data = await dataOf(app, tenantId);
  return data
    .selectFrom("data_table")
    .selectAll()
    .where("workspace_id", "=", workspace)
    .where("name", "=", name)
    .where("status", "=", "active")
    .executeTakeFirstOrThrow();
}

/** What the model's runner would write: rows put straight into the physical table. */
async function fill(app: TestApp, tenantId: string, workspace: string) {
  const data = await dataOf(app, tenantId);
  const row = await derivedRow(app, tenantId, workspace);
  const table = sql.table(`${workspaceSchema(workspace)}.${row.physical_name}`);
  await sql`insert into ${table} (id, updated_at, region, total) values (gen_random_uuid(), ${WRITTEN}, 'north', 10), (gen_random_uuid(), ${WRITTEN}, 'south', 20)`.execute(
    data,
  );
  // Two versions of north, one closed, and one of south.
  const history = await derivedRow(app, tenantId, workspace, "sales/region_history");
  const versions = sql.table(`${workspaceSchema(workspace)}.${history.physical_name}`);
  await sql`insert into ${versions} (id, region, total, valid_from, valid_to, is_current) values
    (gen_random_uuid(), 'north', 5, '2026-12-01', '2026-12-02', false),
    (gen_random_uuid(), 'north', 10, '2026-12-02', null, true),
    (gen_random_uuid(), 'south', 20, '2026-12-01', null, true)`.execute(data);
}

/** The versions of the history model's table, and its key's index. */
async function historyOf(app: TestApp, tenantId: string, workspace: string) {
  const data = await dataOf(app, tenantId);
  const row = await derivedRow(app, tenantId, workspace, "sales/region_history");
  const table = sql.table(`${workspaceSchema(workspace)}.${row.physical_name}`);
  const versions = await sql<{ region: string; is_current: boolean }>`
    select region, is_current from ${table} order by region, valid_from`.execute(data);
  const index = await sql<{ indexdef: string }>`
    select indexdef from pg_indexes
    where schemaname = ${workspaceSchema(workspace)} and tablename = ${row.physical_name}
      and indexname like 'ux\_%'`.execute(data);
  return {
    built: row.built_by,
    versions: versions.rows.map((one) => [one.region, one.is_current]),
    index: index.rows.map((one) => one.indexdef.replace(/^.* USING btree /, "")),
  };
}

const HISTORY_CARRIED = {
  built: "sales/region_history",
  versions: [
    ["north", false],
    ["north", true],
    ["south", true],
  ],
  index: ["(region) NULLS NOT DISTINCT WHERE is_current"],
};

async function rowsOf(app: TestApp, tenantId: string, workspace: string) {
  const data = await dataOf(app, tenantId);
  const row = await derivedRow(app, tenantId, workspace);
  const table = sql.table(`${workspaceSchema(workspace)}.${row.physical_name}`);
  const read = await sql<{
    region: string;
    total: string;
  }>`select region, total::text as total from ${table} order by region`.execute(data);
  return read.rows;
}

async function uniqueIndexes(app: TestApp, tenantId: string, workspace: string) {
  const data = await dataOf(app, tenantId);
  const row = await derivedRow(app, tenantId, workspace);
  const found = await sql<{ indexname: string; indexdef: string }>`
    select indexname, indexdef from pg_indexes
    where schemaname = ${workspaceSchema(workspace)} and tablename = ${row.physical_name}
      and indexname like 'ux\\_%'`.execute(data);
  return found.rows;
}

beforeAll(async () => {
  [a, b] = await Promise.all([startTestApp(), startTestApp()]);
  const shared = await setUp(a, "carry");
  tenant = shared.id;
  alice = shared.client;
  dev = shared.workspace;
  await deploy(alice, tenant, dev);
  await fill(a, tenant, dev);

  dedicatedDb = await createTestDatabase();
  const registered = await a.admin.put("/instance/database-locations/carry-db", {
    connectionString: dedicatedDb.connectionString,
    description: "A database of its own",
  });
  expect(registered.status, JSON.stringify(registered.body)).toBe(204);
  const own = await setUp(a, "owndb", { dataLocation: "carry-db" });
  ownTenant = own.id;
  ownAlice = own.client;
  ownDev = own.workspace;
  await deploy(ownAlice, ownTenant, ownDev);
}, 120_000);

afterAll(async () => {
  await Promise.all([a?.stop(), b?.stop()]);
  await dedicatedDb?.drop();
});

describe("a clone with data", () => {
  test("copies a derived table's rows, and does not build them again", async () => {
    const asked = await alice.post(`${ws(tenant, dev)}/clones`, {
      slug: "copy",
      name: "Copy",
      withData: true,
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    let now: Any = asked;
    for (let i = 0; i < 200; i++) {
      now = await alice.get(`/tenants/${tenant}/workspace-clones/${asked.body.id}`);
      if (now.body.status !== "running" && now.body.status !== "queued") break;
      await sleep(50);
    }
    expect(now.body.status, JSON.stringify(now.body)).toBe("succeeded");
    const copy = now.body.workspaceId as string;
    const row = await derivedRow(a, tenant, copy);
    expect(row.built_by).toBe("sales/by_region");
    expect(await rowsOf(a, tenant, copy)).toEqual([
      { region: "north", total: "10" },
      { region: "south", total: "20" },
    ]);
    expect(await writtenAt(a, tenant, copy)).toEqual(["2026-11-30T10:00:00.000Z"]);
    const indexes = await uniqueIndexes(a, tenant, copy);
    expect(indexes.length).toBe(1);
    expect(indexes[0]?.indexdef).toMatch(/UNIQUE/i);
    expect(await historyOf(a, tenant, copy)).toEqual(HISTORY_CARRIED);
    // The copy is read-only like the original.
    const refused = await alice.post(`${ws(tenant, copy)}/rows/sales/by_region`, {
      region: "east",
      total: 1,
    });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("derived_table");
  });
});

describe("an export and its import", () => {
  test("keep a derived table's builder, its rows and its merge key's index, and the table stays read-only", async () => {
    const exported = await alice.post(`/tenants/${tenant}/exports`, { passphrase: PASSPHRASE });
    expect(exported.status).toBe(200);
    const imported = await b.admin.upload(
      "/instance/tenant-imports?slug=carry-back",
      exported.bytes,
      "application/x-tar",
      { "x-export-passphrase": PASSPHRASE },
    );
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    const back = imported.body.tenant.id as string;
    const workspace = (
      await b.db
        .selectFrom("workspace")
        .select("id")
        .where("tenant_id", "=", back)
        .where("slug", "=", "dev")
        .executeTakeFirstOrThrow()
    ).id;
    expect(workspace).toBeTruthy();

    const row = await derivedRow(b, back, workspace);
    expect(row.built_by).toBe("sales/by_region");
    expect(await rowsOf(b, back, workspace)).toEqual([
      { region: "north", total: "10" },
      { region: "south", total: "20" },
    ]);
    expect(await writtenAt(b, back, workspace)).toEqual(["2026-11-30T10:00:00.000Z"]);
    expect((await uniqueIndexes(b, back, workspace)).length).toBe(1);
    // Every version comes back, and the history's key index is partial again.
    expect(await historyOf(b, back, workspace)).toEqual(HISTORY_CARRIED);

    // Passwords do not travel in an export, so the operator is let in to try a write.
    const role = await b.db
      .selectFrom("role")
      .select("id")
      .where("name", "=", "tenant_admin")
      .where("builtin", "=", true)
      .executeTakeFirstOrThrow();
    await b.admin.post(`/tenants/${back}/access-grants`, {
      reason: "Try a write",
      roleId: role.id,
    });
    const again = b.admin;
    const refused = await again.post(`${ws(back, workspace)}/rows/sales/by_region`, {
      region: "east",
      total: 1,
    });
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.code).toBe("derived_table");
  });
});

describe("a tenant's database of its own", () => {
  test("holds the derived table's builder in its own catalog, and the API says it", async () => {
    const row = await derivedRow(a, ownTenant, ownDev);
    expect(row.built_by).toBe("sales/by_region");
    expect((await uniqueIndexes(a, ownTenant, ownDev)).length).toBe(1);
    expect((await historyOf(a, ownTenant, ownDev)).index).toEqual(HISTORY_CARRIED.index);
    const described = await ownAlice.get(`${ws(ownTenant, ownDev)}/tables/sales/by_region`);
    expect(described.status, JSON.stringify(described.body)).toBe(200);
    expect(described.body.builtBy).toBe("sales/by_region");
  });
});
