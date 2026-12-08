// A worker says which databases it reads, and only such a worker is given a task that reads one
// (decision 0023 §9, #588). A worker that says nothing, as one older than 0.12, reads Postgres only.
import { randomUUID } from "node:crypto";
import { newId, sql } from "@volvel/db";
import { noSourceReaderWords } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { tenantsNeedingWorkers } from "./kernel/execution/supervisor.js";
import { noReaderFor, queueTask, sweepTasks } from "./kernel/execution/tasks.js";
import { createWorkerCredential } from "./kernel/execution/workers.js";
import { startTestApp, type TestApp } from "./testing.js";

let t: TestApp;
let tenant: string;
let workspace: string;

beforeAll(async () => {
  t = await startTestApp();
  tenant = (await t.admin.post("/tenants", { slug: "readers", name: "Readers" })).body.id;
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  await t.admin.post(`/tenants/${tenant}/access-grants`, { reason: "Setup", roleId: role.id });
  workspace = (
    await t.admin.post(`/tenants/${tenant}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "dev",
    })
  ).body.id;
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

/** A source's definition in the workspace, naming its connector as #587's will. */
async function defineSource(path: string, connector: string, pool?: string) {
  await t.db
    .insertInto("resource")
    .values({
      id: newId(),
      tenant_id: tenant,
      workspace_id: workspace,
      kind: "data_source",
      schema_version: 1,
      key: path,
      path,
      title: null,
      ownership: "code",
      basis_hash: null,
      version: 1,
      body: JSON.stringify({ connector, ...(pool ? { worker: pool } : {}) }),
      updated_at: new Date(),
    })
    .execute();
}

const describeTask = (source: string, connector?: string, pool?: string) =>
  queueTask(t.db, {
    tenantId: tenant,
    workspaceId: workspace,
    pool: pool ?? null,
    kind: "describe-source",
    subject: source,
    request: { source },
    ...(connector ? { connector } : {}),
  });

/** A claim over the route, as a worker of `token` that says `connectors`, or nothing. */
async function claim(token: string, workerId: string, connectors?: string[]) {
  const res = await t.app.inject({
    method: "POST",
    url: "/api/v1/worker/claim",
    headers: { authorization: `Bearer ${token}` },
    payload: {
      workerId,
      version: connectors ? "0.12.0" : "0.11.0",
      waitSeconds: 0,
      kinds: ["describe-source", "extract"],
      ...(connectors ? { connectors } : {}),
    },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().job as { taskId: string } | null;
}

const clear = () => t.db.deleteFrom("task").where("tenant_id", "=", tenant).execute();

describe("workers say which databases they read", () => {
  test("a task reading a source carries its connector: the one given, else its definition's", async () => {
    await defineSource("vetsupply", "mysql");
    await defineSource("clinicdb", "postgres");
    expect((await describeTask("vetsupply")).connector).toBe("mysql");
    expect((await describeTask("clinicdb")).connector).toBe("postgres");
    // A source not deployed reads as Postgres, the only connector a definition named before.
    expect((await describeTask("nowhere")).connector).toBe("postgres");
    expect((await describeTask("nowhere", "sqlserver")).connector).toBe("sqlserver");
    // A task that reads no source carries none.
    const other = await queueTask(t.db, {
      tenantId: tenant,
      workspaceId: workspace,
      kind: "describe",
      request: { entry: "x" },
    });
    expect(other.connector).toBeNull();
    await clear();
  });

  test("an older worker that says nothing is given Postgres sources only", async () => {
    const own = await createWorkerCredential(t.db, { tenantId: tenant, name: "old" });
    const older = randomUUID();
    const unread = await describeTask("ledger", "sqlserver");
    // Nothing it can read: it is given nothing, and the task waits.
    expect(await claim(own.token, older)).toBeNull();
    const postgres = await describeTask("clinicdb", "postgres");
    expect((await claim(own.token, older))?.taskId).toBe(postgres.id);
    const row = await t.db
      .selectFrom("worker")
      .select(["connectors", "version"])
      .where("id", "=", older)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ connectors: null, version: "0.11.0" });

    // The Workers page and the CLI read what it reads, and that it said nothing.
    const listed = (await t.admin.get(`/tenants/${tenant}/workers`)).body.items;
    expect(listed.find((one: { id: string }) => one.id === older)).toMatchObject({
      connectors: ["postgres"],
      connectorsSaid: false,
    });

    // Workers of the pool are online and none reads SQL Server: that is what is said.
    const words = noSourceReaderWords(null, "sqlserver");
    expect(words).toBe(
      "No worker of the default pool reads SQL Server sources. Upgrade the worker to 0.12 or later.",
    );
    expect(await noReaderFor(t.db, unread)).toBe(words);
    expect(await noReaderFor(t.db, postgres)).toBeUndefined();
    const queue = (await t.admin.get(`/tenants/${tenant}/queue`)).body.tasks;
    expect(queue).toEqual([
      expect.objectContaining({
        kind: "describe-source",
        connector: "sqlserver",
        waiting: 1,
        noReader: words,
      }),
    ]);

    // Its wait over, it fails in the same words.
    await t.db
      .updateTable("task")
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where("id", "=", unread.id)
      .execute();
    await sweepTasks(t.kernel);
    const ended = await t.db
      .selectFrom("task")
      .select(["status", "error"])
      .where("id", "=", unread.id)
      .executeTakeFirstOrThrow();
    expect(ended).toEqual({ status: "failed", error: { message: words } });
    await clear();
  });

  test("the instance starts no worker of its own for a read its workers cannot do", async () => {
    await t.db
      .updateTable("tenant")
      .set({ managed_workers: true })
      .where("id", "=", tenant)
      .execute();
    const needing = async () =>
      (await tenantsNeedingWorkers(t.kernel)).some((one) => one.tenant_id === tenant);
    // A kind of database a later release reads: the instance's own worker has no reader for it.
    await describeTask("ledger", "oracle");
    expect(await needing()).toBe(false);
    await describeTask("clinicdb", "postgres");
    expect(await needing()).toBe(true);
    await clear();
  });

  test("a worker that names a connector is given its tasks, and only its own pool's", async () => {
    const own = await createWorkerCredential(t.db, { tenantId: tenant, name: "new" });
    const clinic = await createWorkerCredential(t.db, {
      tenantId: tenant,
      name: "clinic",
      pool: "clinic",
    });
    const reader = randomUUID();
    const mysql = await describeTask("vetsupply", "mysql");
    const sqlserver = await describeTask("ledger", "sqlserver");
    const inClinic = await describeTask("ledger", "sqlserver", "clinic");
    // It reads MySQL and Postgres: the MySQL task is its, the SQL Server one is not.
    expect((await claim(own.token, reader, ["postgres", "mysql"]))?.taskId).toBe(mysql.id);
    expect(await claim(own.token, reader, ["postgres", "mysql"])).toBeNull();
    const row = await t.db
      .selectFrom("worker")
      .select("connectors")
      .where("id", "=", reader)
      .executeTakeFirstOrThrow();
    expect(row.connectors).toEqual(["mysql", "postgres"]);
    const listed = (await t.admin.get(`/tenants/${tenant}/workers`)).body.items;
    expect(listed.find((one: { id: string }) => one.id === reader)).toMatchObject({
      connectors: ["mysql", "postgres"],
      connectorsSaid: true,
    });

    // The pool "clinic" has a worker that reads Postgres only: its words name the pool.
    const old = randomUUID();
    expect(await claim(clinic.token, old)).toBeNull();
    expect(await noReaderFor(t.db, inClinic)).toBe(
      'No worker of the pool "clinic" reads SQL Server sources. Upgrade the worker to 0.12 or later.',
    );
    // Once one of the pool reads SQL Server, it takes it, and nothing is said.
    expect((await claim(clinic.token, randomUUID(), ["postgres", "sqlserver"]))?.taskId).toBe(
      inClinic.id,
    );
    expect(await noReaderFor(t.db, sqlserver)).toBe(
      "No worker of the default pool reads SQL Server sources. Upgrade the worker to 0.12 or later.",
    );
    // With no worker of the pool online, the task waits as any does: no words of a connector.
    await sql`update worker set last_seen_at = now() - interval '1 hour' where tenant_id = ${tenant}`.execute(
      t.db,
    );
    expect(await noReaderFor(t.db, sqlserver)).toBeUndefined();
    await clear();
  });
});
