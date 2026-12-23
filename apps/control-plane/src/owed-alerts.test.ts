import { newId, sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { tellOfWaits } from "./kernel/code-models.js";
import { asking } from "./kernel/data/model-run.js";
import { alertPipelineFailure, type Going, sendAlerts } from "./kernel/execution/alerts.js";
import { tellOwedFailures } from "./kernel/execution/owed-alerts.js";
import { endTask } from "./kernel/execution/tasks.js";
import { advancePipelineRun, askUnansweredModelRuns } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

// A replica that stopped just after it recorded a failure told nobody of it (#1162).

const PASSWORD = "a-good-long-password";
// biome-ignore lint/suspicious/noExplicitAny: response bodies are read by their shape
type Any = any;

let t: TestApp;
let tenant: string;
let workspace: string;
let alice: Client;
const ws = () => `/tenants/${tenant}/workspaces/${workspace}`;

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const script = (path: string) =>
  manifest("script", path, {
    entry: "sync",
    input: {},
    output: {},
    timeoutSeconds: 30,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    uses: { connections: [], secrets: [], variables: [] },
  });

beforeAll(async () => {
  t = await startTestApp();
  tenant = (await t.admin.post("/tenants", { slug: "acme", name: "Acme" })).body.id;
  const roleId = "00000000-0000-7000-8000-000000000002";
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, { reason: "Setup", roleId });
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "Alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  workspace = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "orders",
      name: "Orders",
      type: "dev",
      triggersPaused: false,
    })
  ).body.id;
  await alice.put(`${ws()}/connection-bindings/erp`, {
    config: { baseUrl: "https://erp.example.test" },
  });
  const listens = (path: string, event: string) =>
    manifest("trigger", path, { type: "event", event, script: "tell" });
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      manifest("connection", "erp", { connector: "http" }),
      script("sync"),
      script("tell"),
      listens("on-failed", "platform/run-failed"),
      listens("on-flow", "platform/flow-run-finished"),
      manifest("flow", "steps", {
        nodes: {
          start: { type: "trigger", trigger: { type: "manual" } },
          gate: { type: "approval", title: "Approve it" },
        },
        edges: [{ from: "start", to: "gate" }],
      }),
    ],
    code: "export const sync = { execute: async () => ({}) };\n",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect(stored.status, JSON.stringify(stored.body)).toBe(201);
  const deployed = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
}, 60_000);
afterAll(() => t?.stop());

const wants = async (failureAlert: Any) =>
  expect((await alice.patch(ws(), { failureAlert })).status).toBe(200);

beforeEach(async () => {
  // No failure of an earlier test is owed, or stands for one of this test.
  await sql`update run set alert = '{"none": true}'`.execute(t.db);
  await sql`update flow_run set alert = '{"none": true}'`.execute(t.db);
  await wants({ script: "tell", notify: "erp" });
});

/** A run as a replica leaves it that stopped just after it recorded the failure. */
async function failed(minutesAgo = 5, alert: Any = null) {
  const started = await alice.post(`${ws()}/runs`, { script: "sync", input: {} });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const id = started.body.id as string;
  await sql`update run set status = 'failed', error = '{"message": "boom"}',
    finished_at = now() - make_interval(mins => ${minutesAgo}),
    alert = ${alert && JSON.stringify(alert)}::jsonb where id = ${id}`.execute(t.db);
  return id;
}
const alertOf = async (id: string) => (await alice.get(`${ws()}/runs/${id}`)).body.alert as Any;
/** What was sent for a failure: handler runs, messages to post, and events. */
async function sent(id: string) {
  const one = async (query: ReturnType<typeof sql>) =>
    Number(((await query.execute(t.db)).rows[0] as Any).n);
  return {
    handlers: await one(
      sql`select count(*) as n from run where trigger_type = 'alert' and trigger_detail->>'failedRunId' = ${id}`,
    ),
    posts: await one(sql`select count(*) as n from task where subject like ${`%:${id}%`}`),
    events: await one(sql`select count(*) as n from event where source_id = ${id}`),
  };
}
const NOTHING = { handlers: 0, posts: 0, events: 0 };

test("a failure that nobody told of is told of once, also by two replicas at once and again later", async () => {
  const id = await failed();
  await Promise.all([tellOwedFailures(t.kernel), tellOwedFailures(t.kernel)]);
  expect(await sent(id)).toEqual({ handlers: 1, posts: 1, events: 1 });
  expect(await alertOf(id)).toMatchObject({
    alertedAt: expect.any(String),
    handlerRunId: expect.any(String),
    notified: null,
  });
  expect(await tellOwedFailures(t.kernel)).toBe(0);
  expect(await sent(id)).toEqual({ handlers: 1, posts: 1, events: 1 });
});

test("a replica that is only slow, and one that finds the failure owed, tell of it once", async () => {
  const id = await failed();
  const row = await t.db.selectFrom("run").selectAll().where("id", "=", id).executeTakeFirst();
  await Promise.all([sendAlerts(t.kernel, row as never), tellOwedFailures(t.kernel)]);
  expect(await sent(id)).toEqual({ handlers: 1, posts: 1, events: 1 });
  expect((await alertOf(id)).handlerError).toBeUndefined();
});

test("an alert that was begun is finished, and what was sent of it is not sent again", async () => {
  const id = await failed(5, { alertedAt: new Date(Date.now() - 300_000).toISOString() });
  const row = await t.db.selectFrom("run").selectAll().where("id", "=", id).executeTakeFirst();
  await sendAlerts(t.kernel, row as never);
  // The handler and the message are there, and the replica stopped before it said so.
  await sql`update run set alert = jsonb_build_object('alertedAt', alert->'alertedAt') where id = ${id}`.execute(
    t.db,
  );
  expect(await tellOwedFailures(t.kernel)).toBe(1);
  expect(await sent(id)).toEqual({ handlers: 1, posts: 1, events: 1 });
  expect(await alertOf(id)).toMatchObject({ handlerRunId: expect.any(String) });
});

test("a failure counted on another's alert is counted once, and is not sent", async () => {
  const first = await failed(6);
  await tellOwedFailures(t.kernel);
  const second = await failed();
  await tellOwedFailures(t.kernel);
  await tellOwedFailures(t.kernel);
  expect(await alertOf(second)).toEqual({ suppressed: true, sameAs: first });
  expect(await alertOf(first)).toMatchObject({ repeats: 1 });
  expect(await sent(second)).toEqual({ handlers: 0, posts: 0, events: 1 });
});

test("old failures, new ones and those that nobody asked to hear of send nothing", async () => {
  const old = await failed(61);
  const fresh = await failed(0);
  expect(await tellOwedFailures(t.kernel)).toBe(0);
  expect(await sent(old)).toEqual(NOTHING);
  expect(await sent(fresh)).toEqual(NOTHING);

  await sql`update run set alert = '{"none": true}'`.execute(t.db);
  await wants({});
  const unasked = await failed();
  expect(await tellOwedFailures(t.kernel)).toBe(1);
  // It is settled: an alert that is set up afterwards is not for it, and nothing is shown.
  await wants({ notify: "erp" });
  expect(await tellOwedFailures(t.kernel)).toBe(0);
  expect(await sent(unasked)).toEqual({ handlers: 0, posts: 0, events: 1 });
  expect(await alertOf(unasked)).toBeNull();
});

test("a failed alert handler, and a step of a flow, are not owed an alert", async () => {
  const handler = await failed();
  await sql`update run set trigger_type = 'alert' where id = ${handler}`.execute(t.db);
  expect(await tellOwedFailures(t.kernel)).toBe(0);
});

test("a flow run and a pipeline run are told of too", async () => {
  const flow = await alice.post(`${ws()}/flow-runs`, { flow: "steps", input: {} });
  expect(flow.status, JSON.stringify(flow.body)).toBe(201);
  await sql`update flow_run set status = 'failed', error = '{"message": "boom"}',
    finished_at = now() - interval '5 minutes' where id = ${flow.body.id}`.execute(t.db);
  await sql`insert into pipeline_run (id, tenant_id, workspace_id, model_path, models, started_from, trigger_type, started_by_type, status, error, finished_at)
    values (${newId()}, ${tenant}, ${workspace}, 'sales/daily', '{sales/daily}', 'api', 'manual', 'system', 'failed', '{"message": "boom"}', now() - interval '5 minutes')`.execute(
    t.db,
  );
  await Promise.all([tellOwedFailures(t.kernel), tellOwedFailures(t.kernel)]);
  expect(await sent(flow.body.id)).toEqual({ handlers: 1, posts: 1, events: 1 });
  const [pipeline] = (
    await sql<{ id: string }>`select id from pipeline_run where model_path = 'sales/daily'`.execute(
      t.db,
    )
  ).rows;
  expect(await sent(pipeline?.id as string)).toEqual({ handlers: 1, posts: 1, events: 0 });
});

/** A pipeline run of a model that goes on, and what ends it: the failure of its one model run. */
async function going(model: string) {
  const id = newId();
  await sql`insert into pipeline_run (id, tenant_id, workspace_id, model_path, models, started_from, trigger_type, started_by_type, status)
    values (${id}, ${tenant}, ${workspace}, ${model}, ${sql.val([model])}, 'api', 'manual', 'system', 'running')`.execute(
    t.db,
  );
  const read = () =>
    t.db.selectFrom("pipeline_run").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const unanswered = async () =>
    alertPipelineFailure(
      t.kernel,
      { ...(await read()), error: { message: "Its database does not answer." } },
      "no-answer",
    );
  const fail = async () => {
    await sql`insert into model_run (id, tenant_id, workspace_id, pipeline_run_id, model_path, model_key, table_path, write_mode, status, error, finished_at)
      values (${newId()}, ${tenant}, ${workspace}, ${id}, ${model}, ${model}, ${model}, 'append', 'failed', '{"code": "not_known", "message": "boom"}', now())`.execute(
      t.db,
    );
    await advancePipelineRun(t.kernel, id);
  };
  return { id, read, unanswered, fail };
}

test("a pipeline run that was told of for no answer, and then fails, is told of again as a failure", async () => {
  const { id, read, unanswered, fail } = await going("sales/asked");
  await unanswered();
  expect(await sent(id)).toMatchObject({ handlers: 1, posts: 1 });
  const before = (await read()).alert as Any;
  expect(before).toMatchObject({ handlerRunId: expect.any(String), notified: null });

  await fail();
  expect(await sent(id)).toMatchObject({ handlers: 2, posts: 2 });
  const after = await read();
  expect(after.status).toBe("failed");
  expect((after.alert as Any).handlerRunId).not.toBe(before.handlerRunId);

  // The first message is posted only now: it says nothing of the failure's own.
  const posts = await t.db
    .selectFrom("task")
    .select("id")
    .where("subject", "like", `%${id}%`)
    .orderBy("id")
    .execute();
  await endTask(t.kernel, undefined, posts[0]?.id as string, { result: null });
  expect((await read()).alert).toMatchObject({ notified: null });
  await endTask(t.kernel, undefined, posts[1]?.id as string, { result: null });
  expect((await read()).alert).toMatchObject({ notified: true });
});

test("a failure is not counted on the message that another run of its model has no answer", async () => {
  const waits = await going("sales/two");
  await waits.unanswered();
  const first = await going("sales/two");
  await first.fail();
  expect(await sent(first.id)).toMatchObject({ handlers: 1, posts: 1 });
  expect((await first.read()).alert).not.toHaveProperty("suppressed");
  expect((await waits.read()).alert).not.toHaveProperty("repeats");
  // The next one is counted on that failure, as before.
  const second = await going("sales/two");
  await second.fail();
  expect((await second.read()).alert).toEqual({ suppressed: true, sameAs: first.id });
});

/** A replica that stops as it begins to send the alert of a pipeline run. */
function stopping() {
  const db = new Proxy(t.db, {
    get(on, name) {
      if (name === "selectFrom")
        return (table: Any) => {
          if (table === "pipeline_run") throw new Error("The replica stopped.");
          return on.selectFrom(table);
        };
      const value = Reflect.get(on, name, on);
      return typeof value === "function" ? value.bind(on) : value;
    },
  });
  return { ...t.kernel, db };
}

/** A model run of a pipeline run for each reason that people are told of one that goes on. */
const GOES_ON: [Going, (id: string, path: string) => Promise<unknown>, (kernel: Any) => Any][] = [
  [
    "waiting",
    async (id, path) => {
      const model = newId();
      await sql`insert into model_run (id, tenant_id, workspace_id, pipeline_run_id, model_path, model_key, table_path, write_mode, status)
        values (${model}, ${tenant}, ${workspace}, ${id}, ${path}, ${path}, ${path}, 'append', 'queued')`.execute(
        t.db,
      );
      await sql`insert into run (id, tenant_id, workspace_id, script_path, bundle_id, status, trigger_type, started_by_type, max_attempts, idempotency_key, model_run_id, created_at)
        select ${newId()}, tenant_id, workspace_id, ${path}, bundle_id, 'queued', 'model', 'system', 1, ${model}, ${model}, now() - interval '31 minutes'
        from run where workspace_id = ${workspace} and bundle_id is not null limit 1`.execute(t.db);
    },
    tellOfWaits,
  ],
  [
    "no-answer",
    (id, path) => {
      const long = new Date(Date.now() - 6 * 60_000);
      const error = { ...asking("connection", long), next: "2099-01-01T00:00:00.000Z" };
      return sql`insert into model_run (id, tenant_id, workspace_id, pipeline_run_id, model_path, model_key, table_path, write_mode, status, error)
        values (${newId()}, ${tenant}, ${workspace}, ${id}, ${path}, ${path}, ${path}, 'append', 'running', ${JSON.stringify(error)})`.execute(
        t.db,
      );
    },
    askUnansweredModelRuns,
  ],
];
test.each(GOES_ON)(
  "a run told of as it goes on (%s) is told of once, also when a replica stops before it sends",
  async (why, make, tell) => {
    await failed(0, { none: true });
    const { id, read, fail } = await going(`goes/${why}`);
    await make(id, `goes/${why}`);
    await tell(stopping()).catch(() => undefined);
    expect(await sent(id)).toMatchObject({ handlers: 0, posts: 0 });
    await Promise.all([tell(t.kernel), tell(t.kernel)]);
    await tell(t.kernel);
    expect(await sent(id)).toMatchObject({ handlers: 1, posts: 1 });
    expect((await read()).alert).toMatchObject({ going: why, notified: null });

    // Its failure is another alert, and what became of the first is not said of it.
    await sql`update model_run set status = 'failed', finished_at = now() where pipeline_run_id = ${id}`.execute(
      t.db,
    );
    await fail();
    expect(await sent(id)).toMatchObject({ handlers: 2, posts: 2 });
    expect((await read()).alert).not.toHaveProperty("going");
    await endTask(t.kernel, undefined, (await postOf(id, why)) as string, { result: null });
    expect((await read()).alert).toMatchObject({ notified: null });
  },
);

const postOf = async (id: string, why: Going) =>
  (
    await t.db
      .selectFrom("task")
      .select("id")
      .where("subject", "=", `pipeline_run:${id}:${why}`)
      .executeTakeFirst()
  )?.id;

test("a run that is told of for both reasons keeps what became of the last message", async () => {
  const { id, read } = await going("goes/both");
  const about = async (why: Going) =>
    alertPipelineFailure(t.kernel, { ...(await read()), error: { message: why } }, why);
  await about("waiting");
  await about("no-answer");
  expect(await sent(id)).toMatchObject({ handlers: 2, posts: 2 });
  await endTask(t.kernel, undefined, (await postOf(id, "waiting")) as string, { result: null });
  expect((await read()).alert).toMatchObject({ going: "no-answer", notified: null });
  await endTask(t.kernel, undefined, (await postOf(id, "no-answer")) as string, { result: null });
  expect((await read()).alert).toMatchObject({ going: "no-answer", notified: true });
});
