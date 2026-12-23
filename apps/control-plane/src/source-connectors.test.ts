import { setTimeout as sleep } from "node:timers/promises";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ROW_DIALECTS } from "./kernel/data/dialect.js";
import { DESCRIBE_WAIT_MS, describeWait } from "./kernel/data/source-descriptions.js";
import { servedSource, sourceSecrets } from "./kernel/data/sources.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A data source says which database it is (decision 0023, #587): the binding is checked against its
 * connector's own settings and stores the connector with its port written out; a binding whose
 * definition now declares another kind is not used until it is set up again; a kind this instance
 * has no dialect for says so (409), never a connection of another engine to its address. MySQL
 * (#590) and SQL Server (#591) are read.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tenant: string;
let dev: string;
let prod: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;

const source = (path: string, connector: string): BundleManifest => ({
  kind: "data_source",
  schemaVersion: 1,
  path,
  ownership: "code",
  body: { connector },
});

async function deploy(workspace: string, manifests: BundleManifest[]) {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "",
  };
  const stored = await alice.post(`${ws(workspace)}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  return alice.post(`${ws(workspace)}/deployments`, { bundleId: stored.body.id });
}

const binding = (workspace: string, path: string) =>
  t.db
    .selectFrom("data_source_binding")
    .select(["connector", "config", "credential"])
    .where("workspace_id", "=", workspace)
    .where("path", "=", path)
    .executeTakeFirstOrThrow();

const listed = async (workspace: string, path: string) =>
  ((await alice.get(`${ws(workspace)}/data-source-bindings`)).body.items as Any[]).find(
    (one) => one.path === path,
  );

const MYSQL = { host: "vetsupply.example.com", database: "shop", user: "reader" };
const SQLSERVER = {
  host: "ledger.example.com",
  database: "ledger",
  signIn: { kind: "sql-login", user: "reader" },
};

beforeAll(async () => {
  // No worker runs here: a deploy that asks one to read a source waits a moment, not 30 seconds.
  describeWait.ms = 200;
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
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  prod = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "production",
    })
  ).body.id;
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main-dev",
      name: "Dev",
      type: "dev",
      linkedWorkspaceId: prod,
    })
  ).body.id;
  const deployed = await deploy(dev, [
    source("vetsupply", "mysql"),
    source("ledger", "sqlserver"),
    source("records", "postgres"),
  ]);
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
}, 60_000);

afterAll(async () => {
  describeWait.ms = DESCRIBE_WAIT_MS;
  await t.stop();
});

describe("a binding is checked against its connector", () => {
  test("MySQL: no schema, its own TLS setting, port 3306 written out", async () => {
    const withSchema = await alice.put(`${ws(dev)}/data-source-bindings/vetsupply`, {
      config: { ...MYSQL, schema: "public" },
      password: "mysql-secret",
    });
    expect(withSchema.status).toBe(400);
    expect(JSON.stringify(withSchema.body)).toContain(
      "must NOT have additional properties (schema)",
    );
    const plain = await alice.put(`${ws(dev)}/data-source-bindings/vetsupply`, {
      config: { ...MYSQL, tls: "off" },
    });
    expect(plain.status).toBe(400);
    expect(JSON.stringify(plain.body)).toContain('must be one of \\"verify\\", \\"encrypt\\"');

    const bound = await alice.put(`${ws(dev)}/data-source-bindings/vetsupply`, {
      config: MYSQL,
      password: "mysql-secret",
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(204);
    expect(await binding(dev, "vetsupply")).toMatchObject({
      connector: "mysql",
      config: { ...MYSQL, port: 3306 },
    });
    expect(await listed(dev, "vetsupply")).toMatchObject({
      bound: true,
      connector: "mysql",
      declaredConnector: "mysql",
      setUpAgain: null,
      hasPassword: true,
    });
  });

  test("SQL Server: a SQL login in signIn, no instance name, port 1433 written out", async () => {
    const asPostgres = await alice.put(`${ws(dev)}/data-source-bindings/ledger`, {
      config: { host: "ledger.example.com", database: "ledger", user: "reader" },
    });
    expect(asPostgres.status).toBe(400);
    const named = await alice.put(`${ws(dev)}/data-source-bindings/ledger`, {
      config: { ...SQLSERVER, instance: "SQLEXPRESS" },
    });
    expect(named.status).toBe(400);
    const bound = await alice.put(`${ws(dev)}/data-source-bindings/ledger`, {
      config: SQLSERVER,
      password: "sqlserver-secret",
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(204);
    expect(await binding(dev, "ledger")).toMatchObject({
      connector: "sqlserver",
      config: { ...SQLSERVER, port: 1433 },
    });
  });

  test("Postgres: as before, with its port written out", async () => {
    const bound = await alice.put(`${ws(dev)}/data-source-bindings/records`, {
      config: { host: "records.example.com", database: "old", user: "reader", ssl: true },
      password: "pg-secret",
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(204);
    expect(await binding(dev, "records")).toMatchObject({
      connector: "postgres",
      config: { host: "records.example.com", port: 5432, database: "old", ssl: true },
    });
    // Writing out the default port is not another address: the password stays.
    await alice.put(`${ws(dev)}/data-source-bindings/records`, {
      config: {
        host: "records.example.com",
        port: 5432,
        database: "old",
        user: "reader",
        ssl: true,
      },
    });
    expect((await listed(dev, "records")).hasPassword).toBe(true);
  });

  test("a connector that is not one of the three is refused", async () => {
    const oracle = await alice.put(`${ws(dev)}/data-source-bindings/records`, {
      connector: "oracle",
      config: MYSQL,
    });
    expect(oracle.status).toBe(400);
  });

  test("a weaker TLS setting drops the stored password, a stronger one keeps it", async () => {
    await alice.put(`${ws(dev)}/data-source-bindings/vetsupply`, {
      config: { ...MYSQL, tls: "encrypt" },
    });
    expect((await listed(dev, "vetsupply")).hasPassword).toBe(false);
    await alice.put(`${ws(dev)}/data-source-bindings/vetsupply`, {
      config: { ...MYSQL, tls: "encrypt" },
      password: "mysql-secret",
    });
    await alice.put(`${ws(dev)}/data-source-bindings/vetsupply`, { config: MYSQL });
    expect((await listed(dev, "vetsupply")).hasPassword).toBe(true);
  });
});

describe("an engine this instance has no dialect for", () => {
  test("Test, the table list and rows say so, and never reach the address", async () => {
    // Every engine is read in this version: one taken away stands for one it does not read.
    const sqlserver = ROW_DIALECTS.sqlserver;
    delete ROW_DIALECTS.sqlserver;
    try {
      const checked = await alice.post(`${ws(dev)}/data-source-checks/ledger`, {});
      expect(checked.status).toBe(200);
      expect(checked.body).toMatchObject({
        ok: false,
        problem:
          'This version of Volvel does not read SQL Server data sources. "ledger" is set up, and is read once the instance is updated to a version that reads SQL Server.',
      });
      const tables = await alice.get(`${ws(dev)}/data-source-tables/ledger`);
      expect(tables.status).toBe(409);
      // One code for "this version cannot read this kind", whether a binding or a table is asked.
      expect(tables.body).toMatchObject({
        code: "source_unsupported",
        detail: expect.stringContaining("does not read SQL Server data sources"),
      });
      const rows = await alice.get(`${ws(dev)}/source-rows/visits/ledger`);
      expect(rows.status).toBe(409);
    } finally {
      if (sqlserver) ROW_DIALECTS.sqlserver = sqlserver;
    }
  });

  test("MySQL and SQL Server are read: Test reaches for the address, and says what it found", async () => {
    for (const path of ["vetsupply", "ledger"]) {
      const checked = await alice.post(`${ws(dev)}/data-source-checks/${path}`, {});
      expect(checked.status).toBe(200);
      expect(checked.body.ok).toBe(false);
      expect(checked.body.problem).not.toMatch(/does not read/);
    }
  });

  test("a worker is served each one in its own shape, its secret where it goes", async () => {
    const at = { tenantId: tenant, workspaceId: dev };
    const mysql = await servedSource(t.kernel, t.db, { ...at, path: "vetsupply" });
    expect(mysql).toEqual({
      connector: "mysql",
      host: "vetsupply.example.com",
      port: 3306,
      database: "shop",
      user: "reader",
      tls: "verify",
      password: "mysql-secret",
    });
    const sqlserver = await servedSource(t.kernel, t.db, { ...at, path: "ledger" });
    expect(sqlserver).toEqual({
      connector: "sqlserver",
      host: "ledger.example.com",
      port: 1433,
      database: "ledger",
      schema: "dbo",
      tls: "verify",
      signIn: { kind: "sql-login", user: "reader", password: "sqlserver-secret" },
    });
    expect(await sourceSecrets(t.kernel, t.db, { ...at, path: "ledger" })).toEqual([
      "sqlserver-secret",
    ]);
    const postgres = await servedSource(t.kernel, t.db, { ...at, path: "records" });
    expect(postgres).toEqual({
      connector: "postgres",
      host: "records.example.com",
      port: 5432,
      database: "old",
      user: "reader",
      schema: "public",
      ssl: true,
      password: "pg-secret",
    });
  });
});

describe("a definition that changes its connector", () => {
  test("in dev: deploys with a warning, and its binding is set up again before it is used", async () => {
    const changed = await deploy(dev, [
      source("vetsupply", "postgres"),
      source("ledger", "sqlserver"),
      source("records", "postgres"),
    ]);
    expect(changed.status, JSON.stringify(changed.body)).toBe(201);
    expect(changed.body.summary.warnings).toContainEqual({
      path: "/sources/vetsupply",
      message:
        'the data source "vetsupply" is set up here for MySQL, and this bundle declares it as PostgreSQL: set it up again, for PostgreSQL',
      notSetUp: true,
    });
    const words =
      'The data source "vetsupply" was set up here for MySQL, and is now declared as a PostgreSQL database. Set it up again under Data sources: nothing is sent to it until then.';
    expect(await listed(dev, "vetsupply")).toMatchObject({
      connector: "mysql",
      declaredConnector: "postgres",
      setUpAgain: words,
    });
    // Not used: no MySQL settings go to a Postgres reader, here or on a worker.
    const tables = await alice.get(`${ws(dev)}/data-source-tables/vetsupply`);
    expect(tables.status).toBe(409);
    expect(tables.body).toMatchObject({ code: "source_set_up_again", detail: words });
    await expect(
      servedSource(t.kernel, t.db, { tenantId: tenant, workspaceId: dev, path: "vetsupply" }),
    ).rejects.toMatchObject({ statusCode: 409, problemCode: "source_set_up_again" });

    // Set up again for what it now is: the password given for MySQL is not kept for it.
    const again = await alice.put(`${ws(dev)}/data-source-bindings/vetsupply`, {
      config: { host: "vetsupply.example.com", database: "shop", user: "reader" },
    });
    expect(again.status, JSON.stringify(again.body)).toBe(204);
    expect(await listed(dev, "vetsupply")).toMatchObject({
      connector: "postgres",
      setUpAgain: null,
      hasPassword: false,
    });
  });

  test("a promotion to a workspace that bound it as another kind is refused in words", async () => {
    const bound = await alice.put(`${ws(prod)}/data-source-bindings/ledger`, {
      connector: "postgres",
      config: { host: "ledger.example.com", database: "ledger", user: "reader" },
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(204);
    for (const path of ["vetsupply", "records"]) {
      await alice.put(`${ws(prod)}/data-source-bindings/${path}`, {
        config: { host: "h.example.com", database: "d", user: "u" },
      });
    }
    const promoted = await alice.post(`${ws(dev)}/promotions`);
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(409);
    expect(promoted.body).toMatchObject({
      code: "bindings_invalid",
      errors: [
        {
          path: "/sources/ledger",
          message:
            'the data source "ledger" is set up here for PostgreSQL, and this bundle declares it as SQL Server: set it up again, for SQL Server',
        },
      ],
    });
    // Set up for SQL Server ahead of the promotion, it goes through.
    await alice.put(`${ws(prod)}/data-source-bindings/ledger`, {
      connector: "sqlserver",
      config: SQLSERVER,
    });
    const again = await alice.post(`${ws(dev)}/promotions`);
    expect(again.status, JSON.stringify(again.body)).toBe(201);
  });
});

describe("a clone carries each binding's connector", () => {
  test("with its bindings copied", async () => {
    const asked = await alice.post(`${ws(dev)}/clones`, {
      slug: "dev-copy",
      name: "Dev copy",
      safe: false,
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    let done: Any;
    for (let i = 0; i < 200; i++) {
      done = (await alice.get(`/tenants/${tenant}/workspace-clones/${asked.body.id}`)).body;
      if (done.status !== "running" && done.status !== "queued") break;
      await sleep(50);
    }
    expect(done.status, JSON.stringify(done)).toBe("succeeded");
    expect(await binding(done.workspaceId, "ledger")).toMatchObject({
      connector: "sqlserver",
      config: { ...SQLSERVER, port: 1433 },
    });
  });
});
