import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { treeOrder } from "./kernel/models.js";
import { heldBy, pipelineModels, runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { runWords } from "./kernel/tools/run-models.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Sub-pipelines (#763, decision 0031 §7): a folder of models inside a pipeline's folder is a
 * sub-pipeline. A run of the parent runs it too, in lineage order across both, and a pause of the
 * parent holds it.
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
const VISIT = manifest("table", "visit", {
  columns: { clinic: { type: "text" }, day: { type: "date" }, fee: { type: "integer" } },
});
const model = (path: string, sql: string) => manifest("model", path, { sql });

async function deploy(manifests: BundleManifest[]) {
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.13.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [VISIT, ...manifests],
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
  for (let i = 0; i < 50; i += 1) {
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

async function modelRuns(id: string) {
  const found = await alice.get(`${ws()}/pipeline-runs/${id}`);
  expect(found.status, JSON.stringify(found.body)).toBe(200);
  return found.body.modelRuns as Any[];
}

const pause = async (path: string) =>
  expect((await alice.put(`${ws()}/models/pauses/${path}`, {})).status).toBe(204);
const resume = async (path: string) =>
  expect((await alice.delete(`${ws()}/models/pauses/${path}`)).status).toBe(204);

/** Whether `later` started after `first` ended, in one run's model runs. */
const after = (runs: Any[], first: string, later: string) => {
  const a = runs.find((one) => one.path === first);
  const b = runs.find((one) => one.path === later);
  return new Date(b.startedAt) >= new Date(a.finishedAt);
};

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
    manifest("folder", "revenue/folder", {}, "Revenue"),
    manifest("folder", "revenue/forecast/folder", {}, "Forecast"),
    // revenue: daily_by_clinic, and clinic_summary, which reads it.
    model("revenue/daily_by_clinic", "select clinic, sum(fee) as total from visit group by clinic"),
    model("revenue/clinic_summary", 'select count(*) as clinics from "revenue/daily_by_clinic"'),
    // revenue/forecast reads the parent: next_month reads revenue/daily_by_clinic.
    model(
      "revenue/forecast/next_month",
      'select clinic, total * 2 as guess from "revenue/daily_by_clinic"',
    ),
    model("revenue/forecast/base", "select count(*) as visits from visit"),
    // The parent reads the child: revenue/outlook reads revenue/forecast/base.
    model("revenue/outlook", 'select visits from "revenue/forecast/base"'),
    // Two levels down.
    model("revenue/forecast/far/year", 'select clinic from "revenue/forecast/next_month"'),
    // Outside: reads the parent.
    model("ops/report", 'select clinics from "revenue/clinic_summary"'),
    // A pipeline with only a sub-pipeline.
    model("analytics/eu/sales", "select clinic from visit"),
  ]);
  const rows = await alice.post(`${ws()}/rows/visit`, {
    rows: [
      { clinic: "north", day: "2026-12-01", fee: 40 },
      { clinic: "south", day: "2026-12-02", fee: 30 },
    ],
  });
  expect(rows.status, JSON.stringify(rows.body)).toBe(201);
});

afterAll(async () => {
  await settleModelJobs(t?.kernel);
  await t?.stop();
});

describe("what a pipeline is", () => {
  test("a folder with a model in it or under it, with its parent, its sub-pipelines and its title", async () => {
    const graph = (await alice.get(`${ws()}/models/graph`)).body as Any;
    expect(
      graph.pipelines.map((one: Any) => [one.path, one.title, one.parent, one.children]),
    ).toEqual([
      ["analytics", null, null, ["analytics/eu"]],
      ["analytics/eu", null, "analytics", []],
      ["ops", null, null, []],
      ["revenue", "Revenue", null, ["revenue/forecast"]],
      ["revenue/forecast", "Forecast", "revenue", ["revenue/forecast/far"]],
      ["revenue/forecast/far", null, "revenue/forecast", []],
    ]);
    const status = (await alice.get(`${ws()}/models/status`)).body as Any;
    expect(status.pipelines).toEqual(graph.pipelines);
    // With `model`, the pipeline it is in and those above it.
    const one = (await alice.get(`${ws()}/models/status?model=revenue/forecast/base`)).body as Any;
    expect(one.pipelines.map((entry: Any) => entry.path)).toEqual(["revenue", "revenue/forecast"]);
  });

  test("tree order puts a folder just before what is in it", () => {
    expect(["revenue-eu", "revenue/forecast", "revenue", "ops"].sort(treeOrder)).toEqual([
      "ops",
      "revenue",
      "revenue/forecast",
      "revenue-eu",
    ]);
  });
});

describe("a run of a parent", () => {
  test("runs every model under it, in one pipeline run, in lineage order across parent and children", async () => {
    const asked = await start({ pipeline: "revenue" });
    expect(asked.pipeline).toBe("revenue");
    expect([...asked.models].sort()).toEqual([
      "revenue/clinic_summary",
      "revenue/daily_by_clinic",
      "revenue/forecast/base",
      "revenue/forecast/far/year",
      "revenue/forecast/next_month",
      "revenue/outlook",
    ]);
    await drain();
    const runs = await modelRuns(asked.id);
    expect(runs.every((one) => one.status === "succeeded")).toBe(true);
    // A child's model that reads the parent's runs after it.
    expect(after(runs, "revenue/daily_by_clinic", "revenue/forecast/next_month")).toBe(true);
    // The parent's model that reads a child's runs after it.
    expect(after(runs, "revenue/forecast/base", "revenue/outlook")).toBe(true);
    // Two levels down, still after what it reads.
    expect(after(runs, "revenue/forecast/next_month", "revenue/forecast/far/year")).toBe(true);
    // A model outside it is not run.
    expect(runs.map((one) => one.path)).not.toContain("ops/report");
  });

  test("a sub-pipeline's run runs only it and the folders under it", async () => {
    const plan = await check({ pipeline: "revenue/forecast" });
    expect(plan.models.map((one: Any) => one.path).sort()).toEqual([
      "revenue/forecast/base",
      "revenue/forecast/far/year",
      "revenue/forecast/next_month",
    ]);
  });

  test("a pipeline with only sub-pipelines runs them", async () => {
    const plan = await check({ pipeline: "analytics" });
    expect(plan.models.map((one: Any) => [one.path, one.pipeline])).toEqual([
      ["analytics/eu/sales", "analytics/eu"],
    ]);
  });

  test("the check says each model's pipeline, and the pipelines with their titles", async () => {
    const plan = await check({ pipeline: "revenue", downstream: true });
    const pipelineOf = Object.fromEntries(plan.models.map((one: Any) => [one.path, one.pipeline]));
    expect(pipelineOf).toEqual({
      "revenue/daily_by_clinic": "revenue",
      "revenue/clinic_summary": "revenue",
      "revenue/forecast/base": "revenue/forecast",
      "revenue/outlook": "revenue",
      "revenue/forecast/next_month": "revenue/forecast",
      "revenue/forecast/far/year": "revenue/forecast/far",
      // With downstream, what reads it outside runs after it.
      "ops/report": "ops",
    });
    expect(plan.pipelines).toEqual([
      { path: "ops", title: null, parent: null },
      { path: "revenue", title: "Revenue", parent: null },
      { path: "revenue/forecast", title: "Forecast", parent: "revenue" },
      { path: "revenue/forecast/far", title: null, parent: "revenue/forecast" },
    ]);
  });

  test("a failure blocks only what reads it, in any pipeline of the run", async () => {
    // A failing model in the sub-pipeline: what reads it is blocked, the rest runs.
    await deploy([
      manifest("folder", "revenue/folder", {}, "Revenue"),
      manifest("folder", "revenue/forecast/folder", {}, "Forecast"),
      model(
        "revenue/daily_by_clinic",
        "select clinic, sum(fee) as total from visit group by clinic",
      ),
      model("revenue/clinic_summary", 'select count(*) as clinics from "revenue/daily_by_clinic"'),
      model(
        "revenue/forecast/next_month",
        'select clinic, total * 2 as guess from "revenue/daily_by_clinic"',
      ),
      model("revenue/forecast/base", "select 1 / (count(*) - count(*)) as visits from visit"),
      model("revenue/outlook", 'select visits from "revenue/forecast/base"'),
      model("revenue/forecast/far/year", 'select clinic from "revenue/forecast/next_month"'),
      model("ops/report", 'select clinics from "revenue/clinic_summary"'),
      model("analytics/eu/sales", "select clinic from visit"),
    ]);
    try {
      const asked = await start({ pipeline: "revenue" });
      await drain();
      const runs = await modelRuns(asked.id);
      const status = Object.fromEntries(runs.map((one) => [one.path, one.status]));
      expect(status).toEqual({
        "revenue/daily_by_clinic": "succeeded",
        "revenue/clinic_summary": "succeeded",
        "revenue/forecast/next_month": "succeeded",
        "revenue/forecast/far/year": "succeeded",
        "revenue/forecast/base": "failed",
        "revenue/outlook": "blocked",
      });
    } finally {
      await deploy([
        manifest("folder", "revenue/folder", {}, "Revenue"),
        manifest("folder", "revenue/forecast/folder", {}, "Forecast"),
        model(
          "revenue/daily_by_clinic",
          "select clinic, sum(fee) as total from visit group by clinic",
        ),
        model(
          "revenue/clinic_summary",
          'select count(*) as clinics from "revenue/daily_by_clinic"',
        ),
        model(
          "revenue/forecast/next_month",
          'select clinic, total * 2 as guess from "revenue/daily_by_clinic"',
        ),
        model("revenue/forecast/base", "select count(*) as visits from visit"),
        model("revenue/outlook", 'select visits from "revenue/forecast/base"'),
        model("revenue/forecast/far/year", 'select clinic from "revenue/forecast/next_month"'),
        model("ops/report", 'select clinics from "revenue/clinic_summary"'),
        model("analytics/eu/sales", "select clinic from visit"),
      ]);
    }
  });

  test("a retry of a parent's run runs its sub-pipelines as they are now", async () => {
    const asked = await start({ pipeline: "revenue" });
    await drain();
    // As a run made before 0.13 was recorded: only the parent's own models.
    await t.db
      .updateTable("pipeline_run")
      .set({ models: ["revenue/daily_by_clinic"] })
      .where("id", "=", asked.id)
      .execute();
    const retried = await alice.post(`${ws()}/pipeline-runs/${asked.id}/retry`, {});
    expect(retried.status, JSON.stringify(retried.body)).toBe(201);
    const runs = await modelRuns(retried.body.pipelineRun.id);
    expect(runs.map((one) => one.path)).toContain("revenue/forecast/far/year");
    await drain();
  });
});

describe("a pause", () => {
  test("of the parent holds its sub-pipelines: a run skips nothing it asks for, the status names the folder", async () => {
    await pause("revenue");
    try {
      const status = (await alice.get(`${ws()}/models/status`)).body as Any;
      const of = (path: string) => status.models.find((one: Any) => one.path === path);
      expect(of("revenue/forecast/far/year")).toMatchObject({
        pausedBy: "folder",
        pausedByFolder: "revenue",
      });
      expect(of("ops/report")).toMatchObject({ pausedBy: null, pausedByFolder: null });
      // A run of the parent holds each of its models: each says the pause that holds it.
      const plan = await check({ pipeline: "revenue" });
      expect(plan.models.every((one: Any) => one.paused && one.heldBy === "revenue")).toBe(true);
    } finally {
      await resume("revenue");
    }
  });

  test("of a sub-pipeline: a run of the parent skips its models, and says so; resuming the parent keeps it", async () => {
    await pause("revenue/forecast");
    await pause("revenue");
    try {
      await resume("revenue");
      const status = (await alice.get(`${ws()}/models/status`)).body as Any;
      expect(status.pausedFolders).toEqual(["revenue/forecast"]);
      const far = status.models.find((one: Any) => one.path === "revenue/forecast/far/year");
      expect(far).toMatchObject({ pausedBy: "folder", pausedByFolder: "revenue/forecast" });
      const plan = await check({ pipeline: "revenue" });
      const held = Object.fromEntries(plan.models.map((one: Any) => [one.path, one.heldBy]));
      expect(held).toEqual({
        "revenue/daily_by_clinic": null,
        "revenue/clinic_summary": null,
        "revenue/forecast/base": "revenue/forecast",
        "revenue/outlook": null,
        "revenue/forecast/next_month": "revenue/forecast",
        "revenue/forecast/far/year": "revenue/forecast",
      });
      const asked = await start({ pipeline: "revenue" });
      await drain();
      const runs = await modelRuns(asked.id);
      const status2 = Object.fromEntries(runs.map((one) => [one.path, one.status]));
      expect(status2["revenue/forecast/base"]).toBe("skipped");
      // Skipped is not a failure: what reads it runs on the rows it had.
      expect(status2["revenue/outlook"]).toBe("succeeded");
    } finally {
      await resume("revenue/forecast");
    }
  });
});

describe("the parts", () => {
  test("pipelineModels takes every model under the folder", () => {
    const graph = {
      models: [
        { path: "a/x", folder: "a" },
        { path: "a/b/y", folder: "a/b" },
        { path: "ab/z", folder: "ab" },
      ],
      order: ["a/b/y", "a/x", "ab/z"],
    };
    expect(pipelineModels(graph, "a")).toEqual(["a/b/y", "a/x"]);
    expect(pipelineModels(graph, "a/b")).toEqual(["a/b/y"]);
  });

  test("heldBy names the nearest pause", () => {
    expect(
      Object.fromEntries(heldBy(["a/b/y", "a/x", "c/z", "a/b/q"], ["a", "a/b", "a/b/q"])),
    ).toEqual({ "a/b/y": "a/b", "a/x": "a", "a/b/q": "a/b/q" });
  });

  test("the assistant's card lists the models by pipeline and sub-pipeline", () => {
    expect(
      runWords(["revenue/a", "revenue/forecast/b", "revenue/c", "ops/d"], {
        pipeline: "revenue",
      }),
    ).toBe(
      "Run the pipeline `revenue` and its sub-pipeline, 3 models in run order, `revenue/a`, `revenue/forecast/b` and `revenue/c`, then what reads them: `ops/d`. By pipeline, its own: `revenue/a` and `revenue/c`; `revenue/forecast`: `revenue/forecast/b`. Each writes its table again.",
    );
    expect(runWords(["revenue/a", "revenue/c"], { pipeline: "revenue" })).toBe(
      "Run the pipeline `revenue`: each of its models, in run order, `revenue/a` and `revenue/c`. Each writes its table again.",
    );
  });
});
