import { setTimeout as sleep } from "node:timers/promises";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { DESCRIBE_WAIT_MS, describeWait } from "./kernel/data/source-descriptions.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * An extract whose data source is not set up in the workspace (#574, decision 0018's amendment):
 * a dev workspace deploys it, with a warning, without its table or the tables of what reads it;
 * its runs fail saying so, and what reads it is not run. Production, and a promotion, refuse it in
 * the same words. Once the source is set up and read, a deploy makes the tables.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tenant: string;
let dev: string;
let prod: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const SOURCE = manifest("data_source", "old-records", { connector: "postgres" });
const EXTRACT = manifest("model", "vetbase/visits", {
  extract: { source: "old-records", table: "visit" },
  writeMode: "merge",
  mergeKey: ["visit_no"],
});
// Reads the extract, and is read in turn: neither has rows to read until the source is set up.
const DAILY = manifest("model", "vetbase/daily", {
  sql: 'select seen_at::date as day, count(*)::integer as visits from "vetbase/visits" group by 1',
});
const WEEKLY = manifest("model", "vetbase/weekly", {
  sql: "select date_trunc('week', day)::date as week, sum(visits)::integer as visits from \"vetbase/daily\" group by 1",
});
const ALL = [SOURCE, EXTRACT, DAILY, WEEKLY];

const UNSET =
  'the data source "old-records" is not set up in this workspace: a worker has nothing to read. Set up its connection under Data, Data sources';

async function deploy(workspace: string, manifests: BundleManifest[]) {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "",
  };
  const stored = await alice.post(`${ws(workspace)}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  return alice.post(`${ws(workspace)}/deployments`, { bundleId: stored.body.id });
}

/** Runs the models step, as the background loop would, until the pipeline run has ended. */
async function ran(body: Record<string, unknown>): Promise<{ pipelineRun: Any; modelRuns: Any[] }> {
  const started = await alice.post(`${ws(dev)}/models/run`, body);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const id = started.body.pipelineRun.id as string;
  for (let i = 0; i < 200; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const now = await alice.get(`${ws(dev)}/pipeline-runs/${id}`);
    if (now.body.pipelineRun.finishedAt) return now.body;
    await sleep(50);
  }
  throw new Error("the pipeline run did not end");
}
const runOf = (detail: { modelRuns: Any[] }, path: string) =>
  detail.modelRuns.find((one) => one.path === path);

/** The workspace's tables, by name. */
async function tables(workspace: string): Promise<string[]> {
  const listed = await alice.get(`${ws(workspace)}/tables`);
  return (listed.body.items as Any[]).map((one) => one.name).sort();
}

beforeAll(async () => {
  // No worker runs here: a deploy that asks one to read the source waits a moment, not 30 seconds.
  describeWait.ms = 200;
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
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  prod = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "production",
    })
  ).body.id;
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main-dev",
      name: "Dev",
      type: "dev",
      linkedWorkspaceId: prod,
      triggersPaused: false,
    })
  ).body.id;
}, 60_000);

afterAll(async () => {
  describeWait.ms = DESCRIBE_WAIT_MS;
  await t.stop();
});

describe("an extract whose data source is not set up", () => {
  test("a dev workspace deploys it with a warning, and neither it nor what reads it has a table", async () => {
    const deployed = await deploy(dev, ALL);
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect(deployed.body.summary.warnings).toContainEqual({
      path: "/sources/old-records",
      message: UNSET,
      notSetUp: true,
    });
    expect(await tables(dev)).toEqual([]);
    // The deploy review says why each has no table yet.
    const review = new Map(
      (deployed.body.summary.models as Any[]).map((one) => [one.path, one.warnings]),
    );
    expect(review.get("vetbase/visits")).toContain(
      'It has no table yet: the data source "old-records" is not set up in this workspace, and no worker has read its table visit. Set up the source, then deploy again to make the table.',
    );
    expect(review.get("vetbase/daily")).toContain(
      'It has no table yet: "vetbase/visits", which it reads, has none until its data source is set up in this workspace. Deploy again once it is.',
    );
    // The graph marks the source; the model check says nothing of it in a dev workspace.
    const graph = await alice.get(`${ws(dev)}/models/graph`);
    expect(
      (graph.body.models as Any[]).find((one) => one.path === "vetbase/visits").source,
    ).toEqual({ path: "old-records", table: "visit", setUp: false });
    const checked = await alice.post(`${ws(dev)}/models/check`, {
      path: "vetbase/visits",
      body: EXTRACT.body,
    });
    expect(checked.body.problems).toEqual([]);
    // Deploying it again changes nothing, and says it again.
    const again = await deploy(dev, ALL);
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(again.body.summary.warnings).toContainEqual({
      path: "/sources/old-records",
      message: UNSET,
      notSetUp: true,
    });
  });

  test("its run fails saying to set up the source, and what reads it is blocked, not run", async () => {
    const whole = await ran({ model: "vetbase/visits", downstream: true });
    expect(whole.pipelineRun.status).toBe("failed");
    expect(runOf(whole, "vetbase/visits")).toMatchObject({
      status: "failed",
      error: {
        code: "source_not_set_up",
        message:
          'The data source "old-records" is not set up in this workspace, so a worker has nothing to read. Set up its connection under Data, Data sources, then run it again. Nothing was written: the table keeps the rows it had.',
      },
    });
    expect(runOf(whole, "vetbase/daily")).toMatchObject({
      status: "blocked",
      error: { message: expect.stringContaining('"vetbase/visits", which it reads, did not') },
    });
    expect(runOf(whole, "vetbase/weekly").status).toBe("blocked");

    // Run alone, what reads it is blocked from the start, naming the extract and its source.
    const alone = await ran({ model: "vetbase/daily", downstream: true });
    expect(alone.pipelineRun.status).toBe("failed");
    expect(runOf(alone, "vetbase/daily")).toMatchObject({
      status: "blocked",
      error: {
        code: "blocked",
        message:
          '"vetbase/visits", which it reads, copies the data source "old-records", which is not set up in this workspace, so it was not run. Its table keeps the rows it had.',
      },
    });
    expect(runOf(alone, "vetbase/weekly").status).toBe("blocked");
    const further = await ran({ model: "vetbase/weekly" });
    expect(runOf(further, "vetbase/weekly").error.message).toBe(
      '"vetbase/visits", which it reads through "vetbase/daily", copies the data source "old-records", which is not set up in this workspace, so it was not run. Its table keeps the rows it had.',
    );
  });

  test("production refuses it, deployed or promoted, in the same words", async () => {
    const promoted = await alice.post(`${ws(dev)}/promotions`);
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(409);
    expect(promoted.body).toMatchObject({
      code: "bindings_missing",
      detail:
        "The workspace is missing something this bundle needs. Set up each one, then promote again.",
      errors: [{ path: "/sources/old-records", message: UNSET }],
    });
    const deployed = await deploy(prod, ALL);
    expect(deployed.status).toBe(409);
    expect(deployed.body).toMatchObject({
      code: "bindings_missing",
      errors: [{ path: "/sources/old-records", message: UNSET }],
    });
    expect(await tables(prod)).toEqual([]);
    // The model check says so in production, where a deploy would refuse it.
    expect((await deploy(prod, [SOURCE])).status).toBe(201);
    const checked = await alice.post(`${ws(prod)}/models/check`, {
      path: "vetbase/visits",
      body: EXTRACT.body,
    });
    expect(checked.body.problems).toContainEqual(
      expect.objectContaining({
        field: "/body/extract/source",
        message: expect.stringContaining('The data source "old-records" is not set up'),
      }),
    );
  });

  test("once the source is set up and read, a deploy makes the tables, and production takes it", async () => {
    for (const workspace of [dev, prod]) {
      const bound = await alice.put(`${ws(workspace)}/data-source-bindings/old-records`, {
        config: { host: "db.example.com", port: 5432, database: "vetbase", user: "reader" },
        password: "a-reader-password",
      });
      expect(bound.status, JSON.stringify(bound.body)).toBe(204);
    }
    // As a worker's read of the table would leave it (decision 0018 §5).
    await t.db
      .insertInto("data_source_description")
      .values({
        tenant_id: tenant,
        workspace_id: dev,
        source: "old-records",
        table_name: "visit",
        description: JSON.stringify({
          name: "visit",
          key: "visit_no",
          columns: [
            { name: "visit_no", type: "int4", typtype: "b", category: "N", nullable: false },
            { name: "seen_at", type: "timestamptz", typtype: "b", category: "D", nullable: true },
          ],
        }),
        described_at: new Date(),
        task_id: null,
      })
      .execute();
    const deployed = await deploy(dev, ALL);
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect(JSON.stringify(deployed.body.summary.warnings)).not.toContain("old-records");
    expect(await tables(dev)).toEqual(["vetbase/daily", "vetbase/visits", "vetbase/weekly"]);
    const graph = await alice.get(`${ws(dev)}/models/graph`);
    expect(
      (graph.body.models as Any[]).find((one) => one.path === "vetbase/visits").source.setUp,
    ).toBe(true);
    const promoted = await alice.post(`${ws(dev)}/promotions`);
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(201);
    expect(await tables(prod)).toEqual(["vetbase/daily", "vetbase/visits", "vetbase/weekly"]);
  });
});
