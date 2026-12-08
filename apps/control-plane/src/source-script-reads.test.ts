import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Database, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { type BundleManifest, bundleDigest, formatFor } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fromWorkerText } from "./kernel/data/source-script-reads.js";
import { sweepTasks } from "./kernel/execution/tasks.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A script's `uses.sources` read of a source only workers reach (decision 0024 §9, #595): the
 * control plane's proxy compiles the read, a worker of the source's pool runs it read-only, and
 * the script gets the rows it would get from a source the instance reaches. Writes are refused
 * before any task; each serve is audited with the run; a failure is redacted of the password;
 * with no worker of the pool online, the script is told at once, naming the pool.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let url: string;
let alice: Client;
let tenant: string;
let dev: string;
let clinicToken: string;
let worker: Worker | undefined;
let working: Promise<unknown> | undefined;
let sourceDb: TestDatabase;
let source: Database;
let config: Record<string, unknown>;
let sourcePassword: string;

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
const SOURCE = manifest("data_source", "lab", { connector: "postgres", worker: "clinic" });
const SCRIPT = manifest("script", "read-results", {
  entry: "main",
  input: { type: "object" },
  output: { type: "object" },
  timeoutSeconds: 60,
  retries: { limit: 0, delaySeconds: 0, backoff: false },
  uses: { connections: [], secrets: [], variables: [], sources: ["lab"] },
});

async function deploy(manifests: BundleManifest[]) {
  const unsigned = {
    formatVersion: formatFor(1, manifests),
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "export const main = { execute: async () => ({}) };",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  const answer = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
}

function startClinicWorker() {
  worker = new Worker({ url, token: clinicToken, claimWaitSeconds: 1 });
  working = worker.run();
}
async function stopClinicWorker() {
  worker?.stop();
  await working;
  worker = undefined;
}

/** A worker of the default pool, as the one a script runs on: it claims a run over the route. */
async function scriptWorker() {
  const made = await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "runs scripts" });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const headers = { authorization: `Bearer ${made.body.token}` };
  const workerId = randomUUID();
  return {
    headers,
    /** Starts a run of the script and claims it, as the worker it runs on. */
    async run(): Promise<string> {
      const started = await alice.post(`${ws()}/runs`, { script: "read-results", input: {} });
      expect(started.status, JSON.stringify(started.body)).toBe(201);
      for (let i = 0; i < 50; i += 1) {
        const claim = await t.app.inject({
          method: "POST",
          url: "/api/v1/worker/claim",
          headers,
          payload: { workerId, waitSeconds: 0 },
        });
        expect(claim.statusCode, claim.body).toBe(200);
        const job = claim.json().job;
        if (job?.runId === started.body.id) return started.body.id;
        await sleep(50);
      }
      throw new Error("the run was not claimed");
    },
  };
}
let runs: Awaited<ReturnType<typeof scriptWorker>>;

/** The script's call on the source's table, as `ctx.source("lab").table(table)` makes it. */
async function data(run: string, op: string, args: Record<string, unknown>, table = "results") {
  const res = await t.app.inject({
    method: "POST",
    url: `/api/v1/worker/runs/${run}/data`,
    headers: runs.headers,
    payload: { attempt: 1, table, source: "lab", op, args },
  });
  return { status: res.statusCode, body: res.json() as Any };
}

const readTasks = () =>
  t.db
    .selectFrom("task")
    .selectAll()
    .where("workspace_id", "=", dev)
    .where("kind", "=", "read-source")
    .orderBy("created_at")
    .execute();

const bind = (reach: "instance" | "workers") =>
  alice.put(`${ws()}/data-source-bindings/lab`, {
    config,
    password: sourcePassword,
    reach,
    ...(reach === "workers" ? { pool: "clinic" } : {}),
  });

/** Until a worker of the pool has read the source's tables. */
async function tablesRead() {
  for (let i = 0; i < 200; i += 1) {
    const tables = (await alice.get(`${ws()}/data-source-tables/lab`)).body;
    if (tables.items?.some((one: Any) => one.name === "results")) return;
    await sleep(100);
  }
  throw new Error("no worker read the tables");
}

beforeAll(async () => {
  t = await startTestApp();
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "clinic", name: "Clinic" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@clinic.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@clinic.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "dev",
      name: "Dev",
      type: "dev",
      triggersPaused: false,
    })
  ).body.id;

  // The clinic's own database, which only a worker in the clinic reaches.
  sourceDb = await createTestDatabase();
  source = new Database({ connectionString: sourceDb.connectionString });
  await sql`create table results (
    id bigint primary key, patient text not null, value numeric(10, 2), taken_at timestamptz not null,
    seen timestamp, flagged boolean, notes jsonb, tags text[], day date)`.execute(
    source.router.platform(),
  );
  await sql`insert into results
    select n, 'patient ' || n, n * 1.25, timestamptz '2026-03-01 08:00:00.123456+00' + make_interval(hours => n),
      timestamp '2026-03-01 10:45:00' + make_interval(days => n), n % 3 = 0,
      jsonb_build_object('n', n), array['a', 'b' || n], date '2026-03-01' + n
    from generate_series(1, 250) as n`.execute(source.router.platform());
  const parsed = new URL(sourceDb.connectionString);
  config = {
    host: parsed.hostname,
    port: Number(parsed.port),
    database: parsed.pathname.slice(1),
    user: decodeURIComponent(parsed.username),
  };
  sourcePassword = decodeURIComponent(parsed.password);

  await deploy([SOURCE, SCRIPT]);
  const made = await alice.post(`/tenants/${tenant}/worker-credentials`, {
    name: "in the clinic",
    pool: "clinic",
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  clinicToken = made.body.token;
  runs = await scriptWorker();
}, 90_000);

afterAll(async () => {
  await stopClinicWorker();
  await t?.stop();
  await source?.close();
  await sourceDb?.drop();
});

describe("a script reads a source only workers reach through a worker of its pool", () => {
  test("it gets the same rows a source the instance reaches gives, and cannot tell", async () => {
    // Read by the instance first, as today.
    expect((await bind("instance")).status).toBe(204);
    const direct = await runs.run();
    const ask = {
      filter: { column: "flagged", value: true },
      sort: ["-taken_at"],
      limit: 5,
    };
    const before = await data(direct, "find", ask);
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    const one = await data(direct, "get", { id: "12" });
    expect(one.status).toBe(200);

    // Then only through a worker of the clinic's pool.
    expect((await bind("workers")).status).toBe(204);
    startClinicWorker();
    await tablesRead();
    const run = await runs.run();
    const after = await data(run, "find", ask);
    expect(after.status, JSON.stringify(after.body)).toBe(200);
    expect(after.body.result.items).toEqual(before.body.result.items);
    expect(after.body.result.items).toHaveLength(5);
    expect(after.body.result.items[0]).toEqual({
      id: 249,
      patient: "patient 249",
      value: 311.25,
      taken_at: "2026-03-11T17:00:00.123Z",
      seen: "2026-11-05T10:45:00.000Z",
      flagged: true,
      notes: { n: 249 },
      tags: ["a", "b249"],
      day: "2026-11-05",
    });
    expect((await data(run, "get", { id: "12" })).body).toEqual(one.body);
    expect((await data(run, "get", { id: "9999" })).body).toEqual({ result: null });

    // Each read was a task on the clinic's pool, whose rows are not kept.
    const tasks = await readTasks();
    expect(tasks.length).toBeGreaterThanOrEqual(3);
    for (const task of tasks) {
      expect(task).toMatchObject({ pool: "clinic", connector: "postgres", status: "succeeded" });
      expect(task.request).toMatchObject({ op: "select", source: "lab", table: "results", run });
      expect(JSON.stringify(task.result)).not.toContain("patient");
    }
  }, 60_000);

  test("a page is at most 200 rows, whatever the script asks", async () => {
    const run = await runs.run();
    const page = await data(run, "find", { limit: 1000 });
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(page.body.result.items).toHaveLength(200);
    const next = await data(run, "find", { limit: 1000, offset: 200 });
    expect(next.body.result.items).toHaveLength(50);
  }, 30_000);

  test("each serve of the source is audited with its run and script, never the password", async () => {
    const served = await t.db
      .selectFrom("audit_entry")
      .select("details")
      .where("tenant_id", "=", tenant)
      .where("action", "=", "data_source.served")
      .execute();
    const reads = served.filter((one) => (one.details as Any).op === "select");
    expect(reads.length).toBeGreaterThanOrEqual(3);
    expect(reads[0]?.details).toMatchObject({
      kind: "read-source",
      op: "select",
      run: expect.any(String),
      script: "read-results",
    });
    expect(JSON.stringify(served)).not.toContain(sourcePassword);
  });

  test("insert, update and delete are refused in the read-only words, before any task", async () => {
    const run = await runs.run();
    const before = (await readTasks()).length;
    const words =
      '"lab" is reached only through a worker of the "clinic" pool, and Volvel only reads it: rows cannot be added, changed or deleted here.';
    for (const [op, args] of [
      ["insert", { rows: [{ id: 900, patient: "new" }] }],
      ["update", { id: "1", patch: { patient: "changed" } }],
      ["delete", { id: "1" }],
    ] as const) {
      const refused = await data(run, op, args);
      expect(refused.status, op).toBe(409);
      expect(refused.body).toMatchObject({ code: "source_read_only", detail: words });
    }
    // Totals are not worked out through a worker: said, not attempted.
    const totals = await data(run, "aggregate", {});
    expect(totals.status).toBe(409);
    expect(totals.body.detail).toContain("read its rows with find");
    expect(await readTasks()).toHaveLength(before);
    const count = await sql<{ n: string }>`select count(*)::text as n from results`.execute(
      source.router.platform(),
    );
    expect(count.rows[0]?.n).toBe("250");
  });

  test("a table no worker described is not found, and nothing is asked", async () => {
    const run = await runs.run();
    const before = (await readTasks()).length;
    const missing = await data(run, "find", {}, "invoices");
    expect(missing.status).toBe(404);
    expect(await readTasks()).toHaveLength(before);
  });

  test("a worker's failure reaches the script redacted of the password", async () => {
    await stopClinicWorker();
    // A worker of the pool that fails the read, saying the password.
    const id = randomUUID();
    const headers = { authorization: `Bearer ${clinicToken}` };
    const run = await runs.run();
    const asked = data(run, "find", { limit: 1 });
    let task: Any;
    for (let i = 0; i < 100 && !task; i += 1) {
      const claim = await t.app.inject({
        method: "POST",
        url: "/api/v1/worker/claim",
        headers,
        payload: {
          workerId: id,
          version: "0.12.0",
          waitSeconds: 0,
          kinds: ["read-source"],
          connectors: ["postgres"],
        },
      });
      task = claim.json().job;
      if (!task) await sleep(50);
    }
    expect(task?.kind).toBe("read-source");
    const failed = await t.app.inject({
      method: "POST",
      url: `/api/v1/worker/tasks/${task.taskId}/fail`,
      headers,
      payload: { error: { message: `password authentication failed for ${sourcePassword}` } },
    });
    expect(failed.statusCode, failed.body).toBe(204);
    const answer = await asked;
    expect(answer.status).toBe(502);
    expect(answer.body.code).toBe("source_refused");
    expect(answer.body.detail).not.toContain(sourcePassword);
  }, 30_000);

  test("with no worker of the pool online, the script is told at once, naming the pool", async () => {
    await stopClinicWorker();
    await t.db
      .updateTable("worker")
      .set({ last_seen_at: new Date(Date.now() - 10 * 60_000) })
      .where("tenant_id", "=", tenant)
      .execute();
    const run = await runs.run();
    const before = (await readTasks()).length;
    const started = Date.now();
    const answer = await data(run, "find", {});
    expect(Date.now() - started).toBeLessThan(3000);
    expect(answer.status).toBe(503);
    expect(answer.body.code).toBe("no_worker");
    expect(answer.body.detail).toMatch(
      /^No worker of the "clinic" pool is online to read "lab" \(last seen .+\)\. Start one, then try again\.$/,
    );
    expect(await readTasks()).toHaveLength(before);
  });

  test("a read no worker took before its wait ended is said as no worker, not as the source's failure", async () => {
    // A worker of the pool seen just now, which never takes the read.
    await t.db
      .updateTable("worker")
      .set({ last_seen_at: new Date() })
      .where("tenant_id", "=", tenant)
      .execute();
    const run = await runs.run();
    const before = (await readTasks()).length;
    const asked = data(run, "find", { limit: 1 });
    let task: Any;
    for (let i = 0; i < 100 && !task; i += 1) {
      task = (await readTasks())[before];
      if (!task) await sleep(50);
    }
    // Its wait is over, and the sweep ends it, as it ends any task no worker took.
    await t.db
      .updateTable("task")
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where("id", "=", task.id)
      .execute();
    await sweepTasks(t.kernel);
    const answer = await asked;
    expect(answer.status).toBe(503);
    expect(answer.body).toMatchObject({
      code: "no_worker",
      detail:
        'No worker of the "clinic" pool answered in 30 seconds to read the data source "lab". Start a worker for it, then try again.',
    });
  }, 30_000);

  test("a read that waits says so in the run's log, once, in plain words", async () => {
    // A worker of the pool seen just now, which does not take the read for a while.
    await t.db
      .updateTable("worker")
      .set({ last_seen_at: new Date() })
      .where("tenant_id", "=", tenant)
      .execute();
    const run = await runs.run();
    const asked = data(run, "find", { limit: 1 });
    await sleep(1500);
    startClinicWorker();
    const answer = await asked;
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const lines = await t.db
      .selectFrom("run_log")
      .select(["level", "message"])
      .where("run_id", "=", run)
      .execute();
    expect(lines).toEqual([
      { level: "info", message: 'Waiting for a worker of the "clinic" pool to read "lab".' },
    ]);
  }, 60_000);

  test("a column gone since a worker read the tables says to read them again", async () => {
    const there = source.router.platform();
    await sql`alter table results rename column notes to remarks`.execute(there);
    try {
      const run = await runs.run();
      const answer = await data(run, "find", { limit: 1 });
      expect(answer.status).toBe(502);
      expect(answer.body).toMatchObject({
        code: "source_refused",
        detail:
          'The table results of the data source "lab", or one of its columns, is gone or changed since a worker last read its tables. Read them again under Data, Data sources.',
      });
    } finally {
      await sql`alter table results rename column remarks to notes`.execute(there);
    }
  }, 30_000);
});

describe("a worker's text becomes the values a direct read gives", () => {
  test("Postgres and MySQL booleans, moments, JSON, dates and zero dates", () => {
    expect(fromWorkerText("boolean", "postgres", "t")).toBe(true);
    expect(fromWorkerText("boolean", "postgres", "f")).toBe(false);
    expect(fromWorkerText("boolean", "mysql", "1")).toBe(true);
    expect(fromWorkerText("boolean", "mysql", "0")).toBe(false);
    expect(fromWorkerText("boolean", "mysql", "\u0000")).toBe(false);
    expect(fromWorkerText("timestamp", "postgres", "2026-03-01 08:00:00.123456+00")).toBe(
      "2026-03-01T08:00:00.123456+00:00",
    );
    expect(fromWorkerText("timestamp", "postgres", "2026-03-01 08:00:00+05:30")).toBe(
      "2026-03-01T08:00:00+05:30",
    );
    expect(fromWorkerText("timestamp", "postgres", "2026-03-01 08:00:00")).toBe(
      "2026-03-01T08:00:00Z",
    );
    expect(fromWorkerText("timestamp", "postgres", "infinity")).toBe("infinity");
    expect(fromWorkerText("timestamp", "mysql", "0000-00-00 00:00:00")).toBeNull();
    expect(fromWorkerText("date", "mysql", "2026-00-01")).toBeNull();
    expect(fromWorkerText("date", "postgres", "2026-03-01")).toBe("2026-03-01");
    expect(fromWorkerText("json", "mysql", '{"a":[1]}')).toEqual({ a: [1] });
    expect(fromWorkerText("integer", "postgres", "9007199254740993")).toBe("9007199254740993");
    expect(fromWorkerText("text", "postgres", null)).toBeNull();
  });
});
