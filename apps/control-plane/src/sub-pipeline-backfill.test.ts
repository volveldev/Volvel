import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { backfillWords } from "./kernel/backfill.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { byPipelineWords } from "./kernel/tools/run-models.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A backfill of a parent pipeline (#797, decision 0031 §7): it covers every deployed model in it
 * and under it, as its run does (#763), in one pipeline run sliced by the range, in lineage order
 * across parent and children. A failure blocks only what reads it; a retry keeps the range; a
 * paused sub-pipeline is skipped.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tenant: string;
let dev: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;

const manifest = (
  kind: string,
  path: string,
  body: Record<string, unknown>,
  title?: string,
): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  ...(title ? { title } : {}),
  body,
});

const EVENTS = manifest("table", "events", {
  columns: { day: { type: "date" }, amount: { type: "integer" } },
});

/** The workspace's models; `ratio` fails its test on a day with no amount, unless `fixed`. */
const models = (fixed: boolean): BundleManifest[] => [
  manifest("folder", "rv/folder", {}, "Revenue"),
  manifest("folder", "rv/fc/folder", {}, "Forecast"),
  // The parent's own: each day's total, by day.
  manifest("model", "rv/daily", {
    sql: "select day, coalesce(sum(amount), 0) as total from events group by day",
    incremental: { by: "day" },
  }),
  // The sub-pipeline's, read by the parent's outlook: its test fails on a day with no amount.
  manifest("model", "rv/fc/ratio", {
    sql: fixed
      ? "select day, coalesce(sum(amount), 0) as total from events group by day"
      : "select day, sum(amount) as total from events group by day",
    incremental: { by: "day" },
    tests: [{ type: "not_null", column: "total" }],
  }),
  // The parent reads the sub-pipeline.
  manifest("model", "rv/outlook", {
    sql: 'select day, total from "rv/fc/ratio"',
    incremental: { by: "day" },
  }),
  // Two levels down, it reads the parent.
  manifest("model", "rv/fc/deep/doubled", {
    sql: 'select day, total * 2 as doubled from "rv/daily"',
    incremental: { by: "day" },
  }),
  // Not incremental: once, after the last slice of what it reads.
  manifest("model", "rv/summary", { sql: 'select count(*) as days from "rv/daily"' }),
  // Outside: it reads the parent, and runs only with downstream.
  manifest("model", "ops/report", { sql: 'select days from "rv/summary"' }),
  // A pipeline whose models read no day.
  manifest("model", "flat/all", { sql: "select count(*) as n from events" }),
];

async function deploy(fixed: boolean) {
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.13.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [EVENTS, ...models(fixed)],
    code: "",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  const deployed = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
}

/** Runs the `models` step until nothing is waiting, queued or running. */
async function drain() {
  for (let i = 0; i < 200; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const going = await t.db
      .selectFrom("model_run")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("status", "in", ["waiting", "queued", "running"])
      .executeTakeFirst();
    if (!going) return;
  }
  throw new Error("the model runs did not end");
}

const ask = (body: Record<string, unknown>) => alice.post(`${ws()}/models/run`, body);

async function start(body: Record<string, unknown>) {
  const started = await ask(body);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  return started.body.pipelineRun as Any;
}

async function check(body: Record<string, unknown>) {
  const checked = await ask({ ...body, check: true });
  expect(checked.status, JSON.stringify(checked.body)).toBe(200);
  return checked.body.plan as Any;
}

async function detail(id: string) {
  const found = await alice.get(`${ws()}/pipeline-runs/${id}`);
  expect(found.status, JSON.stringify(found.body)).toBe(200);
  return found.body as { pipelineRun: Any; modelRuns: Any[] };
}

/** Each model run's status, by its model and slice: "rv/daily 0". */
const statuses = (runs: Any[]) =>
  Object.fromEntries(
    runs.map((one) => [`${one.path}${one.slice ? ` ${one.slice.at}` : ""}`, one.status]),
  );

const pause = async (path: string) =>
  expect((await alice.put(`${ws()}/models/pauses/${path}`, {})).status).toBe(204);
const resume = async (path: string) =>
  expect((await alice.delete(`${ws()}/models/pauses/${path}`)).status).toBe(204);

/** Two days of March: the second has no amount. */
const TWO = { from: "2026-03-01", to: "2026-03-02" };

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
  await deploy(true);
  const rows = await alice.post(`${ws()}/rows/events`, {
    rows: [
      { day: "2026-03-01", amount: 5 },
      { day: "2026-03-02", amount: null },
    ],
  });
  expect(rows.status, JSON.stringify(rows.body)).toBe(201);
  // Each model's table made once, so a backfill has columns to slice by.
  await start({ pipeline: "rv" });
  await drain();
});

afterAll(async () => {
  await settleModelJobs(t?.kernel);
  await t?.stop();
});

describe("a backfill of a parent pipeline", () => {
  test("its check covers every model under it, sliced, grouped by pipeline, with its words", async () => {
    const plan = await check({ pipeline: "rv", range: TWO });
    expect(plan.range).toEqual({ ...TWO, slice: "day" });
    expect(plan.slices).toBe(2);
    const of = Object.fromEntries(
      plan.models.map((one: Any) => [one.path, [one.pipeline, one.slices]]),
    );
    expect(of).toEqual({
      "rv/daily": ["rv", 2],
      "rv/fc/ratio": ["rv/fc", 2],
      "rv/outlook": ["rv", 2],
      "rv/fc/deep/doubled": ["rv/fc/deep", 2],
      "rv/summary": ["rv", null],
    });
    // Each slice of each model it covers, and the model run whole once.
    expect(plan.modelRuns).toBe(9);
    expect(plan.pipelines).toEqual([
      { path: "rv", title: "Revenue", parent: null },
      { path: "rv/fc", title: "Forecast", parent: "rv" },
      { path: "rv/fc/deep", title: null, parent: "rv/fc" },
    ]);
    expect(plan.words).toContain(
      "Backfill the pipeline `rv` and its sub-pipelines `rv/fc` and `rv/fc/deep` from 2026-03-01 to 2026-03-02",
    );
    expect(plan.words).toContain("`rv/summary` runs once, after the last slice of what it reads.");
    expect(plan.words).toContain("9 model runs in all.");
  });

  test("is one run, in lineage order across parent and children; a failure in a child's slice blocks only what reads it", async () => {
    await deploy(false);
    const asked = await start({ pipeline: "rv", range: TWO });
    expect(asked.pipeline).toBe("rv");
    expect(asked.range).toEqual({ ...TWO, slice: "day" });
    await drain();
    const { pipelineRun, modelRuns } = await detail(asked.id);
    expect(pipelineRun.status).toBe("failed");
    expect(statuses(modelRuns)).toEqual({
      "rv/daily 0": "succeeded",
      "rv/daily 1": "succeeded",
      "rv/fc/ratio 0": "succeeded",
      // The second day has no amount: the child's slice fails its test.
      "rv/fc/ratio 1": "tests_failed",
      "rv/outlook 0": "succeeded",
      // The parent's model that reads it is blocked for that day only.
      "rv/outlook 1": "blocked",
      "rv/fc/deep/doubled 0": "succeeded",
      "rv/fc/deep/doubled 1": "succeeded",
      "rv/summary": "succeeded",
    });
    const run = (path: string, at: number) =>
      modelRuns.find((one) => one.path === path && one.slice?.at === at);
    // The parent's model runs each slice after the child's slice it reads.
    expect(new Date(run("rv/outlook", 0).startedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(run("rv/fc/ratio", 0).finishedAt).getTime(),
    );
    // Two levels down, the child's slice runs after the parent's slice it reads.
    expect(new Date(run("rv/fc/deep/doubled", 1).startedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(run("rv/daily", 1).finishedAt).getTime(),
    );
    // Outside it, nothing runs.
    expect(modelRuns.map((one) => one.path)).not.toContain("ops/report");

    // A retry of what failed keeps the range, and runs only the failed and blocked slices.
    await deploy(true);
    const retried = await alice.post(`${ws()}/pipeline-runs/${asked.id}/retry`, {
      only: "failed",
    });
    expect(retried.status, JSON.stringify(retried.body)).toBe(201);
    expect(retried.body.pipelineRun.range).toEqual({ ...TWO, slice: "day" });
    await drain();
    const again = await detail(retried.body.pipelineRun.id);
    expect(statuses(again.modelRuns)).toEqual({
      "rv/fc/ratio 1": "succeeded",
      "rv/outlook 1": "succeeded",
    });

    // A retry of all of it is a backfill of the pipeline again, over the same range.
    const whole = await alice.post(`${ws()}/pipeline-runs/${asked.id}/retry`, {});
    expect(whole.status, JSON.stringify(whole.body)).toBe(201);
    expect(whole.body.pipelineRun).toMatchObject({
      pipeline: "rv",
      range: { ...TWO, slice: "day" },
    });
    await drain();
    expect((await detail(whole.body.pipelineRun.id)).pipelineRun.status).toBe("succeeded");
  });

  test("skips a paused sub-pipeline, and its check and words say which pause holds each", async () => {
    await pause("rv/fc/deep");
    try {
      const plan = await check({ pipeline: "rv", range: TWO });
      const held = Object.fromEntries(plan.models.map((one: Any) => [one.path, one.heldBy]));
      expect(held["rv/fc/deep/doubled"]).toBe("rv/fc/deep");
      expect(held["rv/daily"]).toBeNull();
      expect(plan.words).toContain("A pause holds `rv/fc/deep/doubled`, so the backfill skips it.");
      const asked = await start({ pipeline: "rv", range: TWO });
      await drain();
      const { pipelineRun, modelRuns } = await detail(asked.id);
      expect(pipelineRun.status).toBe("succeeded");
      expect(statuses(modelRuns)["rv/fc/deep/doubled 0"]).toBe("skipped");
      expect(statuses(modelRuns)["rv/fc/deep/doubled 1"]).toBe("skipped");
      expect(statuses(modelRuns)["rv/fc/ratio 1"]).toBe("succeeded");
    } finally {
      await resume("rv/fc/deep");
    }
  });

  test("a sub-pipeline's backfill covers only it and the folders under it", async () => {
    const plan = await check({ pipeline: "rv/fc", range: TWO });
    expect(plan.models.map((one: Any) => one.path).sort()).toEqual([
      "rv/fc/deep/doubled",
      "rv/fc/ratio",
    ]);
  });

  test("with downstream, what reads it outside runs once after", async () => {
    const plan = await check({ pipeline: "rv", range: TWO, downstream: true });
    expect(plan.models.find((one: Any) => one.path === "ops/report")).toMatchObject({
      slices: null,
      pipeline: "ops",
    });
  });

  test("is refused, in words, for a pipeline with no model that reads by a day", async () => {
    const refused = await ask({ pipeline: "flat", range: TWO, check: true });
    expect(refused.status).toBe(400);
    expect(String(refused.body.detail)).toContain(
      'No model of the pipeline "flat" or of its sub-pipelines reads new rows by a time or a day',
    );
  });
});

describe("its words", () => {
  test("the assistant's card names the sub-pipelines, the slices, the pause and each pipeline's models", () => {
    const words = backfillWords(
      "revenue",
      { from: "2026-03-01", to: "2026-03-31", slice: "day" },
      {
        slices: Array.from({ length: 31 }, () => ({ from: "x", to: "y" })),
        order: ["revenue/a", "revenue/forecast/b", "revenue/c"],
        sliced: ["revenue/a", "revenue/forecast/b"],
        pipeline: true,
        paused: ["revenue/forecast/b"],
      },
    );
    expect(words).toBe(
      "Backfill the pipeline `revenue` and its sub-pipeline `revenue/forecast` from 2026-03-01 to 2026-03-31: 31 slices of a day, each a run of its own, oldest first, that writes the rows of its days again. `revenue/a` runs each slice; `revenue/c` runs once, after the last slice of what it reads. A pause holds `revenue/forecast/b`, so the backfill skips it. 32 model runs in all.",
    );
    expect(byPipelineWords("revenue", ["revenue/a", "revenue/forecast/b", "revenue/c"])).toEqual({
      words:
        "By pipeline, its own: `revenue/a` and `revenue/c`; `revenue/forecast`: `revenue/forecast/b`.",
      subs: 1,
    });
  });
});
