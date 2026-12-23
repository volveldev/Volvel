import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/**
 * A retry of a pipeline run after its models were renamed (#1174): the models that ran are found by
 * their resource, so each runs at the path it has now, and never the model that has its old path.
 */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
let t: TestApp;
let alice: Client;
let tenant: string;
let ws: string;
let made = 0;

const fine = (r: Any) => {
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};
/** A model with its key: the path it was first made at, which a rename keeps. */
const model = (key: string, path = key, sql = "select ref from orders"): BundleManifest => ({
  kind: "model",
  schemaVersion: 1,
  path,
  key,
  ownership: "code",
  body: { sql },
});
const ORDERS: BundleManifest = {
  kind: "table",
  schemaVersion: 1,
  path: "orders",
  ownership: "code",
  body: { columns: { ref: { type: "text" } } },
};
const BROKEN = "select 1 / (length(ref) - length(ref)) as x from orders";

async function deploy(...models: BundleManifest[]) {
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.13.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [ORDERS, ...models],
    code: "",
  };
  const stored = fine(
    await alice.post(`${ws}/bundles`, { ...unsigned, digest: bundleDigest(unsigned) }),
  );
  fine(await alice.post(`${ws}/deployments`, { bundleId: stored.id }));
}

/** Runs what was asked for to its end. Returns its ID. */
async function ends(answer: Any): Promise<string> {
  const id = fine(answer).pipelineRun.id as string;
  for (let i = 0; i < 50; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    if ((await read(id)).status !== "running") return id;
  }
  throw new Error("the pipeline run did not end");
}
const start = async (body: Record<string, unknown>) =>
  ends(await alice.post(`${ws}/models/run`, body));
const retry = (id: string, body: Record<string, unknown> = {}) =>
  alice.post(`${ws}/pipeline-runs/${id}/retry`, body);
async function read(id: string) {
  const { pipelineRun, modelRuns } = fine(await alice.get(`${ws}/pipeline-runs/${id}`));
  return { status: pipelineRun.status, ran: modelRuns.map((one: Any) => one.path).sort() };
}
const ranBy = async (answer: Any) => (await read(await ends(answer))).ran;

beforeAll(async () => {
  t = await startTestApp();
  const acme = await tenantWith(t, "acme", ["alice"]);
  tenant = acme.id;
  alice = acme.clients.alice as Client;
}, 60_000);
afterAll(async () => {
  await t?.stop();
});
beforeEach(async () => {
  made += 1;
  const slug = `dev${made}`;
  const { id } = fine(
    await alice.post(`/tenants/${tenant}/workspaces`, { slug, name: slug, type: "dev" }),
  );
  ws = `/tenants/${tenant}/workspaces/${id}`;
  await deploy(model("rv/daily"), model("rv/weekly", "rv/weekly", 'select ref from "rv/daily"'));
  fine(await alice.post(`${ws}/rows/orders`, { rows: [{ ref: "one" }] }));
});

const WEEKLY = model("rv/weekly", "rv/weekly", 'select ref from "rv/days"');

describe("after a model was renamed, and another model took its old path", () => {
  const renamed = () => deploy(model("rv/daily", "rv/days"), WEEKLY, model("rv/new", "rv/daily"));

  test("a run of the model runs it at its new path", async () => {
    const run = await start({ model: "rv/daily" });
    await renamed();
    expect(await ranBy(await retry(run))).toEqual(["rv/days"]);
  });

  test("a run that ends at a renamed model ends there", async () => {
    await deploy(model("rv/weekly"), model("rv/daily", "rv/daily", 'select ref from "rv/weekly"'));
    const run = await start({ model: "rv/weekly", to: ["rv/daily"] });
    await deploy(
      model("rv/weekly"),
      model("rv/daily", "rv/days", 'select ref from "rv/weekly"'),
      model("rv/new", "rv/daily", 'select ref from "rv/weekly"'),
    );
    expect(await ranBy(await retry(run))).toEqual(["rv/days", "rv/weekly"]);
  });

  test("what failed is run at its new path", async () => {
    await deploy(model("rv/daily", "rv/daily", BROKEN));
    const run = await start({ model: "rv/daily" });
    expect((await read(run)).status).toBe("failed");
    await renamed();
    expect(await ranBy(await retry(run, { only: "failed" }))).toEqual(["rv/days"]);
  });

  test("one model of a run is found by the path it ran under, with what reads it", async () => {
    const run = await start({ pipeline: "rv" });
    await renamed();
    expect(await ranBy(await retry(run, { model: "rv/daily" }))).toEqual(["rv/days"]);
    expect(await ranBy(await retry(run, { model: "rv/daily", downstream: true }))).toEqual([
      "rv/days",
      "rv/weekly",
    ]);
  });

  test("one model of a run is found by its new path too", async () => {
    const run = await start({ pipeline: "rv" });
    await deploy(model("rv/daily", "rv/days"), WEEKLY);
    expect(await ranBy(await retry(run, { model: "rv/days" }))).toEqual(["rv/days"]);
  });
});

test("a run of a pipeline whose folder was renamed runs the folder's models now", async () => {
  const run = await start({ pipeline: "rv" });
  await deploy(
    model("rv/daily", "sales/daily"),
    model("rv/weekly", "sales/weekly", 'select ref from "sales/daily"'),
    model("rv/other"),
  );
  expect(await ranBy(await retry(run))).toEqual(["sales/daily", "sales/weekly"]);
});

test("two models that swapped their names each run at the name they have now", async () => {
  const run = await start({ model: "rv/daily" });
  // Through a name that is free, as a person does it.
  await deploy(model("rv/daily", "rv/between"), model("rv/weekly"));
  await deploy(model("rv/daily", "rv/between"), model("rv/weekly", "rv/daily"));
  await deploy(model("rv/daily", "rv/weekly"), model("rv/weekly", "rv/daily"));
  expect(await ranBy(await retry(run))).toEqual(["rv/weekly"]);

  await deploy(model("rv/daily"), model("rv/weekly", "rv/weekly", BROKEN));
  const both = await start({ pipeline: "rv" });
  await deploy(model("rv/daily", "rv/between"), model("rv/weekly"));
  await deploy(model("rv/daily", "rv/between"), model("rv/weekly", "rv/daily"));
  await deploy(model("rv/daily", "rv/weekly"), model("rv/weekly", "rv/daily"));
  // The one that failed was `rv/weekly`: only it runs again, as `rv/daily`.
  expect(await ranBy(await retry(both, { only: "failed" }))).toEqual(["rv/daily"]);
});

test("a pipeline of which one model moved away runs its folder, and says what it leaves out", async () => {
  const run = await start({ pipeline: "rv" });
  await deploy(
    model("rv/daily", "sales/daily"),
    model("rv/weekly", "rv/weekly", 'select ref from "sales/daily"'),
  );
  const again = await ends(await retry(run));
  expect((await read(again)).ran).toEqual(["rv/weekly"]);
  const { pipelineRun } = fine(await alice.get(`${ws}/pipeline-runs/${again}`));
  expect(pipelineRun).toMatchObject({
    pipeline: "rv",
    triggerDetail: { retryOf: run, movedOut: ["sales/daily"] },
  });
});

test("a model that was deleted is named, and the one at its path is not run", async () => {
  const run = await start({ model: "rv/daily" });
  // Two deploys: one that deletes a model and makes another is asked about, as a rename may be.
  await deploy(model("rv/weekly"));
  await deploy(model("rv/weekly"), model("rv/new", "rv/daily"));
  const again = await retry(run);
  expect(again.status).toBe(409);
  expect(again.body.detail).toBe(
    'The model "rv/daily" of this pipeline run was deleted, so the run cannot be retried with it. Start a new run of the models that you need.',
  );
});
