import { type BundleManifest, bundleDigest, runTitle, runTitleText } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { backfillWords } from "./kernel/backfill.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { pipelineRunTitleText } from "./kernel/run-title.js";
import { runWords } from "./kernel/tools/run-models.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A run of a whole pipeline is titled by the pipeline, not by its first model (#812): its title
 * from `folder.yaml` when the run started, with its path. A pipeline with no title is titled by its
 * path; a run of one model by the model. The run keeps the title it started with.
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

/** A parent `rv` with a sub-pipeline `rv/fc`, both titled, and `flat`, with no title. */
const models = (title: string): BundleManifest[] => [
  manifest("folder", "rv/folder", {}, title),
  manifest("folder", "rv/fc/folder", {}, "Forecast"),
  // The sub-pipeline's model runs first: the run's first model is not the parent's.
  manifest("model", "rv/fc/base", {
    sql: "select day, coalesce(sum(amount), 0) as total from events group by day",
    incremental: { by: "day" },
  }),
  manifest("model", "rv/daily", {
    sql: 'select day, total from "rv/fc/base"',
    incremental: { by: "day" },
  }),
  manifest("model", "flat/all", { sql: "select count(*) as n from events" }),
];

async function deploy(title: string) {
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.13.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [EVENTS, ...models(title)],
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

async function start(body: Record<string, unknown>) {
  const started = await alice.post(`${ws()}/models/run`, body);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  await drain();
  return started.body.pipelineRun as Any;
}

async function read(id: string) {
  const found = await alice.get(`${ws()}/pipeline-runs/${id}`);
  expect(found.status, JSON.stringify(found.body)).toBe(200);
  return found.body.pipelineRun as Any;
}

async function activity(q?: string) {
  const found = await alice.get(
    `${ws()}/activity?kind=model${q ? `&q=${encodeURIComponent(q)}` : ""}`,
  );
  expect(found.status, JSON.stringify(found.body)).toBe(200);
  return found.body.items as Any[];
}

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
  await deploy("Revenue");
  const rows = await alice.post(`${ws()}/rows/events`, {
    rows: [
      { day: "2026-03-01", amount: 5 },
      { day: "2026-03-02", amount: 7 },
    ],
  });
  expect(rows.status, JSON.stringify(rows.body)).toBe(201);
});

afterAll(async () => {
  await settleModelJobs(t?.kernel);
  await t?.stop();
});

describe("the title of a pipeline run", () => {
  test("a run of a parent pipeline is titled by its title and path, not its first model", async () => {
    const run = await start({ pipeline: "rv" });
    // Its first model is the sub-pipeline's: it is not what names the run.
    expect(run.model).toBe("rv/fc/base");
    expect(run.pipeline).toBe("rv");
    expect(run.pipelineTitle).toBe("Revenue");
    expect(runTitle(run)).toEqual({ title: "Revenue", path: "rv", pipeline: true });
    expect(runTitleText(run)).toBe("Revenue (rv)");
    expect((await read(run.id)).pipelineTitle).toBe("Revenue");
  });

  test("a run of a sub-pipeline is titled by the sub-pipeline", async () => {
    const run = await start({ pipeline: "rv/fc" });
    expect(runTitleText(run)).toBe("Forecast (rv/fc)");
  });

  test("a backfill of a pipeline is titled by the pipeline", async () => {
    const run = await start({ pipeline: "rv", range: { from: "2026-03-01", to: "2026-03-02" } });
    expect(run.range).toEqual({ from: "2026-03-01", to: "2026-03-02", slice: "day" });
    expect(runTitleText(run)).toBe("Revenue (rv)");
  });

  test("a run of one model keeps the model's name", async () => {
    const run = await start({ model: "rv/daily" });
    expect(run.pipeline).toBeNull();
    expect(run.pipelineTitle).toBeNull();
    expect(runTitle(run)).toEqual({ title: null, path: "rv/daily", pipeline: false });
    expect(runTitleText(run)).toBe("rv/daily");
  });

  test("a pipeline with no title is titled by its path", async () => {
    const run = await start({ pipeline: "flat" });
    expect(run.pipelineTitle).toBeNull();
    expect(runTitle(run)).toEqual({ title: null, path: "flat", pipeline: true });
    expect(runTitleText(run)).toBe("flat");
  });

  test("Operate › Runs lists a pipeline run with its pipeline, and finds it by title and path", async () => {
    const all = await activity();
    const parent = all.find((one) => one.pipeline === "rv" && !one.range);
    expect(parent).toMatchObject({
      target: "rv/fc/base",
      pipeline: "rv",
      pipelineTitle: "Revenue",
    });
    const model = all.find((one) => one.pipeline === null);
    expect(model).toMatchObject({ target: "rv/daily", pipelineTitle: null });

    // By words of its title, whatever their case.
    const byTitle = await activity("reven");
    expect(byTitle.map((one) => one.pipeline)).toEqual(["rv", "rv"]);
    // By the start of its path, as the first model's path finds it too.
    const byPath = await activity("rv/fc");
    expect(byPath.map((one) => one.pipeline).sort()).toEqual(["rv", "rv", "rv/fc"]);
    expect((await activity("rv")).filter((one) => one.pipeline === null)).toHaveLength(1);
    expect((await activity("Forecast")).map((one) => one.pipeline)).toEqual(["rv/fc"]);
    // A pipeline with no title, by its path.
    expect((await activity("flat")).map((one) => one.pipeline)).toEqual(["flat"]);
  });

  test("search by a run's ID names a pipeline run by its pipeline", async () => {
    const run = (await activity()).find((one) => one.pipeline === "rv") as Any;
    const found = await alice.get(`/tenants/${tenant}/search?q=${run.id}&only=runs`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body.items[0]).toMatchObject({ kind: "pipeline_run", title: "Revenue (rv)" });
  });

  test("a run keeps the title it started with when the pipeline is renamed", async () => {
    const before = (await activity()).find((one) => one.pipeline === "rv") as Any;
    await deploy("Income");
    const after = await start({ pipeline: "rv" });
    expect(runTitleText(after)).toBe("Income (rv)");
    expect(runTitleText(await read(before.id))).toBe("Revenue (rv)");
  });

  test("the alert's words come from the same rule", () => {
    const row = { model_path: "rv/fc/base", pipeline: "rv", trigger_detail: {} };
    expect(pipelineRunTitleText({ ...row, trigger_detail: { pipelineTitle: "Revenue" } })).toBe(
      "Revenue (rv)",
    );
    expect(pipelineRunTitleText(row)).toBe("rv");
    // A title on a run of models is not what names it.
    expect(
      pipelineRunTitleText({ ...row, pipeline: null, trigger_detail: { pipelineTitle: "X" } }),
    ).toBe("rv/fc/base");
  });

  test("the assistant's card names the pipeline by its title and path", () => {
    expect(runWords(["rv/fc/base", "rv/daily"], { pipeline: "rv", title: "Revenue" })).toMatch(
      /^Run the pipeline Revenue \(`rv`\) and its sub-pipeline,/,
    );
    expect(runWords(["flat/all"], { pipeline: "flat" })).toMatch(/^Run the pipeline `flat`:/);
    expect(
      backfillWords(
        "rv",
        { from: "2026-03-01", to: "2026-03-01", slice: "day" },
        {
          slices: [{ from: "2026-03-01", to: "2026-03-02" }] as Any,
          order: ["rv/daily"],
          sliced: ["rv/daily"],
          pipeline: true,
          title: "Revenue",
        },
      ),
    ).toMatch(/^Backfill the pipeline Revenue \(`rv`\) on 2026-03-01:/);
  });
});
