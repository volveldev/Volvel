import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { foldAllChanges } from "./kernel/data/marks.js";
import { reapDeadRuns } from "./kernel/execution/runs.js";
import { fireDueSchedules } from "./kernel/execution/triggers.js";
import {
  advancePipelineRun,
  finishLostModelRun,
  MODELS_QUEUE,
  runModelJobs,
  settleModelJobs,
  startChangedModels,
} from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The runner of models (#401, decision 0014): a pipeline run of a model and what reads it, in
 * order, on the `models` queue; Blocked when an input's model failed; one run of a model at a
 * time; the workspace's limit; schedules, inputs changed (debounced), pauses of a model and a
 * folder; the run log, cancel and retry.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tenant: string;
let dev: string;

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
  columns: { amount: { type: "integer" }, region: { type: "text" } },
});
const models = new Map<string, BundleManifest>();

async function deploy(given: BundleManifest[]) {
  for (const one of given) models.set(one.path, one);
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [ORDERS, ...models.values()],
    code: "",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  // A bundle the same as one stored before is that one.
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  const deployed = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
}

/** Runs the `models` step until nothing is queued or running, as the background loop would. */
async function drain(most = 50) {
  for (let i = 0; i < most; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const going = await t.db
      .selectFrom("model_run")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("status", "in", ["queued", "running"])
      .executeTakeFirst();
    if (!going) {
      await runModelJobs(t.kernel);
      return;
    }
  }
  throw new Error("the model runs did not end");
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

const statuses = (runs: Any[]) => Object.fromEntries(runs.map((one) => [one.path, one.status]));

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
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "dev",
      name: "Dev",
      type: "dev",
      triggersPaused: false,
    })
  ).body.id;
  await deploy([
    // A cascade of three: orders -> sales/by-region -> sales/top -> sales/report.
    manifest("model", "sales/by-region", {
      sql: "select region, sum(amount) as total from orders group by region",
    }),
    manifest("model", "sales/top", {
      sql: 'select region, total from "sales/by-region" where total > 0',
    }),
    manifest("model", "sales/report", {
      sql: 'select count(*) as regions from "sales/top"',
    }),
    // Beside it, a model that reads orders alone.
    manifest("model", "ops/count", { sql: "select count(*) as n from orders" }),
  ]);
  const orders = await alice.post(`${ws()}/rows/orders`, {
    rows: [
      { amount: 10, region: "north" },
      { amount: 7, region: "south" },
    ],
  });
  expect(orders.status, JSON.stringify(orders.body)).toBe(201);
});

afterAll(async () => {
  await settleModelJobs(t?.kernel);
  await t?.stop();
});

describe("a run by hand", () => {
  test("runs a cascade of three in order, and records where it came from", async () => {
    const asked = await start({ model: "sales/by-region", downstream: true });
    expect(asked).toMatchObject({
      status: "running",
      model: "sales/by-region",
      downstream: true,
      trigger: "manual",
      from: "console",
    });
    const before = await pipelineRun(asked.id);
    expect(before.modelRuns.map((one) => one.path)).toEqual([
      "sales/by-region",
      "sales/top",
      "sales/report",
    ]);
    // Only the first may start: the others wait for the tables they read.
    expect(statuses(before.modelRuns)).toEqual({
      "sales/by-region": "queued",
      "sales/top": "waiting",
      "sales/report": "waiting",
    });
    const started = performance.now();
    await drain();
    const took = Math.round(performance.now() - started);
    const after = await pipelineRun(asked.id);
    expect(after.pipelineRun.status).toBe("succeeded");
    expect(after.pipelineRun.counts).toEqual({ succeeded: 3 });
    const [first, second, third] = after.modelRuns;
    // Each started after the one it reads had ended.
    expect(new Date(second.startedAt) >= new Date(first.finishedAt)).toBe(true);
    expect(new Date(third.startedAt) >= new Date(second.finishedAt)).toBe(true);
    expect(third.rows).toMatchObject({ inserted: 1 });
    // The derived table's page reads the same runs, with what started them (#408).
    const table = await alice.get(`${ws()}/tables/sales/report`);
    expect(table.status, JSON.stringify(table.body)).toBe(200);
    expect(table.body.model.runs[0]).toMatchObject({
      pipelineRunId: asked.id,
      status: "succeeded",
      trigger: "manual",
      from: "console",
    });
    console.log(`measure: a cascade of 3 models ran in ${took} ms from start to end`);
  });

  test("the same start sent four times at once makes one run, and each answers with it (#1031)", async () => {
    await Promise.all(Array.from({ length: 8 }, () => alice.get(`${ws()}/pipeline-runs`)));
    for (let round = 0; round < 5; round += 1) {
      const sent = await Promise.all(
        Array.from({ length: 4 }, () =>
          alice.post(`${ws()}/models/run`, {
            model: "ops/count",
            idempotencyKey: `at-once-${round}`,
          }),
        ),
      );
      expect(sent.map((one) => one.status)).not.toContain(409);
      expect(new Set(sent.map((one) => one.body.pipelineRun?.id)).size).toBe(1);
      await drain();
    }
  });

  test("the CLI is said to be the CLI, and `to` runs only the models on the path", async () => {
    const started = await alice.upload(
      `${ws()}/models/run`,
      JSON.stringify({ model: "sales/by-region", to: ["sales/top"] }),
      "application/json",
      { "x-volvel-client": "cli" },
    );
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    expect(started.body.pipelineRun.from).toBe("cli");
    const run = await pipelineRun(started.body.pipelineRun.id);
    expect(run.modelRuns.map((one) => one.path)).toEqual(["sales/by-region", "sales/top"]);
    await drain();
    // A model that is not downstream of the one asked for is refused, with words.
    const refused = await alice.post(`${ws()}/models/run`, {
      model: "sales/top",
      to: ["ops/count"],
    });
    expect(refused.status).toBe(400);
    expect(refused.body.detail ?? refused.body.title).toMatch(/does not read/);
    const missing = await alice.post(`${ws()}/models/run`, { model: "nope" });
    expect(missing.status).toBe(404);
  });

  test("a model that fails blocks what reads it, and the others go on", async () => {
    // A test of the rows that cannot hold: no total is above a million.
    await deploy([
      manifest("model", "sales/top", {
        sql: 'select region, total from "sales/by-region" where total > 0',
        tests: [{ type: "accepted_values", column: "region", values: ["east"] }],
      }),
    ]);
    const asked = await start({ model: "sales/by-region", downstream: true });
    await drain();
    const run = await pipelineRun(asked.id);
    expect(statuses(run.modelRuns)).toEqual({
      "sales/by-region": "succeeded",
      "sales/top": "tests_failed",
      "sales/report": "blocked",
    });
    expect(run.pipelineRun.status).toBe("failed");
    expect(run.pipelineRun.error).toMatch(/sales\/top/);
    expect(run.modelRuns[2].error.message).toMatch(/"sales\/top", which it reads, did not succeed/);
    // The failure is alerted as a flow's is, when the workspace asks for alerts: none here.
    // Retry runs the same again, and says what it retries.
    await deploy([
      manifest("model", "sales/top", {
        sql: 'select region, total from "sales/by-region" where total > 0',
      }),
    ]);
    const retried = await alice.post(`${ws()}/pipeline-runs/${asked.id}/retry`);
    expect(retried.status, JSON.stringify(retried.body)).toBe(201);
    expect(retried.body.pipelineRun).toMatchObject({ retryOf: asked.id, trigger: "retry" });
    await drain();
    expect((await pipelineRun(retried.body.pipelineRun.id)).pipelineRun.status).toBe("succeeded");
  });

  test("a retry runs what failed, one model, or one model and what reads it in the run (#406)", async () => {
    await deploy([
      manifest("model", "sales/top", {
        sql: 'select region, total from "sales/by-region" where total > 0',
        tests: [{ type: "accepted_values", column: "region", values: ["east"] }],
      }),
    ]);
    const asked = await start({ model: "sales/by-region", downstream: true });
    await drain();
    expect((await pipelineRun(asked.id)).pipelineRun.status).toBe("failed");
    const retry = (body?: Record<string, unknown>) =>
      alice.post(`${ws()}/pipeline-runs/${asked.id}/retry`, body);

    // What failed: the model whose tests failed and the one it blocked, not the one that succeeded.
    const failed = await retry({ only: "failed" });
    expect(failed.status, JSON.stringify(failed.body)).toBe(201);
    expect(failed.body.pipelineRun).toMatchObject({
      retryOf: asked.id,
      trigger: "retry",
      models: ["sales/top", "sales/report"],
      triggerDetail: { retryOf: asked.id, only: "failed" },
    });
    let run = await pipelineRun(failed.body.pipelineRun.id);
    expect(run.modelRuns.map((one) => one.path)).toEqual(["sales/top", "sales/report"]);
    // The second still waits for the first in the new run, and is blocked by it again.
    expect(run.modelRuns[1].after).toEqual([run.modelRuns[0].id]);
    await drain();
    run = await pipelineRun(failed.body.pipelineRun.id);
    expect(statuses(run.modelRuns)).toEqual({
      "sales/top": "tests_failed",
      "sales/report": "blocked",
    });

    // From one model, with what reads it in the run.
    const below = await retry({ model: "sales/top", downstream: true });
    expect(below.status, JSON.stringify(below.body)).toBe(201);
    run = await pipelineRun(below.body.pipelineRun.id);
    expect(run.modelRuns.map((one) => one.path)).toEqual(["sales/top", "sales/report"]);
    await drain();

    // One model alone.
    const alone = await retry({ model: "sales/by-region" });
    expect(alone.status, JSON.stringify(alone.body)).toBe(201);
    run = await pipelineRun(alone.body.pipelineRun.id);
    expect(run.modelRuns.map((one) => one.path)).toEqual(["sales/by-region"]);
    await drain();

    // Refused, with words: a model not in the run, both at once, downstream from nothing.
    expect((await retry({ model: "ops/count" })).status).toBe(404);
    expect((await retry({ only: "failed", model: "sales/top" })).status).toBe(400);
    expect((await retry({ downstream: true })).status).toBe(400);
    // A run in which nothing failed has nothing to retry of what failed.
    const fine = await start({ model: "ops/count" });
    await drain();
    const none = await alice.post(`${ws()}/pipeline-runs/${fine.id}/retry`, { only: "failed" });
    expect(none.status).toBe(409);

    // Put back as the other tests found it.
    await deploy([
      manifest("model", "sales/top", {
        sql: 'select region, total from "sales/by-region" where total > 0',
      }),
    ]);
  });
});

describe("one at a time, and the workspace's limit", () => {
  test("two starts of a model run one after the other; at most two model runs run at once", async () => {
    // Four starts at once: two of the same model, two of others.
    const [a, b, c, d] = await Promise.all([
      start({ model: "sales/by-region" }),
      start({ model: "sales/by-region" }),
      start({ model: "ops/count" }),
      start({ model: "sales/report" }),
    ]);
    // Started at once, a start may find the other holding the model: it is moved on again.
    // Either may be the one that got there first.
    await advancePipelineRun(t.kernel, a.id);
    await advancePipelineRun(t.kernel, b.id);
    const both = [(await pipelineRun(a.id)).modelRuns[0], (await pipelineRun(b.id)).modelRuns[0]];
    const going = both.find((one) => one.status === "queued");
    const behind = both.find((one) => one.status === "waiting");
    // The second run of the same model waits behind the first, and says which.
    expect(going).toBeDefined();
    expect(behind?.waitingFor).toBe(going?.id);

    // Claims as the loop makes them, while every replica's limit allows: the group's limit holds.
    const claimed: Any[] = [];
    for (let i = 0; i < 5; i += 1) {
      const job = await t.kernel.queue.claim(MODELS_QUEUE);
      if (job) claimed.push(job);
    }
    console.log(
      `measure: 4 concurrent starts, ${claimed.length} jobs claimable at once (workspace limit 2)`,
    );
    expect(claimed).toHaveLength(2);
    for (const job of claimed) await t.kernel.queue.fail(MODELS_QUEUE, job.id, {});
    // Their runs, given back, are closed as lost, and the rest go on.
    for (const job of claimed) await finishLostModelRun(t.kernel, job.data.modelRunId);
    await reapDeadRuns(t.kernel);
    await drain();
    for (const one of [a, b, c, d]) {
      const run = await pipelineRun(one.id);
      expect(run.pipelineRun.finishedAt).not.toBeNull();
    }
    const after = await pipelineRun(b.id);
    expect(["succeeded", "failed"]).toContain(after.modelRuns[0].status);
  });

  test("a tenant admin changes the limit in the workspace's settings, and the runner takes it without a restart (#491)", async () => {
    expect((await alice.get(ws())).body.modelRunsAtOnce).toBe(2);
    expect((await alice.patch(ws(), { modelRunsAtOnce: 11 })).status).toBe(400);
    expect((await alice.patch(ws(), { modelRunsAtOnce: 0 })).status).toBe(400);
    const changed = await alice.patch(ws(), { modelRunsAtOnce: 3 });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.modelRunsAtOnce).toBe(3);
    // Audited as the other settings are.
    const audit = await alice.get(`/tenants/${tenant}/audit?action=workspace.updated`);
    expect(audit.body.items[0]).toMatchObject({ details: { modelRunsAtOnce: 3 } });
    // What the graph shows is what the runner uses.
    expect((await alice.get(`${ws()}/models/status`)).body.runsAtOnce).toBe(3);

    // Three models that read nothing of each other, started at once: all three may run.
    const runs = await Promise.all([
      start({ model: "sales/by-region" }),
      start({ model: "ops/count" }),
      start({ model: "sales/report" }),
    ]);
    for (const one of runs) await advancePipelineRun(t.kernel, one.id);
    const claimed: Any[] = [];
    for (let i = 0; i < 5; i += 1) {
      const job = await t.kernel.queue.claim(MODELS_QUEUE);
      if (job) claimed.push(job);
    }
    expect(claimed).toHaveLength(3);
    for (const job of claimed) await t.kernel.queue.fail(MODELS_QUEUE, job.id, {});
    for (const job of claimed) await finishLostModelRun(t.kernel, job.data.modelRunId);
    await drain();
    expect((await alice.patch(ws(), { modelRunsAtOnce: 2 })).status).toBe(200);
  });

  test("cancel stops what waits, and says so", async () => {
    const asked = await start({ model: "sales/by-region", downstream: true });
    const cancelled = await alice.post(`${ws()}/pipeline-runs/${asked.id}/cancel`);
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    await drain();
    const run = await pipelineRun(asked.id);
    expect(run.pipelineRun.status).toBe("cancelled");
    expect(new Set(run.modelRuns.map((one) => one.status))).toEqual(new Set(["cancelled"]));
    // Cancelled again once it has ended, as a reset that listed it a moment before does: it is
    // answered as it is, not with a 500 error (#786).
    const again = await alice.post(`${ws()}/pipeline-runs/${asked.id}/cancel`);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.pipelineRun.status).toBe("cancelled");
  });
});

describe("triggers", () => {
  test("a schedule runs the model and what reads it, and skips while one waits", async () => {
    await deploy([
      manifest("model", "sales/by-region", {
        sql: "select region, sum(amount) as total from orders group by region",
        triggers: [{ type: "schedule", cron: "*/5 * * * *" }],
      }),
    ]);
    await t.db
      .updateTable("trigger_state")
      .set({ next_fire_at: new Date(Date.now() - 1000) })
      .where("workspace_id", "=", dev)
      .where("target_kind", "=", "model")
      .execute();
    expect(await fireDueSchedules(t.kernel)).toBe(1);
    const runs = await alice.get(`${ws()}/pipeline-runs?model=sales/report`);
    const latest = runs.body.items[0];
    expect(latest).toMatchObject({ trigger: "schedule", from: "trigger", downstream: true });
    // Due again while that one waits: passed over, said on the trigger.
    await t.db
      .updateTable("trigger_state")
      .set({ next_fire_at: new Date(Date.now() - 1000) })
      .where("workspace_id", "=", dev)
      .where("target_kind", "=", "model")
      .execute();
    await fireDueSchedules(t.kernel);
    const state = await t.db
      .selectFrom("trigger_state")
      .select("config")
      .where("workspace_id", "=", dev)
      .where("target_kind", "=", "model")
      .executeTakeFirstOrThrow();
    expect(state.config.lastSkipReason).toBe("overlap");
    await drain();
  });

  test("a folder's pause holds the schedule; a person's run still runs", async () => {
    const paused = await alice.put(`${ws()}/models/pauses/sales`, { reason: "Checking" });
    expect(paused.status, JSON.stringify(paused.body)).toBe(204);
    const status = await alice.get(`${ws()}/models/status`);
    const model = status.body.models.find((one: Any) => one.path === "sales/by-region");
    expect(model).toMatchObject({ paused: true, pausedBy: "folder" });
    expect(status.body.pausedFolders).toEqual(["sales"]);
    // Who paused it and when, for the pipeline's page (#676).
    expect(status.body.pipelinePauses).toEqual([
      { path: "sales", at: expect.any(String), byName: expect.any(String), reason: "Checking" },
    ]);
    await t.db
      .updateTable("trigger_state")
      .set({ next_fire_at: new Date(Date.now() - 1000) })
      .where("workspace_id", "=", dev)
      .where("target_kind", "=", "model")
      .execute();
    expect(await fireDueSchedules(t.kernel)).toBe(0);
    const asked = await start({ model: "sales/by-region", downstream: true });
    const run = await pipelineRun(asked.id);
    // Asked for, it runs; what would run after it by itself is held.
    expect(statuses(run.modelRuns)).toMatchObject({
      "sales/by-region": "queued",
      "sales/top": "skipped",
      "sales/report": "skipped",
    });
    await drain();
    expect((await pipelineRun(asked.id)).pipelineRun.status).toBe("succeeded");
    expect((await alice.delete(`${ws()}/models/pauses/sales`)).status).toBe(204);
  });

  test("inputs changed waits for the writes to be quiet, then runs once", async () => {
    await deploy([
      manifest("model", "ops/count", {
        sql: "select count(*) as n from orders",
        triggers: [{ type: "inputs", quietSeconds: 60, longestWaitSeconds: 600 }],
      }),
    ]);
    await start({ model: "ops/count" });
    await drain();
    const runsOf = async () =>
      (await alice.get(`${ws()}/pipeline-runs?model=ops/count&limit=200`)).body.items.length;
    const before = await runsOf();
    // A burst of writes, each its own statement, as a busy app makes them.
    const burst = 50;
    for (let i = 0; i < burst; i += 1) {
      await alice.post(`${ws()}/rows/orders`, { rows: [{ amount: i, region: "east" }] });
    }
    await foldAllChanges(t.kernel);
    const now = Date.now();
    // Still changing: nothing starts.
    expect(await startChangedModels(t.kernel, new Date(now + 5_000))).toBe(0);
    expect(await startChangedModels(t.kernel, new Date(now + 30_000))).toBe(0);
    // Quiet for its wait: one run, for the whole burst.
    expect(await startChangedModels(t.kernel, new Date(now + 61_000))).toBe(1);
    await drain();
    expect(await startChangedModels(t.kernel, new Date(now + 62_000))).toBe(0);
    expect(await runsOf()).toBe(before + 1);
    console.log(`measure: ${burst} writes in a burst started 1 run of the model, after its wait`);
    const status = await alice.get(`${ws()}/models/status?model=ops/count`);
    expect(status.body.models[0]).toMatchObject({ inputsChanged: false, triggers: ["inputs"] });
  });

  test("inputs changed runs at the longest wait when the writes never stop", async () => {
    await alice.post(`${ws()}/rows/orders`, { rows: [{ amount: 1, region: "east" }] });
    await foldAllChanges(t.kernel);
    const now = Date.now();
    expect(await startChangedModels(t.kernel, new Date(now))).toBe(0);
    // Changes keep coming: the last is always recent.
    await alice.post(`${ws()}/rows/orders`, { rows: [{ amount: 2, region: "east" }] });
    await foldAllChanges(t.kernel);
    expect(await startChangedModels(t.kernel, new Date(now + 601_000))).toBe(1);
    await drain();
  });

  test("the status lists the next runs, merged across the schedules; a pause empties them (#671)", async () => {
    await deploy([
      manifest("model", "next/both", {
        sql: "select count(*) as n from orders",
        triggers: [
          { type: "schedule", cron: "0 * * * *", timezone: "America/Los_Angeles" },
          { type: "schedule", cron: "30 6 * * 1-5", timezone: "America/Los_Angeles" },
          // The same minute as the first: given once.
          { type: "schedule", cron: "0 6 * * *", timezone: "America/Los_Angeles" },
          { type: "inputs" },
        ],
      }),
      manifest("model", "next/by-hand", { sql: "select 1 as one" }),
    ]);
    const status = async (model: string) =>
      (await alice.get(`${ws()}/models/status?model=${model}`)).body.models[0] as Any;
    const both = await status("next/both");
    expect(both.nextRuns).toHaveLength(5);
    expect(new Set(both.nextRuns).size).toBe(5);
    expect([...both.nextRuns].sort()).toEqual(both.nextRuns);
    expect(both.nextRunAt).toBe(both.nextRuns[0]);
    expect(both.waitsForInputs).toBe(true);
    // The draft's preview of the same triggers gives the same times.
    const draft = await alice.post(`${ws()}/models/next-runs`, {
      triggers: models.get("next/both")?.body.triggers,
    });
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    expect(draft.body).toEqual({ nextRuns: both.nextRuns, problems: [] });

    expect(await status("next/by-hand")).toMatchObject({
      nextRunAt: null,
      nextRuns: [],
      waitsForInputs: false,
    });

    expect(
      (await alice.put(`${ws()}/models/pauses/next/both`, { reason: "Checking" })).status,
    ).toBe(204);
    expect(await status("next/both")).toMatchObject({
      paused: true,
      pausedBy: "model",
      nextRunAt: null,
      nextRuns: [],
    });
    expect((await alice.delete(`${ws()}/models/pauses/next/both`)).status).toBe(204);
    expect((await status("next/both")).nextRuns).toHaveLength(5);
  });

  test("a draft's next runs: a bad cron is a problem on its trigger, and the others still give times (#671)", async () => {
    const answer = await alice.post(`${ws()}/models/next-runs`, {
      triggers: [
        { type: "manual" },
        { type: "schedule", cron: "61 * * * *" },
        { type: "schedule", cron: "0 6 * * *", timezone: "Europe/Berlin" },
        { type: "inputs" },
      ],
      count: 2,
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.problems).toEqual([
      {
        index: 1,
        message:
          '"61 * * * *" is not a usable cron expression: Constraint error, got value 61 expected range 0-59',
      },
    ]);
    expect(answer.body.nextRuns).toHaveLength(2);
    // 06:00 in Berlin is 04:00 or 05:00 in UTC, by the season.
    for (const one of answer.body.nextRuns) expect(one).toMatch(/T0[45]:00:00\.000Z$/);
    // The same cron, deployed, is refused in the same words.
    const unsigned = {
      formatVersion: 1 as const,
      sdkVersion: "0.5.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: [
        ORDERS,
        ...models.values(),
        manifest("model", "next/bad", {
          sql: "select 1 as one",
          triggers: [{ type: "schedule", cron: "61 * * * *" }],
        }),
      ],
      code: "",
    };
    const stored = await alice.post(`${ws()}/bundles`, {
      ...unsigned,
      digest: bundleDigest(unsigned),
    });
    const deployed = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
    expect(deployed.status).toBe(400);
    expect(deployed.body.errors).toContainEqual({
      path: "/body/triggers",
      message: answer.body.problems[0].message,
    });
    // More than ten is refused; none is five.
    expect((await alice.post(`${ws()}/models/next-runs`, { triggers: [], count: 11 })).status).toBe(
      400,
    );
    expect(
      (
        await alice.post(`${ws()}/models/next-runs`, {
          triggers: [{ type: "schedule", cron: "* * * * *" }],
        })
      ).body.nextRuns,
    ).toHaveLength(5);
  });
});

describe("the run log and live updates", () => {
  test("pipeline runs are kind `model` in the activity, filtered by folder and table", async () => {
    const all = await alice.get(`${ws()}/activity?kind=model&limit=200`);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.items.length).toBeGreaterThan(3);
    expect(all.body.items.every((one: Any) => one.kind === "model")).toBe(true);
    const folder = await alice.get(`${ws()}/activity?folder=ops&limit=200`);
    expect(folder.body.items.every((one: Any) => one.target === "ops/count")).toBe(true);
    const table = await alice.get(`${ws()}/activity?table=sales/report&limit=200`);
    expect(table.body.items.length).toBeGreaterThan(0);
    expect(table.body.items.every((one: Any) => one.kind === "model")).toBe(true);
    const mixed = await alice.get(`${ws()}/activity?limit=200`);
    expect(new Set(mixed.body.items.map((one: Any) => one.kind)).has("model")).toBe(true);
  });

  test("the database announces each change of status of a pipeline run and a model run", async () => {
    const heard: Any[] = [];
    const unsubscribe = await t.kernel.stream.subscribe({
      tenantId: tenant,
      may: new Map([[dev, { scripts: false, flows: false, models: true }]]),
      principal: "test:stream",
      send: (_event, data) => heard.push(data),
    });
    const asked = await start({ model: "ops/count" });
    await drain();
    for (
      let i = 0;
      i < 50 && !heard.some((one) => one.k === "pipeline_run" && one.s === "succeeded");
      i += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (unsubscribe) unsubscribe();
    expect(heard).toContainEqual(
      expect.objectContaining({ k: "pipeline_run", id: asked.id, s: "succeeded", p: "ops/count" }),
    );
    expect(heard).toContainEqual(
      expect.objectContaining({ k: "model_run", pipeline: asked.id, s: "running" }),
    );
  });

  test("search finds a pipeline run by its ID", async () => {
    const asked = await start({ model: "ops/count" });
    await drain();
    const found = await alice.get(`/tenants/${tenant}/search?q=${asked.id.slice(0, 13)}`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body.items).toContainEqual(
      expect.objectContaining({ kind: "pipeline_run", id: asked.id }),
    );
  });

  test("a model run whose replica stopped is closed by what its write left", async () => {
    const asked = await start({ model: "ops/count" });
    const run = (await pipelineRun(asked.id)).modelRuns[0];
    await finishLostModelRun(t.kernel, run.id);
    const lost = await pipelineRun(asked.id);
    expect(lost.modelRuns[0]).toMatchObject({ status: "failed", error: { code: "lost" } });
    await advancePipelineRun(t.kernel, asked.id);
    expect((await pipelineRun(asked.id)).pipelineRun.status).toBe("failed");
    await drain();
  });
});
