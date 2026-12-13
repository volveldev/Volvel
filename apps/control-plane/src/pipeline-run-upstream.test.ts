import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Run what a model reads, then it; run a whole pipeline; and a check that says what each model's
 * run would rewrite (#673).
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
const VISIT = manifest("table", "visit", {
  columns: { clinic: { type: "text" }, day: { type: "date" }, fee: { type: "integer" } },
});

async function deploy(manifests: BundleManifest[]) {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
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

async function pipelineRun(id: string) {
  const found = await alice.get(`${ws()}/pipeline-runs/${id}`);
  expect(found.status, JSON.stringify(found.body)).toBe(200);
  return found.body as { pipelineRun: Any; modelRuns: Any[] };
}

const refused = async (body: Record<string, unknown>) => {
  for (const asked of [body, { ...body, check: true }]) {
    const answer = await ask(asked);
    expect(answer.status, JSON.stringify(answer.body)).toBe(400);
    // A check is refused in the same words as the start.
    if (asked === body) return answer.body.detail as string;
  }
  return "";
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
    // vetbase/visits -> vetbase/daily_visits; vetbase/visits -> revenue/daily_by_clinic ->
    // revenue/clinic_summary -> ops/report. revenue/extra/top is in a folder inside revenue.
    manifest("model", "vetbase/visits", { sql: "select clinic, day, fee from visit" }),
    manifest("model", "vetbase/daily_visits", {
      sql: 'select day, count(*) as visits from "vetbase/visits" group by day',
      writeMode: "merge",
      mergeKey: ["day"],
      incremental: { by: "day", lookback: "2 days" },
    }),
    manifest("model", "revenue/daily_by_clinic", {
      sql: 'select clinic, sum(fee) as total from "vetbase/visits" group by clinic',
    }),
    manifest("model", "revenue/clinic_summary", {
      sql: 'select count(*) as clinics from "revenue/daily_by_clinic"',
    }),
    manifest("model", "revenue/extra/top", {
      sql: 'select clinic from "revenue/daily_by_clinic" order by total desc limit 1',
    }),
    manifest("model", "ops/report", {
      sql: 'select clinics from "revenue/clinic_summary"',
    }),
  ]);
  const today = new Date();
  const day = (back: number) =>
    new Date(today.getTime() - back * 86_400_000).toISOString().slice(0, 10);
  const rows = await alice.post(`${ws()}/rows/visit`, {
    rows: [
      { clinic: "north", day: day(10), fee: 40 },
      { clinic: "north", day: day(3), fee: 20 },
      { clinic: "south", day: day(1), fee: 30 },
    ],
  });
  expect(rows.status, JSON.stringify(rows.body)).toBe(201);
});

afterAll(async () => {
  await settleModelJobs(t?.kernel);
  await t?.stop();
});

describe("upstream", () => {
  test("runs what the model reads first, then it, in one pipeline run, and the run log says so", async () => {
    const asked = await start({ model: "vetbase/daily_visits", upstream: true });
    expect(asked).toMatchObject({
      model: "vetbase/daily_visits",
      models: ["vetbase/daily_visits"],
      upstream: true,
      downstream: false,
      pipeline: null,
    });
    const before = await pipelineRun(asked.id);
    expect(before.modelRuns.map((one) => [one.path, one.position, one.status])).toEqual([
      ["vetbase/visits", 0, "queued"],
      ["vetbase/daily_visits", 1, "waiting"],
    ]);
    await drain();
    const after = await pipelineRun(asked.id);
    expect(after.pipelineRun).toMatchObject({ status: "succeeded", counts: { succeeded: 2 } });
    const [visits, daily] = after.modelRuns;
    expect(new Date(daily.startedAt) >= new Date(visits.finishedAt)).toBe(true);
    // The run log finds it by either model.
    for (const model of ["vetbase/visits", "vetbase/daily_visits"]) {
      const log = await alice.get(`${ws()}/pipeline-runs?model=${encodeURIComponent(model)}`);
      expect(log.body.items.map((one: Any) => one.id)).toContain(asked.id);
    }
    // A retry of the whole run asks the same way.
    const retried = await alice.post(`${ws()}/pipeline-runs/${asked.id}/retry`, {});
    expect(retried.status, JSON.stringify(retried.body)).toBe(201);
    expect(retried.body.pipelineRun).toMatchObject({ upstream: true });
    expect(
      (await pipelineRun(retried.body.pipelineRun.id)).modelRuns.map((one) => one.path),
    ).toEqual(["vetbase/visits", "vetbase/daily_visits"]);
    await drain();
  });

  test("with downstream, the whole line through the model; not what the models it reads feed elsewhere", async () => {
    const plan = await check({
      model: "revenue/daily_by_clinic",
      upstream: true,
      downstream: true,
    });
    const order = plan.models.map((one: Any) => one.path);
    expect([...order].sort()).toEqual([
      "ops/report",
      "revenue/clinic_summary",
      "revenue/daily_by_clinic",
      "revenue/extra/top",
      "vetbase/visits",
    ]);
    // Each after what it reads; vetbase/daily_visits, which reads vetbase/visits too, is not run.
    expect(order.slice(0, 2)).toEqual(["vetbase/visits", "revenue/daily_by_clinic"]);
    expect(order.indexOf("ops/report")).toBeGreaterThan(order.indexOf("revenue/clinic_summary"));
  });

  test("is refused, in words, with to and with a range", async () => {
    expect(
      await refused({ model: "vetbase/daily_visits", upstream: true, to: ["vetbase/visits"] }),
    ).toContain("ask for `upstream` or for `to`, not both");
    expect(
      await refused({
        model: "vetbase/daily_visits",
        upstream: true,
        range: { from: "2026-01-01", to: "2026-01-31" },
      }),
    ).toContain("it takes no `upstream`");
  });
});

describe("a pipeline", () => {
  test("runs each model in its folder and its sub-pipelines in run order, and nothing outside it", async () => {
    const asked = await start({ pipeline: "revenue" });
    expect(asked).toMatchObject({
      model: "revenue/daily_by_clinic",
      pipeline: "revenue",
      upstream: false,
    });
    // revenue/extra is a sub-pipeline of revenue: its model runs too (decision 0031 §7).
    expect([...asked.models].sort()).toEqual([
      "revenue/clinic_summary",
      "revenue/daily_by_clinic",
      "revenue/extra/top",
    ]);
    await drain();
    const after = await pipelineRun(asked.id);
    expect(after.pipelineRun.status).toBe("succeeded");
    const order = after.modelRuns.map((one) => one.path);
    expect(order[0]).toBe("revenue/daily_by_clinic");
    expect([...order].sort()).toEqual([
      "revenue/clinic_summary",
      "revenue/daily_by_clinic",
      "revenue/extra/top",
    ]);
  });

  test("with downstream, what reads its models outside it runs after them", async () => {
    const plan = await check({ pipeline: "revenue", downstream: true });
    const order = plan.models.map((one: Any) => one.path);
    expect([...order].sort()).toEqual([
      "ops/report",
      "revenue/clinic_summary",
      "revenue/daily_by_clinic",
      "revenue/extra/top",
    ]);
    // Each after what it reads.
    expect(order[0]).toBe("revenue/daily_by_clinic");
    expect(order.indexOf("ops/report")).toBeGreaterThan(order.indexOf("revenue/clinic_summary"));
  });

  test("a paused model of it is skipped, and the check says so", async () => {
    const paused = await alice.put(`${ws()}/models/pauses/revenue/clinic_summary`, {
      reason: "Checking",
    });
    expect(paused.status, JSON.stringify(paused.body)).toBeLessThan(300);
    try {
      const plan = await check({ pipeline: "revenue" });
      const said = (models: Any[], key: string) =>
        Object.fromEntries(models.map((one: Any) => [one.path, one[key]]));
      expect(said(plan.models, "paused")).toEqual({
        "revenue/daily_by_clinic": false,
        "revenue/clinic_summary": true,
        "revenue/extra/top": false,
      });
      const asked = await start({ pipeline: "revenue" });
      await drain();
      const after = await pipelineRun(asked.id);
      expect(said(after.modelRuns, "status")).toEqual({
        "revenue/daily_by_clinic": "succeeded",
        "revenue/clinic_summary": "skipped",
        "revenue/extra/top": "succeeded",
      });
    } finally {
      await alice.delete(`${ws()}/models/pauses/revenue/clinic_summary`);
    }
  });

  test("is refused, in words: with a model, with no deployed models, and with upstream or to, and a range with no model that reads by a day", async () => {
    expect(await refused({ model: "revenue/clinic_summary", pipeline: "revenue" })).toContain(
      "give `model` or `pipeline`, not both",
    );
    expect(await refused({ pipeline: "nothing/here" })).toContain(
      'The pipeline "nothing/here" has no deployed models',
    );
    expect(await refused({})).toContain("Say what to run");
    expect(await refused({ pipeline: "revenue", upstream: true })).toContain(
      "it takes no `upstream`",
    );
    expect(await refused({ pipeline: "revenue", to: ["ops/report"] })).toContain(
      "it takes no `to`",
    );
    expect(
      await refused({ pipeline: "revenue", range: { from: "2026-01-01", to: "2026-01-31" } }),
    ).toContain('No model of the pipeline "revenue" or of its sub-pipelines reads new rows');
  });
});

describe("what a run would rewrite", () => {
  test("an incremental model's window in the check is the window its run then records", async () => {
    const plan = await check({ model: "vetbase/daily_visits" });
    const [daily] = plan.models;
    expect(daily).toMatchObject({ path: "vetbase/daily_visits", whole: false, running: null });
    expect(daily.window).toEqual({
      by: "day",
      from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      to: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
    const asked = await start({ model: "vetbase/daily_visits" });
    await drain();
    const [ran] = (await pipelineRun(asked.id)).modelRuns;
    expect(ran.status).toBe("succeeded");
    expect({ from: ran.window.from, to: ran.window.to }).toEqual({
      from: daily.window.from,
      to: daily.window.to,
    });
  });

  test("a replace says it rewrites its table whole; a full refresh reads every row", async () => {
    const plan = await check({ model: "vetbase/daily_visits", upstream: true });
    expect(plan.models.map((one: Any) => [one.path, one.window === null, one.whole])).toEqual([
      ["vetbase/visits", true, true],
      ["vetbase/daily_visits", false, false],
    ]);
    const full = await check({ model: "vetbase/daily_visits", full: true });
    expect(full.models[0]).toMatchObject({ window: null, whole: true });
  });

  test("a model with a run queued says it is running, with that run", async () => {
    const first = await start({ model: "vetbase/visits" });
    try {
      const plan = await check({ model: "vetbase/visits" });
      expect(plan.running).toBe(true);
      expect(plan.runningRun).toEqual({ id: first.id, since: expect.any(String) });
      expect(plan.models[0].running).toEqual({
        pipelineRunId: first.id,
        since: expect.any(String),
      });
    } finally {
      await drain();
    }
    const after = await check({ model: "vetbase/visits" });
    expect(after).toMatchObject({ running: false, runningRun: null });
  });
});
