import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { newId, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { httpLanding, Lander, LandingError, landRows } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { stagingName, sweepLanding } from "./kernel/data/landing.js";
import { createModelRun } from "./kernel/data/model-run.js";
import { queueTask, sweepTasks } from "./kernel/execution/tasks.js";
import {
  cancelPipelineRun,
  MODELS_QUEUE,
  runModelJobs,
  settleModelJobs,
} from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Bulk landing (#515, decision 0016): a worker lands many rows for one model run, in chunks, and
 * the platform writes them in one transaction with the model's write mode, tests, counts, change
 * mark and one event. A failure at any step keeps the table's rows. This suite runs twice: with
 * the tenant's tables in the platform database, and in a database of their own
 * (landing-dedicated.test.ts).
 */
const DEDICATED = process.env.VX_DATA_MODE === "dedicated";
const PASSWORD = "a-good-long-password";
const WORKER = "018f0000-0000-7000-8000-0000000005a5";

let t: TestApp;
let dedicatedDb: TestDatabase | undefined;
let alice: Client;
let tenant: string;
let dev: string;
let token: string;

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
  columns: { amount: { type: "integer" }, region: { type: "text" }, status: { type: "text" } },
});
const SCRIPT = manifest("script", "sink", {
  entry: "sink",
  input: { type: "object" },
  output: { type: "object" },
  timeoutSeconds: 30,
  retries: { limit: 0, delaySeconds: 0, backoff: false },
  uses: { connections: [], secrets: [], variables: [], tables: ["orders"] },
});
const LISTENER = manifest("trigger", "on-table", {
  type: "event",
  script: "sink",
  event: "platform/table-changed",
});
// The models whose tables rows are landed into. Their SQL gives the columns; the rows a worker
// lands take its place.
const SELECT = "select region, amount, status from orders";
const MODELS = [
  manifest("model", "landed/replace", { sql: SELECT }),
  manifest("model", "landed/append", { sql: SELECT, writeMode: "append" }),
  manifest("model", "landed/merge", {
    sql: "select region, sum(amount) as amount from orders group by region",
    writeMode: "merge",
    mergeKey: ["region"],
  }),
  manifest("model", "landed/checked", {
    sql: SELECT,
    tests: [{ type: "not_null", column: "region" }],
  }),
  // A document as an API gives it, in one json column, keyed by a field of it (#518).
  manifest("model", "landed/raw", {
    sql: "select region as key, jsonb_build_object('region', region) as payload from orders",
    writeMode: "merge",
    mergeKey: ["key"],
  }),
];

async function deploy() {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [ORDERS, SCRIPT, LISTENER, ...MODELS],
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

beforeAll(async () => {
  t = await startTestApp();
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  if (DEDICATED) {
    dedicatedDb = await createTestDatabase();
    const registered = await t.admin.put("/instance/database-locations/landing-db", {
      connectionString: dedicatedDb.connectionString,
      description: "Landing's own database",
    });
    expect(registered.status, JSON.stringify(registered.body)).toBe(204);
  }
  const created = await t.admin.post("/tenants", {
    slug: "landing",
    name: "Landing",
    ...(DEDICATED ? { dataLocation: "landing-db" } : {}),
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  tenant = created.body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const admin = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@landing.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: admin.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@landing.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "dev",
      name: "Dev",
      type: "dev",
      triggersPaused: false,
    })
  ).body.id;
  token = (
    await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "test", workspaceId: dev })
  ).body.token;
  await deploy();
}, 120_000);

afterAll(async () => {
  await t?.stop();
  await dedicatedDb?.drop();
});

/** `fetch`, answered by the app in this process. */
const inProcess: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const body = init?.body;
  const answer = await t.app.inject({
    method: (init?.method ?? "GET") as "GET",
    url: url.pathname + url.search,
    headers: init?.headers as Record<string, string>,
    ...(body === undefined || body === null
      ? {}
      : { payload: typeof body === "string" ? body : Buffer.from(body as Uint8Array) }),
  });
  const headers = new Headers();
  for (const [name, value] of Object.entries(answer.headers)) {
    if (value !== undefined) headers.set(name, String(value));
  }
  return new Response(answer.statusCode === 204 ? null : answer.rawPayload, {
    status: answer.statusCode,
    headers,
  });
};

const auth = () => ({ authorization: `Bearer ${token}` });

/** A model run under way, and a task the worker holds for it, as an extract's would be. */
async function underWay(path: string) {
  const modelRunId = await createModelRun(t.kernel, { workspaceId: dev, path });
  await t.db
    .updateTable("model_run")
    .set({ status: "running", started_at: new Date() })
    .where("id", "=", modelRunId)
    .execute();
  const task = await queueTask(t.db, {
    tenantId: tenant,
    workspaceId: dev,
    kind: "describe",
    request: {},
    subject: modelRunId,
  });
  const claim = await t.app.inject({
    method: "POST",
    url: "/api/v1/worker/claim",
    headers: auth(),
    payload: { workerId: WORKER, waitSeconds: 0, kinds: ["describe"] },
  });
  expect(claim.json().job?.taskId, claim.body).toBe(task.id);
  const transport = httpLanding({
    url: "http://control-plane.test",
    token,
    holder: `/tasks/${task.id}`,
    fetch: inProcess,
  });
  return { modelRunId, taskId: task.id, transport };
}

/** Runs the queued writes until the model run has ended, and gives its record. */
async function ended(modelRunId: string) {
  for (let i = 0; i < 400; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const run = await t.db
      .selectFrom("model_run")
      .selectAll()
      .where("id", "=", modelRunId)
      .executeTakeFirstOrThrow();
    if (!["waiting", "queued", "running"].includes(run.status)) return run;
    await sleep(50);
  }
  throw new Error("The model run did not end.");
}

const sessionsOf = (modelRunId: string) =>
  t.db
    .selectFrom("landing_session")
    .selectAll()
    .where("model_run_id", "=", modelRunId)
    .orderBy("id")
    .execute();

const store = () => t.kernel.data.forTenant(tenant);

async function staged(sessionId: string): Promise<boolean> {
  const found = await sql<{ n: string }>`
    select count(*) as n from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'vx_landing' and c.relname = ${stagingName(sessionId)}
  `.execute((await store()).owner);
  return Number(found.rows[0]?.n) > 0;
}

async function rowsOf(path: string): Promise<Any[]> {
  const table = await t.db
    .selectFrom("data_table")
    .select("id")
    .where("workspace_id", "=", dev)
    .where("name", "=", path)
    .where("status", "=", "active")
    .executeTakeFirst();
  const db = (await store()).owner;
  const found = await db
    .selectFrom("data_table")
    .select(["physical_name"])
    .where("id", "=", table?.id ?? (await tableId(path)))
    .executeTakeFirstOrThrow();
  const columns = await db
    .selectFrom("data_column")
    .select(["name", "physical_name"])
    .where("table_id", "=", await tableId(path))
    .where("status", "=", "active")
    .execute();
  const rows = await sql<Record<string, unknown>>`
    select * from ${sql.id(workspaceSchema(dev), found.physical_name)}
  `.execute(db);
  return rows.rows.map((row) =>
    Object.fromEntries(columns.map((column) => [column.name, row[column.physical_name]])),
  );
}

async function tableId(path: string): Promise<string> {
  return (
    await (
      await store()
    ).owner
      .selectFrom("data_table")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("name", "=", path)
      .where("status", "=", "active")
      .executeTakeFirstOrThrow()
  ).id;
}

const orders = (count: number, from = 0) =>
  Array.from({ length: count }, (_, at) => ({
    region: `r${(from + at) % 7}`,
    amount: from + at,
    status: at % 2 === 0 ? "paid" : "open",
  }));

async function events(): Promise<Any[]> {
  return (await alice.get(`${ws()}/events?name=platform/table-changed&limit=200`)).body.items;
}

describe("a landing session", () => {
  test("lands many rows in chunks, and one write puts them in the table, with its counts and one event", async () => {
    const { modelRunId, transport } = await underWay("landed/replace");
    const lander = await Lander.open(transport, { chunkRows: 1000 });
    expect(lander.columns).toEqual([
      { name: "region", type: "text" },
      { name: "amount", type: "bigint" },
      { name: "status", type: "text" },
    ]);
    await lander.writeMany(orders(5500));
    // The derived table is not touched until the write.
    expect(await rowsOf("landed/replace")).toHaveLength(0);
    expect(await lander.commit()).toEqual({ chunks: 6, rows: 5500 });
    const [session] = await sessionsOf(modelRunId);
    expect(session).toMatchObject({ status: "committed", chunks: 6, rows: "5500" });
    const heard = (await events()).length;
    const run = await ended(modelRunId);
    expect(run, JSON.stringify(run.error)).toMatchObject({
      status: "succeeded",
      rows_given: "5500",
      rows_inserted: "5500",
      rows_deleted: "0",
      rows_read: {},
    });
    expect(run.statement).toContain("vx_landing");
    const rows = await rowsOf("landed/replace");
    expect(rows).toHaveLength(5500);
    expect(rows.find((row) => Number(row.amount) === 4321)).toMatchObject({
      region: "r2",
      status: "open",
    });
    // One event, and the staged rows gone.
    const after = await events();
    expect(after.length).toBe(heard + 1);
    expect(after.map((one) => one.payload)).toContainEqual(
      expect.objectContaining({ table: "landed/replace", run: modelRunId, inserted: 5500 }),
    );
    const [done] = await sessionsOf(modelRunId);
    expect(done?.status).toBe("written");
    expect(done?.cleared_at).not.toBeNull();
    expect(await staged(done?.id as string)).toBe(false);

    // A second run replaces them.
    const second = await underWay("landed/replace");
    expect(await landRows(second.transport, orders(10, 100))).toEqual({ chunks: 1, rows: 10 });
    expect(await ended(second.modelRunId)).toMatchObject({
      status: "succeeded",
      rows_inserted: "10",
      rows_deleted: "5500",
    });
    expect(await rowsOf("landed/replace")).toHaveLength(10);
  });

  test("an append adds the landed rows, and a merge changes only what changed", async () => {
    const one = await underWay("landed/append");
    await landRows(one.transport, orders(3));
    expect(await ended(one.modelRunId)).toMatchObject({ status: "succeeded", rows_inserted: "3" });
    const two = await underWay("landed/append");
    await landRows(two.transport, orders(2));
    expect(await ended(two.modelRunId)).toMatchObject({
      status: "succeeded",
      rows_inserted: "2",
      rows_deleted: "0",
    });
    expect(await rowsOf("landed/append")).toHaveLength(5);

    const first = await underWay("landed/merge");
    await landRows(first.transport, [
      { region: "north", amount: 1 },
      { region: "south", amount: 2 },
    ]);
    expect(await ended(first.modelRunId)).toMatchObject({
      status: "succeeded",
      rows_inserted: "2",
    });
    const next = await underWay("landed/merge");
    await landRows(next.transport, [
      { region: "north", amount: 1 },
      { region: "south", amount: 5 },
      { region: "east", amount: 3 },
    ]);
    expect(await ended(next.modelRunId)).toMatchObject({
      status: "succeeded",
      rows_given: "3",
      rows_inserted: "1",
      rows_updated: "1",
    });
    const merged = await rowsOf("landed/merge");
    expect(merged.map((row) => [row.region, Number(row.amount)]).sort()).toEqual([
      ["east", 3],
      ["north", 1],
      ["south", 5],
    ]);
  });

  test("a failing test keeps the previous rows, and the staged rows are dropped", async () => {
    const good = await underWay("landed/checked");
    await landRows(good.transport, orders(4));
    expect(await ended(good.modelRunId)).toMatchObject({ status: "succeeded" });
    const bad = await underWay("landed/checked");
    await landRows(bad.transport, [...orders(3), { region: null, amount: 9, status: "paid" }]);
    const run = await ended(bad.modelRunId);
    expect(run.status).toBe("tests_failed");
    expect(run.error?.message).toContain('"region" is empty in 1 row');
    expect(await rowsOf("landed/checked")).toHaveLength(4);
    const [session] = await sessionsOf(bad.modelRunId);
    expect(session?.status).toBe("failed");
    expect(await staged(session?.id as string)).toBe(false);
  });

  test("a chunk sent twice is taken once", async () => {
    const { modelRunId, taskId } = await underWay("landed/append");
    const opened = await t.app.inject({
      method: "POST",
      url: `/api/v1/worker/tasks/${taskId}/landing`,
      headers: auth(),
    });
    expect(opened.statusCode, opened.body).toBe(200);
    const { session } = opened.json();
    // Asked again, the same session.
    const again = await t.app.inject({
      method: "POST",
      url: `/api/v1/worker/tasks/${taskId}/landing`,
      headers: auth(),
    });
    expect(again.json().session).toBe(session);
    const chunk = gzipSync('"region","amount","status"\n"west","7","paid"\n"west","8",""\n');
    const put = () =>
      t.app.inject({
        method: "PUT",
        url: `/api/v1/worker/tasks/${taskId}/landing/${session}/chunks/1`,
        headers: { ...auth(), "content-type": "text/csv", "content-encoding": "gzip" },
        payload: chunk,
      });
    const first = await put();
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toEqual({ taken: true, rows: 2 });
    expect((await put()).json()).toEqual({ taken: false });
    // Committing more chunks than were taken is refused, saying which.
    const short = await t.app.inject({
      method: "POST",
      url: `/api/v1/worker/tasks/${taskId}/landing/${session}/commit`,
      headers: auth(),
      payload: { chunks: 2, rows: 2 },
    });
    expect(short.statusCode).toBe(400);
    expect(short.json().detail).toContain("Chunk 2 of 2 was not taken");
    const commit = await t.app.inject({
      method: "POST",
      url: `/api/v1/worker/tasks/${taskId}/landing/${session}/commit`,
      headers: auth(),
      payload: { chunks: 1, rows: 2 },
    });
    expect(commit.statusCode, commit.body).toBe(202);
    const run = await ended(modelRunId);
    expect(run).toMatchObject({ status: "succeeded", rows_inserted: "2" });
    // `""` is an empty text, and an unquoted empty value a null.
    const west = (await rowsOf("landed/append")).filter((row) => row.region === "west");
    expect(west.map((row) => row.status).sort()).toEqual(["", "paid"]);
    // A chunk after the commit is refused: the attempt's rows are in.
    const late = await put();
    expect(late.statusCode).toBe(409);
  });

  test("a value that does not fit its column fails the session and the run, saying where, and nothing is written", async () => {
    const before = (await rowsOf("landed/replace")).length;
    const { modelRunId, transport } = await underWay("landed/replace");
    const lander = await Lander.open(transport, { chunkRows: 1000 });
    const rows = orders(2500);
    (rows[2100] as Any).amount = "lots";
    await lander.writeMany(rows);
    const failed = await lander.commit().catch((error) => error);
    expect(failed).toBeInstanceOf(LandingError);
    expect(failed.status).toBe(400);
    expect(failed.message).toContain('row 2,101, column "amount", chunk 3, line 102');
    expect(failed.message).toContain("invalid input syntax for type bigint");
    const run = await t.db
      .selectFrom("model_run")
      .selectAll()
      .where("id", "=", modelRunId)
      .executeTakeFirstOrThrow();
    expect(run.status).toBe("failed");
    expect(run.error?.message).toContain('column "amount"');
    expect(await rowsOf("landed/replace")).toHaveLength(before);
    const [session] = await sessionsOf(modelRunId);
    expect(session?.status).toBe("failed");
    expect(await staged(session?.id as string)).toBe(false);
  });

  test("past the rows a run may write, the run fails before anything is written, naming the limit", async () => {
    const limits = t.kernel.config.limits as { modelRowsMost: number };
    const most = limits.modelRowsMost;
    limits.modelRowsMost = 1500;
    try {
      const { modelRunId, transport } = await underWay("landed/append");
      const failed = await landRows(transport, orders(2000), { chunkRows: 1000 }).catch(
        (error) => error,
      );
      expect(failed.status).toBe(413);
      expect(failed.message).toContain("MODEL_ROWS_MOST");
      const run = await t.db
        .selectFrom("model_run")
        .select(["status", "error"])
        .where("id", "=", modelRunId)
        .executeTakeFirstOrThrow();
      expect(run.status).toBe("failed");
      expect(run.error?.message).toContain("MODEL_ROWS_MOST");
    } finally {
      limits.modelRowsMost = most;
    }
  });

  test("when every landing connection is copying, a chunk is told to wait, and the SDK waits and sends it again", async () => {
    const { modelRunId, transport } = await underWay("landed/append");
    const opened = await transport.open();
    const csv = gzipSync('"region","amount","status"\n"far","1","paid"\n');
    const held = await Promise.all([(await store()).landing(), (await store()).landing()]);
    try {
      const refused = await transport.chunk(opened.session, 1, csv, 1).catch((error) => error);
      expect(refused).toBeInstanceOf(LandingError);
      expect(refused.status).toBe(429);
      expect(refused.retryAfterSeconds).toBe(1);
    } finally {
      for (const lent of held) lent?.release();
    }
    // The lander waits and sends again on its own, once a connection is free.
    const busy = await Promise.all([(await store()).landing(), (await store()).landing()]);
    setTimeout(() => {
      for (const lent of busy) lent?.release();
    }, 300);
    const lander = await Lander.open(transport);
    await lander.write({ region: "far", amount: 2, status: "open" });
    expect(await lander.commit()).toEqual({ chunks: 1, rows: 1 });
    expect(await ended(modelRunId)).toMatchObject({ status: "succeeded", rows_inserted: "1" });
  }, 30_000);

  test("an abort drops what was landed, and the run fails in the worker's words once its task ends", async () => {
    const before = (await rowsOf("landed/replace")).length;
    const { modelRunId, taskId, transport } = await underWay("landed/replace");
    const lander = await Lander.open(transport, { chunkRows: 100 });
    await lander.writeMany(orders(250));
    await lander.abort("The API answered 500");
    const [session] = await sessionsOf(modelRunId);
    expect(session?.status).toBe("dropped");
    expect(session?.error?.message).toContain("The API answered 500");
    expect(await staged(session?.id as string)).toBe(false);
    await t.app.inject({
      method: "POST",
      url: `/api/v1/worker/tasks/${taskId}/fail`,
      headers: auth(),
      payload: { error: { message: "The API answered 500" } },
    });
    await sweepLanding(t.kernel);
    const run = await t.db
      .selectFrom("model_run")
      .select(["status", "error"])
      .where("id", "=", modelRunId)
      .executeTakeFirstOrThrow();
    expect(run.status).toBe("failed");
    expect(run.error?.message).toContain("The API answered 500");
    expect(await rowsOf("landed/replace")).toHaveLength(before);
  });

  test("a value written across the place where an abort's reason is cut is stored masked whole", async () => {
    const value = "kv-Lq8-landing-known";
    expect((await alice.put(`${ws()}/secrets/LANDING_KNOWN`, { value })).status).toBe(204);
    const { modelRunId, transport } = await underWay("landed/replace");
    const opened = await transport.open();
    // The worker sends twice what is kept: the value is whole when it is masked, and cut after.
    await transport.abort(opened.session, `${"r".repeat(1990)}${value}${"r".repeat(5000)}`);
    const [session] = await sessionsOf(modelRunId);
    expect(session?.status).toBe("dropped");
    expect(session?.error?.message).toContain(`${"r".repeat(1990)}[redacted].`);
    expect(session?.error?.message).not.toContain(value.slice(0, 4));
  });

  test("a lease that lapses drops the session and what it staged, and the run says why", async () => {
    const before = (await rowsOf("landed/replace")).length;
    const { modelRunId, taskId, transport } = await underWay("landed/replace");
    const lander = await Lander.open(transport, { chunkRows: 100 });
    await lander.writeMany(orders(250));
    // Two chunks are in; the worker then goes silent.
    await sleep(200);
    const [open] = await sessionsOf(modelRunId);
    expect(await staged(open?.id as string)).toBe(true);
    await t.db
      .updateTable("task")
      .set({ last_heartbeat_at: new Date(Date.now() - 10 * 60_000) })
      .where("id", "=", taskId)
      .execute();
    await sweepTasks(t.kernel);
    await sweepLanding(t.kernel);
    const [session] = await sessionsOf(modelRunId);
    expect(session?.status).toBe("dropped");
    expect(session?.cleared_at).not.toBeNull();
    expect(await staged(session?.id as string)).toBe(false);
    const run = await t.db
      .selectFrom("model_run")
      .select(["status", "error"])
      .where("id", "=", modelRunId)
      .executeTakeFirstOrThrow();
    expect(run.status).toBe("failed");
    expect(run.error?.message).toBe(
      "The worker's attempt ended before it committed its rows: Its worker stopped responding. Nothing was written.",
    );
    expect(await rowsOf("landed/replace")).toHaveLength(before);
    // A chunk from the lapsed attempt is refused.
    await expect(lander.commit()).rejects.toMatchObject({ status: 409 });
  });

  test("a cancel while rows land drops them, and the next chunk is refused", async () => {
    const { modelRunId, transport } = await underWay("landed/append");
    const pipeline = newId();
    await t.db
      .insertInto("pipeline_run")
      .values({
        id: pipeline,
        tenant_id: tenant,
        workspace_id: dev,
        status: "running",
        model_path: "landed/append",
        models: ["landed/append"],
        trigger_type: "manual",
        started_by_type: "system",
        started_by_id: null,
        started_from: "api",
        bundle_id: null,
        trigger_detail: JSON.stringify({}),
        idempotency_key: null,
        retry_of: null,
        error: null,
        alert: null,
        trace_id: null,
        finished_at: null,
      })
      .execute();
    await t.db
      .updateTable("model_run")
      .set({ pipeline_run_id: pipeline })
      .where("id", "=", modelRunId)
      .execute();
    const lander = await Lander.open(transport, { chunkRows: 10 });
    await lander.writeMany(orders(25));
    expect(await cancelPipelineRun(t.kernel, pipeline)).toBe(true);
    const run = await t.db
      .selectFrom("model_run")
      .select(["status", "error"])
      .where("id", "=", modelRunId)
      .executeTakeFirstOrThrow();
    expect(run).toMatchObject({
      status: "cancelled",
      error: {
        code: "cancelled",
        message: "The run was canceled while its rows were landing. Nothing was written.",
      },
    });
    await expect(lander.commit()).rejects.toMatchObject({ status: 409 });
    await sweepLanding(t.kernel);
    const [session] = await sessionsOf(modelRunId);
    expect(session?.status).toBe("dropped");
    expect(await staged(session?.id as string)).toBe(false);
  });

  test("the staged rows are read by the data role only under the claim of their table's build", async () => {
    const { modelRunId, transport } = await underWay("landed/replace");
    const opened = await transport.open();
    await transport.chunk(
      opened.session,
      1,
      gzipSync('"region","amount","status"\n"a","1","x"\n"b","2","y"\n"c","3","z"\n'),
      1,
    );
    const [session] = await sessionsOf(modelRunId);
    const data = await store();
    const table = `vx_landing.${stagingName(session?.id as string)}`;
    const read = (claim: Record<string, unknown> | undefined) =>
      data.rows.transaction().execute(async (trx) => {
        if (claim) {
          await sql`select set_config('app.claim', ${data.sign(JSON.stringify({ tenant, workspace: dev, ...claim, exp: Math.floor(Date.now() / 1000) + 60 }))}, true)`.execute(
            trx,
          );
        }
        return Number(
          (await sql<{ n: string }>`select count(*) as n from ${sql.raw(table)}`.execute(trx))
            .rows[0]?.n,
        );
      });
    expect(await read(undefined)).toBe(0);
    expect(await read({ principal: "", all: true, groups: [], attrs: {} })).toBe(0);
    expect(
      await read({
        principal: "",
        all: true,
        groups: [],
        attrs: {},
        build: await tableId("landed/append"),
      }),
    ).toBe(0);
    expect(
      await read({
        principal: "",
        all: true,
        groups: [],
        attrs: {},
        build: await tableId("landed/replace"),
      }),
    ).toBe(3);
    // Its own build, signed for another workspace, reads nothing (decision 0032).
    expect(
      await read({
        workspace: randomUUID(),
        principal: "",
        all: true,
        groups: [],
        attrs: {},
        build: await tableId("landed/replace"),
      }),
    ).toBe(0);
    // The data role may not write it.
    await expect(
      sql`insert into ${sql.raw(table)} (region) values ('x')`.execute(data.rows),
    ).rejects.toThrow(/permission denied/);
    await transport.abort(opened.session, "done looking");
  });

  test("a run that is the work of a model run lands under its attempt, and may not write tables", async () => {
    const modelRunId = await createModelRun(t.kernel, { workspaceId: dev, path: "landed/append" });
    await t.db
      .updateTable("model_run")
      .set({ status: "running" })
      .where("id", "=", modelRunId)
      .execute();
    const started = await alice.post(`${ws()}/runs`, { script: "sink", input: {} });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const runId = started.body.id as string;
    await t.db
      .updateTable("run")
      // A model run's work is pinned to its model, not to a script (#517).
      .set({ model_run_id: modelRunId, script_path: "landed/append" })
      .where("id", "=", runId)
      .execute();
    // The table's events started runs of the listener before it: claimed until ours comes.
    let job: Any;
    for (let i = 0; i < 50 && job?.runId !== runId; i += 1) {
      const claim = await t.app.inject({
        method: "POST",
        url: "/api/v1/worker/claim",
        headers: auth(),
        payload: { workerId: WORKER, waitSeconds: 0 },
      });
      job = claim.json().job;
      if (!job) break;
    }
    expect(job?.runId).toBe(runId);
    const write = await t.app.inject({
      method: "POST",
      url: `/api/v1/worker/runs/${runId}/data`,
      headers: auth(),
      payload: { attempt: job.attempt, table: "orders", op: "insert", args: { rows: [{}] } },
    });
    expect(write.statusCode).toBe(403);
    const transport = httpLanding({
      url: "http://control-plane.test",
      token,
      holder: `/runs/${runId}`,
      attempt: job.attempt,
      fetch: inProcess,
    });
    // Another attempt's number is refused.
    const wrong = httpLanding({
      url: "http://control-plane.test",
      token,
      holder: `/runs/${runId}`,
      attempt: job.attempt + 1,
      fetch: inProcess,
    });
    await expect(wrong.open()).rejects.toMatchObject({ status: 409 });
    expect(await landRows(transport, orders(12))).toEqual({ chunks: 1, rows: 12 });
    const [session] = await sessionsOf(modelRunId);
    expect(session).toMatchObject({ holder_kind: "run", holder_id: runId, attempt: job.attempt });
    expect(await ended(modelRunId)).toMatchObject({ status: "succeeded", rows_inserted: "12" });
  });

  test("copies of an opening at the same moment get one session, which takes rows", async () => {
    // Connections that are open already, as on an instance in use: the copies then run together.
    await Promise.all(Array.from({ length: 8 }, () => sql`select pg_sleep(0.02)`.execute(t.db)));
    for (let round = 0; round < 8; round += 1) {
      const { modelRunId, transport } = await underWay("landed/replace");
      const opened = await Promise.all([transport.open(), transport.open(), transport.open()]);
      const [session] = await sessionsOf(modelRunId);
      expect(opened.map((one) => one.session)).toEqual(Array(3).fill(session?.id));
      expect(session?.status).toBe("open");
      // One more, after them, is answered the same: its rows land and are written.
      expect(await landRows(transport, orders(3))).toEqual({ chunks: 1, rows: 3 });
      expect(await ended(modelRunId)).toMatchObject({ status: "succeeded", rows_given: "3" });
      expect(await sessionsOf(modelRunId)).toHaveLength(1);
    }
    // The copies left no staging table of their own.
    const left = await sql<{ name: string }>`
      select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'vx_landing' and c.relkind = 'r' and c.relname ~ '^s_'
    `.execute((await store()).owner);
    const known = await t.db.selectFrom("landing_session").select("id").execute();
    const named = new Set(known.map((one) => stagingName(one.id)));
    expect(left.rows.filter((one) => !named.has(one.name))).toEqual([]);
  });

  test("a copy of a commit at the same moment is told that the rows were committed", async () => {
    for (let round = 0; round < 8; round += 1) {
      const { modelRunId, transport } = await underWay("landed/replace");
      const { session } = await transport.open();
      const said = await Promise.allSettled(
        Array.from({ length: 3 }, () => transport.commit(session, { chunks: 0, rows: 0 })),
      );
      const refused = said.filter((one) => one.status === "rejected");
      expect(refused).toHaveLength(2);
      for (const one of refused) {
        expect(one.reason.message).toContain("This attempt's rows were committed.");
      }
      expect(await ended(modelRunId)).toMatchObject({ status: "succeeded" });
    }
  });

  test("a second committed session of a run is not written, during the first one's write or after it", async () => {
    const before = await rowsOf("landed/append");
    const { modelRunId, transport } = await underWay("landed/append");
    await landRows(transport, orders(3));
    const [first] = await sessionsOf(modelRunId);
    // As a control plane before 0.15.0 left them: two attempts, both committed.
    const second = newId();
    const data = (await store()).owner;
    await sql`
      insert into landing_session (id, tenant_id, workspace_id, model_run_id, holder_kind, holder_id,
        attempt, table_id, columns, location, status, chunks, rows, bytes)
      select ${second}, tenant_id, workspace_id, model_run_id, holder_kind, holder_id,
        attempt + 1, table_id, columns, location, status, chunks, rows, bytes
      from landing_session where id = ${first?.id}
    `.execute(t.db);
    await sql`create unlogged table ${sql.id("vx_landing", stagingName(second))}
      (like ${sql.id("vx_landing", stagingName(first?.id as string))})`.execute(data);
    const job = await t.kernel.queue.enqueue(MODELS_QUEUE, { modelRunId, session: second });
    await t.db
      .updateTable("landing_session")
      .set({ job_id: job })
      .where("id", "=", second)
      .execute();
    // The first is taken, and its write goes on; what it left beside the table is there.
    const statusOf = async (status: "committed" | "writing") => {
      await t.db
        .updateTable("landing_session")
        .set({ status })
        .where("id", "=", first?.id as string)
        .execute();
    };
    await statusOf("writing");
    await sql`insert into data_model_write (model_run_id, table_id) values (${modelRunId}, ${first?.table_id})`.execute(
      data,
    );
    const left = async () =>
      (await sql`select 1 from data_model_write where model_run_id = ${modelRunId}`.execute(data))
        .rows.length;
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    expect((await sessionsOf(modelRunId)).map((one) => [one.id, one.status])).toEqual([
      [first?.id, "writing"],
      [second, "dropped"],
    ]);
    // The second job touched neither the record nor what the first one's write left.
    expect(await left()).toBe(1);
    const during = await t.db
      .selectFrom("model_run")
      .select("status")
      .where("id", "=", modelRunId)
      .executeTakeFirstOrThrow();
    expect(during.status).toBe("running");
    expect(await rowsOf("landed/append")).toHaveLength(before.length);
    // Then the first is written, once.
    await sql`delete from data_model_write where model_run_id = ${modelRunId}`.execute(data);
    await statusOf("committed");
    await t.kernel.queue.enqueue(MODELS_QUEUE, { modelRunId, session: first?.id as string });
    expect(await ended(modelRunId)).toMatchObject({ status: "succeeded", rows_inserted: "3" });
    expect(await rowsOf("landed/append")).toHaveLength(before.length + 3);
    expect(await left()).toBe(0);
  });

  test("a staging table no session names is dropped once it is an hour old", async () => {
    const data = await store();
    // A UUIDv7 of two hours ago.
    const old = Date.now() - 2 * 60 * 60_000;
    const hex = old.toString(16).padStart(12, "0");
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-000000000001`;
    await sql
      .raw(`create unlogged table vx_landing.${stagingName(id)} (a text)`)
      .execute(data.owner);
    await sweepLanding(t.kernel);
    expect(await staged(id)).toBe(false);
  });
});

/**
 * The figures of the pull request: a million rows landed and written end to end, as a code
 * model's or an extract's first load would be. Run with VX_LANDING_MEASURE=1.
 */
test.skipIf(!process.env.VX_LANDING_MEASURE)(
  "measures a million rows, landed and written",
  async () => {
    const { modelRunId, transport } = await underWay("landed/replace");
    const began = Date.now();
    const lander = await Lander.open(transport);
    for (let at = 0; at < 1_000_000; at += 1) {
      await lander.write({
        region: `region ${at % 97}`,
        amount: at,
        status: at % 3 ? "paid" : "open",
      });
    }
    const totals = await lander.commit();
    const landed = Date.now();
    const size = await sql<{ mb: string }>`
      select pg_total_relation_size(${`vx_landing.${stagingName(lander.session)}`}::regclass) / 1e6 as mb
    `.execute((await store()).owner);
    const run = await ended(modelRunId);
    const written = Date.now();
    process.stderr.write(
      `${JSON.stringify({
        totals,
        landMs: landed - began,
        writeMs: written - landed,
        totalMs: written - began,
        stagedMb: Number(size.rows[0]?.mb),
        statement: run.statement,
        status: run.status,
        inserted: run.rows_inserted,
        rssMb: Math.round(process.memoryUsage().rss / 1e6),
      })}\n`,
    );
    expect(run.status).toBe("succeeded");
    expect(run.rows_inserted).toBe("1000000");
  },
  600_000,
);

// Last: its runs' events start runs of the listener, which the claims of the tests above count.
describe("JSON landed as it comes (#518)", () => {
  test("a document lands whatever its shape, and a merge keyed by a field of it changes only what changed", async () => {
    const documents: Record<string, unknown> = {
      nested: {
        id: "VSD-800000",
        lines: [{ sku: "VAC-DHPP", quantity: 12, unit_price_cents: 820 }],
        delivery: { clinic: "northside", eta: "2026-09-03", carrier: null },
      },
      quoted: { note: 'a "quoted", comma, line\nbreak and a back\\slash', emoji: "é 🐾" },
      array: [1, "two", { three: [3] }, null, true],
      text: "a JSON string",
      number: 12.5,
      empty: {},
    };
    const first = await underWay("landed/raw");
    const lander = await Lander.open(first.transport);
    expect(lander.columns).toEqual([
      { name: "key", type: "text" },
      { name: "payload", type: "jsonb" },
    ]);
    await lander.writeMany([
      ...Object.entries(documents).map(([key, payload]) => ({ key, payload })),
      // No document at all is an empty value, not JSON's null.
      { key: "none", payload: null },
    ]);
    await lander.commit();
    expect(await ended(first.modelRunId)).toMatchObject({
      status: "succeeded",
      rows_inserted: String(Object.keys(documents).length + 1),
    });
    const landed = Object.fromEntries(
      (await rowsOf("landed/raw")).map((row) => [row.key, row.payload]),
    );
    expect(landed).toEqual({ ...documents, none: null });

    // The API answers again with one document changed and one new: the rest are not written.
    const next = await underWay("landed/raw");
    await landRows(next.transport, [
      ...Object.entries(documents).map(([key, payload]) => ({
        key,
        payload: key === "nested" ? { ...(payload as object), status: "delivered" } : payload,
      })),
      { key: "none", payload: null },
      { key: "new", payload: { id: "VSD-800001" } },
    ]);
    expect(await ended(next.modelRunId)).toMatchObject({
      status: "succeeded",
      rows_inserted: "1",
      rows_updated: "1",
    });
    const merged = Object.fromEntries(
      (await rowsOf("landed/raw")).map((row) => [row.key, row.payload]),
    );
    expect(merged.nested).toMatchObject({ id: "VSD-800000", status: "delivered" });
    expect(merged.new).toEqual({ id: "VSD-800001" });
  });
});
