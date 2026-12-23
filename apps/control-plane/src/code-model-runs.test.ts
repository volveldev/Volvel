import { setTimeout as sleep } from "node:timers/promises";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { failUntakenModelRuns, startModelPreview, tellOfWaits } from "./kernel/code-models.js";
import { sweepLanding } from "./kernel/data/landing.js";
import {
  type ClaimedRun,
  claimRun,
  putBackRun,
  queueName,
  reapDeadRuns,
} from "./kernel/execution/runs.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Code model runs (#517, decision 0017 §4–§6): a code model's turn in a pipeline run goes to a
 * worker as a run bound to its model run; the worker checks and lands its rows, and the platform
 * writes them as it writes a SQL model's. What reads it waits for it and is Blocked when it
 * fails; its failures are said in words; cancel, retries, a worker that dies and no worker at all.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tenant: string;
let dev: string;
let url: string;
let token: string;
let worker: Worker | undefined;
let working: Promise<unknown> | undefined;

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
const orders = (path: string): BundleManifest => ({
  ...manifest("table", path, {
    columns: { amount: { type: "integer" }, region: { type: "text" } },
  }),
  key: "orders",
});
const ORDERS = orders("orders");
const OUTPUT = {
  type: "object",
  properties: { region: { type: "string" }, amount: { type: "integer" } },
  "x-order": ["region", "amount"],
};
const codeModel = (path: string, entry: string, more: Record<string, unknown> = {}) =>
  manifest("model", path, {
    language: "typescript",
    entry,
    output: OUTPUT,
    reads: ["orders"],
    ...more,
  });

const MODELS = [
  codeModel("shop/feed", "feed"),
  manifest("model", "shop/totals", {
    sql: 'select region, sum(amount) as total from "shop/feed" group by region',
  }),
  codeModel("shop/broken", "broken"),
  manifest("model", "shop/after-broken", { sql: 'select count(*) as n from "shop/broken"' }),
  codeModel("shop/mismatch", "mismatch"),
  codeModel("shop/slow", "slow"),
  codeModel("shop/flaky", "flaky", { retries: { limit: 1, delaySeconds: 0, backoff: false } }),
  codeModel("shop/writer", "writer"),
  codeModel("shop/stray", "stray", { reads: [] }),
];

/**
 * The bundle's code: code models as `defineModel` makes them, `{ output, rows }`, with an output
 * that checks as zod's `safeParse` does, so the runner's check is the one exercised.
 */
const CODE = `
const fields = { region: "string", amount: "number" };
const output = {
  safeParse(row) {
    for (const [name, type] of Object.entries(fields)) {
      const value = row[name];
      if (value !== null && value !== undefined && typeof value !== type) {
        return { success: false, error: { issues: [{ path: [name], message: "Invalid input: expected " + type + ", received " + typeof value }] } };
      }
    }
    return { success: true, data: { region: row.region ?? null, amount: row.amount ?? null } };
  },
};
export const feed = {
  output,
  async *rows(ctx) {
    const orders = await ctx.table("orders").find({ limit: 100 });
    console.log("read " + orders.length + " orders");
    for (const order of orders) yield { region: order.region, amount: order.amount * 2, ignored: true };
  },
};
export const broken = {
  output,
  async *rows() {
    yield { region: "north", amount: 1 };
    throw new Error("the feed is down");
  },
};
export const mismatch = {
  output,
  async *rows() {
    yield { region: "north", amount: 1 };
    yield { region: "south", amount: "12,50" };
  },
};
export const slow = {
  output,
  async *rows(ctx) {
    yield { region: "north", amount: 1 };
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 120000);
      ctx.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); });
    });
  },
};
export const flaky = {
  output,
  async *rows(ctx) {
    if (ctx.run.attempt === 1) {
      yield { region: "first", amount: 1 };
      throw new Error("the first try fails");
    }
    yield { region: "second", amount: 2 };
  },
};
export const writer = {
  output,
  async *rows(ctx) {
    await ctx.table("orders").insert({ region: "west", amount: 1 });
    yield { region: "west", amount: 1 };
  },
};
export const stray = {
  output,
  async *rows(ctx) {
    await ctx.table("orders").find();
    yield { region: "west", amount: 1 };
  },
};
`;

async function deploy(given: BundleManifest[], table = ORDERS) {
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.13.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [table, ...given],
    code: CODE,
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  const deployed = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
}

async function start(body: Record<string, unknown>) {
  const started = await alice.post(`${ws()}/models/run`, body);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  return started.body.pipelineRun as Any;
}

async function pipelineRun(id: string) {
  const found = await alice.get(`${ws()}/pipeline-runs/${id}`);
  expect(found.status, JSON.stringify(found.body)).toBe(200);
  return found.body as { pipelineRun: Any; modelRuns: Any[] };
}

const byPath = (runs: Any[]) => Object.fromEntries(runs.map((one) => [one.path, one]));

/** Runs the `models` step, and lets the worker work, until the pipeline run has ended. */
async function finished(id: string, seconds = 60) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const run = await pipelineRun(id);
    if (run.pipelineRun.finishedAt) return run;
    await sleep(100);
  }
  throw new Error(`the pipeline run did not end: ${JSON.stringify(await pipelineRun(id))}`);
}

/** A call to the worker protocol, as a worker makes it. */
async function asWorker(method: string, path: string, body?: unknown) {
  const response = await fetch(`${url}/api/v1/worker${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

async function tableRows(path: string) {
  const found = await alice.get(`${ws()}/rows/${path}?limit=100`);
  expect(found.status, JSON.stringify(found.body)).toBe(200);
  return (found.body.items as Any[])
    .map((row) => ({ region: row.region, amount: Number(row.amount) }))
    .sort((a, b) => a.region.localeCompare(b.region));
}

beforeAll(async () => {
  t = await startTestApp();
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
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
      triggersPaused: false,
    })
  ).body.id;
  await deploy(MODELS);
  const added = await alice.post(`${ws()}/rows/orders`, {
    rows: [
      { amount: 10, region: "north" },
      { amount: 7, region: "south" },
    ],
  });
  expect(added.status, JSON.stringify(added.body)).toBe(201);
  const credential = await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "models" });
  expect(credential.status, JSON.stringify(credential.body)).toBe(201);
  token = credential.body.token;
}, 60_000);

afterAll(async () => {
  worker?.stop();
  await working;
  await settleModelJobs(t?.kernel);
  await t?.stop();
});

describe("before any worker runs", () => {
  test("a code model waits for a worker, and fails in words after ten minutes; what reads it is Blocked", async () => {
    const asked = await start({ model: "shop/feed", downstream: true });
    const waiting = byPath((await pipelineRun(asked.id)).modelRuns);
    expect(waiting["shop/feed"]).toMatchObject({
      status: "queued",
      work: { status: "queued", pool: null, attempt: 0, maxAttempts: 1 },
    });
    expect(waiting["shop/totals"].status).toBe("waiting");
    // Not yet: it has waited less than ten minutes.
    expect(await failUntakenModelRuns(t.kernel)).toBe(0);
    expect(await failUntakenModelRuns(t.kernel, new Date(Date.now() + 11 * 60_000))).toBe(1);
    const ended = await finished(asked.id);
    const runs = byPath(ended.modelRuns);
    expect(ended.pipelineRun.status).toBe("failed");
    expect(runs["shop/feed"]).toMatchObject({
      status: "failed",
      error: {
        code: "no_worker",
        message:
          "No worker of the default pool took this run in 10 minutes. Start a worker, or check the pool's name.",
      },
      work: { status: "cancelled" },
    });
    expect(runs["shop/totals"].status).toBe("blocked");
  });

  test("what is written while it waits for a worker is read by it, so it is no change afterwards", async () => {
    const asked = await start({ model: "shop/feed" });
    const marks = async () =>
      (
        await t.db
          .selectFrom("model_run")
          .select("input_marks")
          .where("pipeline_run_id", "=", asked.id)
          .executeTakeFirstOrThrow()
      ).input_marks?.orders as number;
    const queued = await marks();
    const row = await alice.post(`${ws()}/rows/orders`, { region: "late", amount: 1 });
    expect(row.status).toBe(201);
    const claimed = await asWorker("POST", "/claim", {
      workerId: "0190a0b0-0000-7000-8000-000000000001",
      waitSeconds: 0,
      kinds: ["run"],
    });
    expect(claimed.body.job.script.path).toBe("shop/feed");
    expect(await marks()).toBe(queued + 1);
    await alice.post(`${ws()}/pipeline-runs/${asked.id}/cancel`, {});
    const gone = await alice.delete(`${ws()}/row/${row.body.items[0].id}/orders`);
    expect(gone.status, JSON.stringify(gone.body)).toBe(204);
  });

  test("an input that is renamed while it waits is still marked again as it starts (#1335)", async () => {
    const asked = await start({ model: "shop/feed" });
    const marks = async () =>
      await t.db
        .selectFrom("model_run")
        .select(["input_marks", "table_marks"])
        .where("pipeline_run_id", "=", asked.id)
        .executeTakeFirstOrThrow();
    const queued = Object.entries((await marks()).table_marks ?? {});
    expect(queued).toHaveLength(1);
    const [table, count] = queued[0] as [string, number];
    const reading = (name: string) =>
      MODELS.map((one) =>
        one.body.reads ? { ...one, body: { ...one.body, reads: [name] } } : one,
      );
    await deploy(reading("sales"), orders("sales"));
    const row = await alice.post(`${ws()}/rows/sales`, { region: "late", amount: 1 });
    expect(row.status, JSON.stringify(row.body)).toBe(201);
    const claimed = await asWorker("POST", "/claim", {
      workerId: "0190a0b0-0000-7000-8000-000000000001",
      waitSeconds: 0,
      kinds: ["run"],
    });
    expect(claimed.body.job.script.path).toBe("shop/feed");
    expect(await marks()).toEqual({
      input_marks: { sales: count + 1 },
      table_marks: { [table]: count + 1 },
    });
    await alice.post(`${ws()}/pipeline-runs/${asked.id}/cancel`, {});
    const gone = await alice.delete(`${ws()}/row/${row.body.items[0].id}/sales`);
    expect(gone.status, JSON.stringify(gone.body)).toBe(204);
    await deploy(MODELS);
  });

  test("one that the connected workers do not take fails, and says so (#1206)", async () => {
    const asked = await start({ model: "shop/feed" });
    const later = new Date(Date.now() + 11 * 60_000);
    await t.db
      .updateTable("worker")
      .set({ last_seen_at: new Date(0) })
      .execute();
    const workerId = "0190a0b0-0000-7000-8000-000000000009";
    const claim = await asWorker("POST", "/claim", {
      workerId,
      waitSeconds: 0,
      kinds: ["test-connection"],
    });
    expect(claim.status).toBe(200);
    await t.db
      .updateTable("worker")
      .set({ last_seen_at: later })
      .where("id", "=", workerId)
      .execute();
    expect(await failUntakenModelRuns(t.kernel, later)).toBe(1);
    await t.db
      .updateTable("worker")
      .set({ last_seen_at: new Date(0) })
      .execute();
    expect((await pipelineRun(asked.id)).modelRuns[0].error).toMatchObject({
      code: "no_worker",
      message:
        "The connected workers of the default pool do not run code. Upgrade them, or start another worker.",
    });
  });

  test("one that waits for its turn waits on while a worker is there, and fails once none is", async () => {
    const limit = (modelRunsAtOnce: number | null) =>
      alice.patch(`/tenants/${tenant}/workspaces/${dev}`, { modelRunsAtOnce });
    const before = (await alice.get(`/tenants/${tenant}/workspaces/${dev}`)).body.modelRunsAtOnce;
    expect((await limit(1)).status).toBe(200);
    const claim = (n: number) =>
      asWorker("POST", "/claim", {
        workerId: `0190a0b0-0000-7000-8000-00000000000${n}`,
        waitSeconds: 0,
        kinds: ["run"],
      });
    const first = await start({ model: "shop/slow" });
    const second = await start({ model: "shop/feed" });
    try {
      expect((await claim(1)).body.job.script.path).toBe("shop/slow");
      // A second worker is there and asks for work: the workspace's limit holds the model back.
      expect((await claim(2)).body?.job ?? null).toBeNull();
      const later = new Date(Date.now() + 11 * 60_000);
      const heardAt = (at: Date) =>
        t.db
          .updateTable("worker")
          .set({ last_seen_at: at })
          .where("tenant_id", "=", tenant)
          .execute();
      // Eleven minutes on, both workers are still heard from.
      await heardAt(later);
      expect(await failUntakenModelRuns(t.kernel, later)).toBe(0);
      expect((await pipelineRun(second.id)).modelRuns[0].status).toBe("queued");
      // Neither was heard from in the ten minutes before.
      await heardAt(new Date(later.getTime() - 11 * 60_000));
      expect(await failUntakenModelRuns(t.kernel, later)).toBe(1);
    } finally {
      await alice.post(`${ws()}/pipeline-runs/${first.id}/cancel`, {});
      expect((await limit(before)).status).toBe(200);
    }
  });

  test("a person is told once that one waits for the file storage, and not for a worker", async () => {
    const teller = manifest("script", "tell", {
      entry: "feed",
      uses: { connections: [], secrets: [], variables: [] },
      input: { type: "object" },
      output: { type: "object" },
      timeoutSeconds: 30,
      retries: { limit: 0, delaySeconds: 0, backoff: false },
    });
    await deploy([...MODELS, teller]);
    const alertBy = (failureAlert: object) =>
      t.db
        .updateTable("workspace")
        .set({ failure_alert: JSON.stringify(failureAlert) })
        .where("id", "=", dev)
        .execute();
    await alertBy({ script: "tell" });
    const asked = await start({ model: "shop/feed" });
    try {
      const { id: credentialId } = await t.db
        .selectFrom("worker_credential")
        .select("id")
        .where("tenant_id", "=", tenant)
        .executeTakeFirstOrThrow();
      const scope = { credentialId, tenantId: tenant, workspaceId: null, pool: null };
      const claimed = await claimRun(t.kernel, scope, "0190a0b0-0000-7000-8000-000000000001");
      expect(claimed?.run.script_path).toBe("shop/feed");
      const model = async () => (await pipelineRun(asked.id)).modelRuns[0];
      expect((await model()).status).toBe("running");
      await putBackRun(t.kernel, claimed as ClaimedRun);
      expect(await model()).toMatchObject({ status: "queued", startedAt: null });
      const later = new Date(Date.now() + 31 * 60_000);
      expect(await tellOfWaits(t.kernel, later)).toBe(1);
      expect(await tellOfWaits(t.kernel, later)).toBe(0);
      const told = await t.db
        .selectFrom("run")
        .select("input")
        .where("workspace_id", "=", dev)
        .where("script_path", "=", "tell")
        .execute();
      expect(told.map((one) => (one.input as Any).run.error)).toEqual([
        '"shop/feed" has waited 30 minutes because the file storage does not answer. It starts when the storage answers. Check the file storage of this instance.',
      ]);
    } finally {
      await alertBy({});
      await alice.post(`${ws()}/pipeline-runs/${asked.id}/cancel`, {});
      await t.db
        .updateTable("run")
        .set({ status: "cancelled" })
        .where("workspace_id", "=", dev)
        .where("script_path", "=", "tell")
        .execute();
      await deploy(MODELS);
    }
  });

  /** Asks for a preview of the feed, as the editor does. */
  async function preview() {
    const workspace = await t.db
      .selectFrom("workspace")
      .select(["active_bundle_id", "tenant_id"])
      .where("id", "=", dev)
      .executeTakeFirstOrThrow();
    const member = await t.db
      .selectFrom("member")
      .select("id")
      .where("email", "=", "alice@acme.example")
      .executeTakeFirstOrThrow();
    const { runId } = await t.db.transaction().execute((trx) =>
      startModelPreview(t.kernel, trx, {
        workspace: { id: dev, tenantId: workspace.tenant_id },
        startedBy: { type: "member", id: member.id },
        path: "shop/feed",
        revision: 3,
        bundleId: workspace.active_bundle_id as string,
        body: { language: "typescript", entry: "feed", output: OUTPUT, reads: ["orders"] },
      }),
    );
    return { runId, member };
  }

  test("a preview that no worker takes, though one is there, says that they are busy", async () => {
    const { runId } = await preview();
    const later = new Date(Date.now() + 31_000);
    await t.db.updateTable("worker").set({ last_seen_at: later }).execute();
    expect(await failUntakenModelRuns(t.kernel, later)).toBe(1);
    await t.db
      .updateTable("worker")
      .set({ last_seen_at: new Date(0) })
      .execute();
    const ended = (await alice.get(`${ws()}/model-previews/${runId}`)).body;
    expect(ended.failure).toEqual({
      code: "busy",
      message:
        "The workers of the default pool did not take the preview in 30 seconds, because they are busy or a limit on runs is reached. Try again when other runs have ended.",
    });
  });

  test("a preview with no worker is canceled after thirty seconds, in words, and audited", async () => {
    const { runId, member } = await preview();
    expect(await failUntakenModelRuns(t.kernel)).toBe(0);
    expect(await failUntakenModelRuns(t.kernel, new Date(Date.now() + 31_000))).toBe(1);
    const run = await t.db
      .selectFrom("run")
      .select(["status", "error"])
      .where("id", "=", runId)
      .executeTakeFirstOrThrow();
    expect(run).toEqual({
      status: "cancelled",
      error: { message: "No worker of the default pool is running, so the preview cannot run." },
    });
    const audit = await alice.get(`/tenants/${tenant}/audit?action=model.previewed`);
    expect(audit.body.items[0]).toMatchObject({
      actorId: member.id,
      details: {
        model: "shop/feed",
        revision: 3,
        runId,
        ended: "cancelled",
        error: "No worker of the default pool is running, so the preview cannot run.",
      },
    });
    // The editor is told it in the same words, as no worker rather than a cancel (#526).
    const read = await alice.get(`${ws()}/model-previews/${runId}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.failure).toEqual({
      code: "no_worker",
      message: "No worker of the default pool is running, so the preview cannot run.",
    });
  });

  test("a worker that dies: the dead-letter path fails the model run, and its landing is dropped", async () => {
    const asked = await start({ model: "shop/feed" });
    // A worker takes it, opens its landing, then is never heard from again.
    const claimed = await asWorker("POST", "/claim", {
      workerId: "0190a0b0-0000-7000-8000-000000000001",
      waitSeconds: 0,
      kinds: ["run"],
    });
    expect(claimed.status, JSON.stringify(claimed.body)).toBe(200);
    const job = claimed.body.job;
    expect(job).toMatchObject({ model: true, script: { path: "shop/feed", entry: "feed" } });
    expect(job.preview).toBeUndefined();
    expect(job.timeoutSeconds).toBe(900);
    expect(job.memoryMb).toBe(512);
    const running = byPath((await pipelineRun(asked.id)).modelRuns)["shop/feed"];
    expect(running.status).toBe("running");
    const opened = await asWorker("POST", `/runs/${job.runId}/landing?attempt=${job.attempt}`, {});
    expect(opened.status, JSON.stringify(opened.body)).toBeLessThan(300);
    // The queue gives up on it, with no retries left: it goes to the dead letters.
    const run = await t.db
      .selectFrom("run")
      .select(["queue_job_id", "workspace_id"])
      .where("id", "=", job.runId)
      .executeTakeFirstOrThrow();
    await t.kernel.queue.fail(queueName(run.workspace_id), run.queue_job_id as string, {});
    await reapDeadRuns(t.kernel);
    const ended = await finished(asked.id);
    expect(byPath(ended.modelRuns)["shop/feed"]).toMatchObject({
      status: "failed",
      error: {
        code: "lost",
        message:
          "The code's worker stopped responding, or the code ran past its time limit, and it had no retries left. Nothing was written.",
      },
    });
    const sessions = await t.db
      .selectFrom("landing_session")
      .select("status")
      .where("model_run_id", "=", running.id)
      .execute();
    expect(sessions.map((one) => one.status)).toEqual(["dropped"]);
  });
});

describe("with a worker", () => {
  beforeAll(async () => {
    worker = new Worker({ url, token, claimWaitSeconds: 1 });
    working = worker.run();
  });

  test("runs in a cascade: the code's rows are checked, landed and written, and what reads it runs after", async () => {
    const asked = await start({ model: "shop/feed", downstream: true });
    const ended = await finished(asked.id);
    const runs = byPath(ended.modelRuns);
    expect(ended.pipelineRun.status).toBe("succeeded");
    expect(runs["shop/feed"]).toMatchObject({
      status: "succeeded",
      rows: { given: 2, inserted: 2, updated: 0, deleted: 0, read: { orders: 2 } },
      inputMarks: { orders: expect.any(Number) },
      work: { status: "succeeded", attempt: 1, maxAttempts: 1 },
      error: null,
    });
    expect(runs["shop/feed"].statement).toContain("vx_landing");
    expect(runs["shop/totals"].status).toBe("succeeded");
    expect(await tableRows("shop/feed")).toEqual([
      { region: "north", amount: 20 },
      { region: "south", amount: 14 },
    ]);
    // Its code's log, on the model run's page.
    const logs = await alice.get(
      `${ws()}/pipeline-runs/${asked.id}/models/${runs["shop/feed"].id}/logs`,
    );
    expect(logs.status, JSON.stringify(logs.body)).toBe(200);
    expect(logs.body.items.map((line: Any) => line.message)).toContain("read 2 orders");
    expect(logs.body.done).toBe(true);
    // A SQL model's run has none.
    const none = await alice.get(
      `${ws()}/pipeline-runs/${asked.id}/models/${runs["shop/totals"].id}/logs`,
    );
    expect(none.body).toEqual({ items: [], done: true });
    // The run log shows it once, as a model run: its worker's run is not a script's.
    const activity = await alice.get(`${ws()}/activity?limit=100`);
    expect(activity.status, JSON.stringify(activity.body)).toBe(200);
    const kinds = (activity.body.items as Any[]).map((one) => `${one.kind}:${one.target}`);
    expect(kinds).not.toContain("script:shop/feed");
    expect(kinds).toContain("model:shop/feed");
  });

  test("code that throws fails in its words, with its stack, keeps the rows, and blocks what reads it", async () => {
    const asked = await start({ model: "shop/broken", downstream: true });
    const ended = await finished(asked.id);
    const runs = byPath(ended.modelRuns);
    expect(runs["shop/broken"]).toMatchObject({
      status: "failed",
      error: { code: "code_failed", message: "The code failed: the feed is down" },
    });
    expect(runs["shop/broken"].error.stack).toMatch(/at /);
    expect(runs["shop/after-broken"].status).toBe("blocked");
    expect(ended.pipelineRun.error).toContain("the feed is down");
  });

  test("a row that does not match the output is named by its number and field", async () => {
    const ended = await finished((await start({ model: "shop/mismatch" })).id);
    expect(byPath(ended.modelRuns)["shop/mismatch"]).toMatchObject({
      status: "failed",
      error: {
        code: "output",
        message:
          "Row 2 does not match the model's output: `amount` Invalid input: expected number, received string.",
      },
    });
  });

  test("its code reads only what it declared, and never writes", async () => {
    const writer = byPath((await finished((await start({ model: "shop/writer" })).id)).modelRuns)[
      "shop/writer"
    ];
    expect(writer.status).toBe("failed");
    expect(writer.error.message).toContain("A model's code reads tables and never writes them");
    const stray = byPath((await finished((await start({ model: "shop/stray" })).id)).modelRuns)[
      "shop/stray"
    ];
    expect(stray.status).toBe("failed");
    expect(stray.error.message).toContain('declare "orders" in `reads`');
  });

  test("cancel stops the worker's attempt and drops its landing; the table keeps its rows", async () => {
    const asked = await start({ model: "shop/slow" });
    // Wait for the code to be running on the worker.
    const until = Date.now() + 20_000;
    let running: Any;
    while (Date.now() < until) {
      running = byPath((await pipelineRun(asked.id)).modelRuns)["shop/slow"];
      if (running.status === "running") break;
      await sleep(100);
    }
    expect(running.status).toBe("running");
    const cancelled = await alice.post(`${ws()}/pipeline-runs/${asked.id}/cancel`);
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    const ended = await finished(asked.id);
    expect(ended.pipelineRun.status).toBe("cancelled");
    expect(byPath(ended.modelRuns)["shop/slow"]).toMatchObject({
      status: "cancelled",
      work: { status: "cancelled" },
    });
    await sweepLanding(t.kernel);
    const sessions = await t.db
      .selectFrom("landing_session")
      .select(["status"])
      .where("model_run_id", "=", running.id)
      .execute();
    for (const one of sessions) expect(one.status).toBe("dropped");
  });

  test("a retry starts from nothing, with a landing session of its own; only its rows are written", async () => {
    const ended = await finished((await start({ model: "shop/flaky" })).id);
    const flaky = byPath(ended.modelRuns)["shop/flaky"];
    expect(flaky).toMatchObject({
      status: "succeeded",
      rows: { given: 1, inserted: 1 },
      work: { attempt: 2, maxAttempts: 2 },
    });
    expect(await tableRows("shop/flaky")).toEqual([{ region: "second", amount: 2 }]);
    const sessions = await t.db
      .selectFrom("landing_session")
      .select(["attempt", "status"])
      .where("model_run_id", "=", flaky.id)
      .orderBy("attempt")
      .execute();
    expect(sessions).toEqual([
      { attempt: 1, status: "dropped" },
      { attempt: 2, status: "written" },
    ]);
  });
});
