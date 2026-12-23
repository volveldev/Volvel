// A data source only workers reach (decision 0024, #593): its binding says so and names a pool;
// nothing on the control plane connects to it; Test and health are `read-source` tasks on a worker
// of that pool, answered at once when none is online; its tables are what a worker last read;
// every write is refused; a lease opens to a worker only its own pool's sources.
import { randomUUID } from "node:crypto";
import { newId } from "@volvel/db";
import { bundleDigest } from "@volvel/manifest";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { checkDueSources } from "./kernel/data/health.js";
import {
  EDITOR_READ_WAIT_MS,
  editorReadWait,
  poolOf,
  poolSaid,
} from "./kernel/data/source-descriptions.js";
import { checkDueWorkerSources, noWorkerOnlineWords } from "./kernel/data/source-reach.js";
import { openSource, sourceReach } from "./kernel/data/sources.js";
import { queueTask, sweepTasks } from "./kernel/execution/tasks.js";
import { createWorkerCredential } from "./kernel/execution/workers.js";
import { startTestApp, type TestApp } from "./testing.js";

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;

let t: TestApp;
let tenant: string;
let workspace: string;
let other: string;
const ws = (id = workspace) => `/tenants/${tenant}/workspaces/${id}`;

// An address nothing answers at: a connection to it would hang, so a read that returns at once
// did not try one.
const CLINIC = { host: "10.255.255.1", port: 1433, database: "clinic", user: "reader" };
const LAB = { host: "10.255.255.2", port: 5432, database: "lab", user: "reader" };

beforeAll(async () => {
  t = await startTestApp();
  tenant = (await t.admin.post("/tenants", { slug: "clinics", name: "Clinics" })).body.id;
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  await t.admin.post(`/tenants/${tenant}/access-grants`, { reason: "Setup", roleId: role.id });
  const made = (slug: string) =>
    t.admin.post(`/tenants/${tenant}/workspaces`, { slug, name: slug, type: "dev" });
  workspace = (await made("main")).body.id;
  other = (await made("office")).body.id;
  await defineSource(workspace, "old-records", "lab");
  await defineSource(workspace, "lab-results");
  await defineSource(other, "old-records", "lab");
}, 60_000);

afterAll(async () => {
  editorReadWait.ms = EDITOR_READ_WAIT_MS;
  await t?.stop();
});

afterEach(async () => {
  editorReadWait.ms = EDITOR_READ_WAIT_MS;
  await t.db.deleteFrom("task").where("tenant_id", "=", tenant).execute();
});

/** A source's definition in a workspace, naming the pool its `worker:` names. */
async function defineSource(id: string, path: string, pool?: string) {
  await t.db
    .insertInto("resource")
    .values({
      id: newId(),
      tenant_id: tenant,
      workspace_id: id,
      kind: "data_source",
      schema_version: 1,
      key: path,
      path,
      title: null,
      ownership: "code",
      basis_hash: null,
      version: 1,
      body: JSON.stringify({ connector: "postgres", ...(pool ? { worker: pool } : {}) }),
      updated_at: new Date(),
    })
    .execute();
}

const bind = (path: string, body: Record<string, unknown>, id = workspace) =>
  t.admin.put(`${ws(id)}/data-source-bindings/${path}`, body);

const listed = async (path: string, id = workspace): Promise<Any> =>
  ((await t.admin.get(`${ws(id)}/data-source-bindings`)).body.items as Any[]).find(
    (one) => one.path === path,
  );

/** A worker of `pool`, which claims over the route as a worker does. */
async function workerOf(pool: string | null) {
  const credential = await createWorkerCredential(t.db, {
    tenantId: tenant,
    name: `worker of ${pool ?? "default"}`,
    ...(pool ? { pool } : {}),
  });
  const id = randomUUID();
  const call = (method: "GET" | "POST", url: string, payload?: unknown) =>
    t.app.inject({
      method,
      url: `/api/v1/worker${url}`,
      headers: { authorization: `Bearer ${credential.token}` },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  const claim = async () => {
    const res = await call("POST", "/claim", {
      workerId: id,
      version: "0.12.0",
      waitSeconds: 0,
      kinds: ["read-source", "describe-source", "test-connection"],
      connectors: ["postgres"],
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().job as Any;
  };
  return { id, call, claim };
}

/** Claims until a job comes, for at most `ms`. */
async function claimed(worker: Awaited<ReturnType<typeof workerOf>>, ms = 5000): Promise<Any> {
  const until = Date.now() + ms;
  for (;;) {
    const job = await worker.claim();
    if (job || Date.now() > until) return job;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const checks = (path: string) =>
  t.db
    .selectFrom("health_check")
    .selectAll()
    .where("workspace_id", "=", workspace)
    .where("path", "=", path)
    .executeTakeFirst();

describe("the binding says a source is reached only by workers", () => {
  test("it stores reach and pool, says so, and refuses a pool that is not one", async () => {
    expect((await bind("old-records", { config: CLINIC, pool: "default" })).status).toBe(400);
    expect((await bind("old-records", { config: CLINIC, pool: "Clinic One" })).status).toBe(400);
    const made = await bind("old-records", {
      config: CLINIC,
      password: "clinic-secret",
      reach: "workers",
      pool: "clinic",
    });
    expect(made.status, JSON.stringify(made.body)).toBe(204);
    const row = await listed("old-records");
    expect(row).toMatchObject({
      reach: "workers",
      pool: "clinic",
      readBy: { pool: "clinic", by: "binding" },
      workers: { online: false, lastSeenAt: null },
    });
    // Turned on, its tables are asked of a worker of its pool, the whole schema.
    const asked = await t.db
      .selectFrom("task")
      .selectAll()
      .where("workspace_id", "=", workspace)
      .where("kind", "=", "describe-source")
      .execute();
    expect(asked).toEqual([
      expect.objectContaining({ pool: "clinic", subject: "old-records", connector: "postgres" }),
    ]);
    expect(asked[0]?.request).toMatchObject({ source: "old-records", list: {}, asked: "person" });
    // Bound again without saying: it stays as it is, and nothing is asked again.
    expect((await bind("old-records", { config: CLINIC })).status).toBe(204);
    expect(await listed("old-records")).toMatchObject({ reach: "workers", pool: "clinic" });
    expect(
      await t.db.selectFrom("task").select("id").where("tenant_id", "=", tenant).execute(),
    ).toHaveLength(1);
    // Audited with who reaches it, never the password.
    const audit = await t.db
      .selectFrom("audit_entry")
      .select("details")
      .where("tenant_id", "=", tenant)
      .where("action", "=", "data_source.bound")
      .executeTakeFirstOrThrow();
    expect(audit.details).toMatchObject({ reach: "workers", pool: "clinic" });
    expect(JSON.stringify(audit.details)).not.toContain("clinic-secret");
  });

  test("nothing on the control plane opens it: no pool, no select 1, no catalog", async () => {
    await expect(
      openSource(t.kernel, t.db, tenant, workspace, "old-records"),
    ).rejects.toMatchObject({
      statusCode: 409,
      problemCode: "source_reached_by_workers",
      message:
        '"old-records" is reached only through a worker of the "clinic" pool: Volvel does not connect to it itself.',
    });
    // The scheduled check of sources Volvel reaches leaves it alone.
    await checkDueSources(t.kernel);
    expect(await checks("old-records")).toBeUndefined();
    // Its tables are what a worker last read: none yet, said with no time, and answered at once.
    const started = Date.now();
    const tables = await t.admin.get(`${ws()}/data-source-tables/old-records`);
    expect(tables.status, JSON.stringify(tables.body)).toBe(200);
    expect(tables.body).toEqual({ reach: "workers", pool: "clinic", describedAt: null, items: [] });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("the pool is the binding's, then the definition's worker:, then the default", async () => {
    expect(await poolOf(t.db, workspace, "old-records")).toBe("clinic");
    expect(await poolSaid(t.db, workspace, "old-records")).toEqual({
      pool: "clinic",
      by: "binding",
      declared: "lab",
    });
    // Another workspace binds it without a pool: its definition's.
    expect((await bind("old-records", { config: LAB }, other)).status).toBe(204);
    expect(await poolSaid(t.db, other, "old-records")).toMatchObject({
      pool: "lab",
      by: "definition",
    });
    expect(await poolSaid(t.db, workspace, "lab-results")).toMatchObject({
      pool: null,
      by: "default",
    });
    expect(await poolOf(t.db, workspace, "nowhere")).toBeNull();
  });

  test("a worker host's lease opens to a worker only its own pool's sources", async () => {
    // `lab-results` is read by the default pool, `old-records` by `clinic` here, by `lab` there.
    expect((await bind("lab-results", { config: { ...LAB, host: "10.255.255.3" } })).status).toBe(
      204,
    );
    expect(await sourceReach(t.db, tenant, null)).toEqual([{ host: "10.255.255.3", port: 5432 }]);
    expect(await sourceReach(t.db, tenant, "clinic")).toEqual([
      { host: "10.255.255.1", port: 1433 },
    ]);
    expect(await sourceReach(t.db, tenant, "lab")).toEqual([{ host: "10.255.255.2", port: 5432 }]);
    expect(await sourceReach(t.db, tenant, "elsewhere")).toEqual([]);
  });

  test("the Workers page lists, for each pool, the sources it reads, by workspace (#600)", async () => {
    const pools: Any[] = (await t.admin.get(`/tenants/${tenant}/worker-pools`)).body.items;
    const of = (name: string | null) => pools.find((one) => one.name === name)?.sources;
    // `clinic` and `lab` are made by no one: named by a source, they are shown, and said so.
    expect(of("clinic")).toEqual([
      { workspaceId: workspace, workspace: "main", path: "old-records", reach: "workers" },
    ]);
    expect(pools.find((one) => one.name === "clinic")).toMatchObject({
      id: null,
      description: "Named by a data source, and not made as a pool yet.",
    });
    expect(of("lab")).toEqual([
      { workspaceId: other, workspace: "office", path: "old-records", reach: "instance" },
    ]);
    expect(of(null)).toEqual([
      { workspaceId: workspace, workspace: "main", path: "lab-results", reach: "instance" },
    ]);
  });
});

describe("Test goes through a worker of the pool", () => {
  test("with no worker of the pool online, it says so at once and names the pool", async () => {
    const started = Date.now();
    const res = await t.admin.post(`${ws()}/data-source-checks/old-records`, {});
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      code: "no_worker",
      detail: noWorkerOnlineWords("old-records", "clinic", null),
    });
    expect(res.body.detail).toContain('No worker of the "clinic" pool is online');
    expect(res.body.detail).not.toContain("cannot connect");
    expect(Date.now() - started).toBeLessThan(2000);
    // No task was queued for nobody.
    const queued = await t.db
      .selectFrom("task")
      .select("id")
      .where("tenant_id", "=", tenant)
      .where("kind", "=", "read-source")
      .execute();
    expect(queued).toEqual([]);
    // The list says when one was last seen: never.
    expect((await listed("old-records")).workers).toEqual({
      online: false,
      lastSeenAt: null,
      count: 0,
      managed: false,
    });
  });

  test("a worker of the pool answers it, in the words a direct Test gives; another pool's is not asked", async () => {
    const lab = await workerOf("lab");
    const clinic = await workerOf("clinic");
    // Seen now: both pools are online.
    expect(await lab.claim()).toBeNull();
    expect(await clinic.claim()).toBeNull();
    // One worker of its pool, counted: the lab's is another pool's.
    expect((await listed("old-records")).workers).toMatchObject({ online: true, count: 1 });

    const asked = t.admin.post(`${ws()}/data-source-checks/old-records`, {});
    const job = await claimed(clinic);
    expect(job).toMatchObject({
      kind: "read-source",
      request: { op: "check", source: "old-records" },
      timeoutSeconds: 30,
    });
    // The lab's worker is not given the clinic's read.
    expect(await lab.claim()).toBeNull();
    // The worker is given the source for this task, and that is audited with its op.
    const served = await clinic.call("GET", `/tasks/${job.taskId}/source`);
    expect(served.statusCode, served.body).toBe(200);
    expect(served.json()).toMatchObject({ connector: "postgres", host: "10.255.255.1" });
    const done = await clinic.call("POST", `/tasks/${job.taskId}/complete`, {
      result: { ok: false, problem: 'The data source "old-records" refused: no such login.' },
    });
    expect(done.statusCode, done.body).toBe(204);
    const answer = await asked;
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body).toMatchObject({
      ok: false,
      problem: 'The data source "old-records" refused: no such login.',
      latencyMs: null,
    });
    expect(await checks("old-records")).toMatchObject({ ok: false, state: "failing" });
    const audit = await t.db
      .selectFrom("audit_entry")
      .select(["action", "details"])
      .where("tenant_id", "=", tenant)
      .where("action", "in", ["data_source.served", "data_source.checked"])
      .execute();
    expect(audit).toContainEqual({
      action: "data_source.served",
      details: expect.objectContaining({ kind: "read-source", op: "check", taskId: job.taskId }),
    });
    expect(audit).toContainEqual({
      action: "data_source.checked",
      details: { path: "old-records", ok: false },
    });

    // Reached: kept as it is.
    const again = t.admin.post(`${ws()}/data-source-checks/old-records`, {});
    const next = await claimed(clinic);
    await clinic.call("POST", `/tasks/${next.taskId}/complete`, {
      result: { ok: true, latencyMs: 12 },
    });
    expect((await again).body).toMatchObject({ ok: true, problem: null, latencyMs: 12 });
    expect((await listed("old-records")).health).toMatchObject({
      ok: true,
      state: "ok",
      latencyMs: 12,
    });
  });

  test("a worker of the pool online that does not take it: given up after the wait, said as no worker", async () => {
    await (await workerOf("clinic")).claim();
    editorReadWait.ms = 300;
    const res = await t.admin.post(`${ws()}/data-source-checks/old-records`, {});
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("no_worker");
    expect(res.body.detail).toContain('No worker of the "clinic" pool answered');
    const task = await t.db
      .selectFrom("task")
      .selectAll()
      .where("tenant_id", "=", tenant)
      .where("kind", "=", "read-source")
      .executeTakeFirstOrThrow();
    expect(task.status).toBe("failed");
    // Not checked is not failing: what the check before found is kept beside it.
    expect(await checks("old-records")).toMatchObject({ state: "unknown", ok: true });
    expect((await listed("old-records")).health).toMatchObject({ state: "unknown", ok: true });
  });
});

describe("health is a task, queued only while the pool is online", () => {
  test("no worker online: nothing is queued; online: one check, and they never pile up", async () => {
    await t.db.deleteFrom("health_check").where("workspace_id", "=", workspace).execute();
    await t.db
      .updateTable("worker")
      .set({ last_seen_at: new Date(Date.now() - 5 * 60_000) })
      .where("tenant_id", "=", tenant)
      .execute();
    expect(await checkDueWorkerSources(t.kernel, 10 * 60_000)).toBe(0);
    await (await workerOf("clinic")).claim();
    expect(await checkDueWorkerSources(t.kernel, 10 * 60_000)).toBe(1);
    expect(await checkDueWorkerSources(t.kernel, 10 * 60_000)).toBe(0);
    const queued = await t.db
      .selectFrom("task")
      .selectAll()
      .where("tenant_id", "=", tenant)
      .where("kind", "=", "read-source")
      .executeTakeFirstOrThrow();
    expect(queued).toMatchObject({
      pool: "clinic",
      request: { op: "check", source: "old-records" },
    });
    // It waits two minutes for a worker, as a connection's Test does.
    const waits = (queued as Any).expires_at.getTime() - queued.created_at.getTime();
    expect(waits).toBeGreaterThan(110_000);
    // Not taken in time: not checked, not failing.
    await t.db
      .updateTable("task")
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where("id", "=", queued.id)
      .execute();
    await sweepTasks(t.kernel);
    expect(await checks("old-records")).toMatchObject({ state: "unknown" });
  });
});

describe("its tables are what a worker last read, and nothing writes to it", () => {
  test("the tables are read-only, with when they were read", async () => {
    const at2 = new Date(Date.now() - 5 * 60_000);
    await t.db
      .insertInto("data_source_description")
      .values({
        tenant_id: tenant,
        workspace_id: workspace,
        source: "old-records",
        table_name: "visits",
        description: JSON.stringify({
          name: "visits",
          key: "id",
          columns: [
            { name: "id", type: "int8", typtype: "b", category: "N", nullable: false },
            { name: "note", type: "text", typtype: "b", category: "S", nullable: true },
          ],
        }),
        described_at: at2,
        task_id: null,
      })
      .execute();
    const tables = await t.admin.get(`${ws()}/data-source-tables/old-records`);
    expect(tables.body).toEqual({
      reach: "workers",
      pool: "clinic",
      describedAt: at2.toISOString(),
      items: [
        {
          name: "visits",
          key: "id",
          writes: { insert: false, update: false, delete: false },
          readOnly: "Reached only through a worker: read-only.",
          columns: [
            { name: "id", type: "integer", required: true, hasDefault: false, writable: false },
            { name: "note", type: "text", required: false, hasDefault: false, writable: false },
          ],
          // Read by a worker older than 0.12.2, which says no count: none, not a zero (#672).
          changes: null,
          suggestion: {
            copy: "whole",
            reason: "No column says when a row changed, so each run copies the whole table.",
          },
        },
      ],
    });
  });

  test("each table says about how many rows it held at the worker's read, and how to copy it (#672)", async () => {
    const at3 = new Date(Date.now() - 60_000);
    const described = (name: string, more: Record<string, unknown>) => ({
      tenant_id: tenant,
      workspace_id: workspace,
      source: "old-records",
      table_name: name,
      description: JSON.stringify({
        name,
        key: "visit_no",
        columns: [
          { name: "visit_no", type: "int4", typtype: "b", category: "N", nullable: false },
          { name: "updated_at", type: "timestamp", typtype: "b", category: "D", nullable: false },
        ],
        ...more,
      }),
      described_at: at3,
      task_id: null,
    });
    await t.db
      .insertInto("data_source_description")
      .values([described("visit", { rows: 3207 }), described("unread", { rows: null })])
      .execute();
    try {
      const items = (await t.admin.get(`${ws()}/data-source-tables/old-records`)).body.items;
      const visit = items.find((one: Any) => one.name === "visit");
      expect(visit).toMatchObject({
        rows: { estimate: 3207, exact: false },
        changes: { column: "updated_at", type: "timestamp", zone: true },
        suggestion: { copy: "changed", by: "updated_at", key: ["visit_no"], nameZone: true },
      });
      // A table the catalog had no figure for: null, said as not counted yet.
      expect(items.find((one: Any) => one.name === "unread").rows).toBeNull();
      // The editor's list and the schema history say the same.
      const read = (await t.admin.get(`${ws()}/data-source-reads/old-records`)).body.items;
      expect(read.find((one: Any) => one.name === "visit")).toMatchObject({
        rows: { estimate: 3207, exact: false },
        suggestion: { copy: "changed" },
      });
      expect(read.find((one: Any) => one.name === "visits")).not.toHaveProperty("rows");
      const schema = (await t.admin.get(`${ws()}/data-source-schemas/old-records`)).body.tables;
      expect(schema.find((one: Any) => one.name === "visit")).toMatchObject({
        rows: { estimate: 3207, exact: false },
        changes: { column: "updated_at" },
        suggestion: { copy: "changed", by: "updated_at" },
      });
    } finally {
      await t.db
        .deleteFrom("data_source_description")
        .where("workspace_id", "=", workspace)
        .where("table_name", "in", ["visit", "unread"])
        .execute();
    }
  });

  test("every write is refused in one set of words, before any connection", async () => {
    const words =
      '"old-records" is reached only through a worker of the "clinic" pool, and Volvel only reads it: rows cannot be added, changed or deleted here.';
    const tried = [
      await t.admin.post(`${ws()}/source-rows/visits/old-records`, { note: "x" }),
      await t.admin.patch(`${ws()}/source-row/visits/1/old-records`, { note: "x" }),
      await t.admin.post(`${ws()}/source-row-changes/visits/1/old-records`, {
        values: { note: "x" },
        from: { note: "y" },
      }),
      await t.admin.delete(`${ws()}/source-row/visits/1/old-records`),
    ];
    for (const res of tried) {
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: "source_read_only", detail: words });
    }
  });
});

describe("turning it off or on", () => {
  test("forgets its health, keeps its tables, and asks a worker only when it is turned on", async () => {
    expect(await checks("old-records")).toBeDefined();
    expect((await bind("old-records", { config: CLINIC, reach: "instance" })).status).toBe(204);
    expect(await checks("old-records")).toBeUndefined();
    expect(await listed("old-records")).toMatchObject({ reach: "instance", workers: null });
    // Its tables were read of the database, not of the way to it: kept.
    const kept = await t.db
      .selectFrom("data_source_description")
      .select("table_name")
      .where("workspace_id", "=", workspace)
      .where("source", "=", "old-records")
      .execute();
    expect(kept).toEqual([{ table_name: "visits" }]);
    expect(
      await t.db
        .selectFrom("task")
        .select("id")
        .where("tenant_id", "=", tenant)
        .where("kind", "=", "describe-source")
        .execute(),
    ).toEqual([]);
    // On again: asked again, on the pool.
    expect((await bind("old-records", { config: CLINIC, reach: "workers" })).status).toBe(204);
    expect(
      await t.db
        .selectFrom("task")
        .select(["kind", "pool"])
        .where("tenant_id", "=", tenant)
        .execute(),
    ).toEqual([{ kind: "describe-source", pool: "clinic" }]);
  });
});

describe("a claim does not lose a wake-up", () => {
  test("work that arrives between arming and waiting ends the wait at once", async () => {
    const armed = await t.kernel.stream.armWork(tenant);
    await queueTask(t.db, {
      tenantId: tenant,
      workspaceId: workspace,
      kind: "describe",
      request: { entry: "x" },
    });
    // The notification arrives before anyone waits: as a claim looking while a task is queued.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const started = Date.now();
    await armed.wait(5000);
    expect(Date.now() - started).toBeLessThan(200);
  });
});

describe("the deploy review says which pool reads a source here", () => {
  test("a binding's pool over its definition's, and a pool no worker ever connected for", async () => {
    expect(
      (await bind("old-records", { config: LAB, reach: "workers", pool: "far-away" }, other))
        .status,
    ).toBe(204);
    const unsigned = {
      formatVersion: 1 as const,
      sdkVersion: "0.5.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: [
        {
          kind: "data_source",
          schemaVersion: 1,
          path: "old-records",
          ownership: "code" as const,
          body: { connector: "postgres", worker: "lab" },
        },
      ],
      code: "",
    };
    const stored = await t.admin.post(`${ws(other)}/bundles`, {
      ...unsigned,
      digest: bundleDigest(unsigned),
    });
    expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
    const deployed = await t.admin.post(`${ws(other)}/deployments`, { bundleId: stored.body.id });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    const said = JSON.stringify(deployed.body);
    expect(said).toContain(
      'the data source \\"old-records\\" is read by workers of the \\"far-away\\" pool in this workspace (its binding), not the \\"lab\\" pool (its definition)',
    );
    expect(said).toContain(
      'no worker of the \\"far-away\\" pool has ever connected: the data source \\"old-records\\" is not read here until one does',
    );
  });
});
