import { newId, sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { asking } from "./kernel/data/model-run.js";
import { tellOwedFailures } from "./kernel/execution/owed-alerts.js";
import {
  advancePipelineRun,
  askUnansweredModelRuns,
  runModelJobs,
  settleModelJobs,
  startChangedModels,
} from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/**
 * A tenant arrives as it was at rest: nothing that was going on goes on here, and what a removed
 * member left behind does not keep it from arriving.
 */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const PASSPHRASE = "correct horse battery staple";
let a: TestApp;
let b: TestApp;

beforeAll(async () => {
  [a, b] = await Promise.all([startTestApp(), startTestApp()]);
}, 120_000);
afterAll(async () => {
  await a?.stop();
  await b?.stop();
});

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const fine = (r: Any) => {
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};
async function setUp(slug: string, who = ["alice", "bob"]) {
  const made = await tenantWith(a, slug, who);
  const alice = made.clients.alice as Client;
  const w = fine(
    await alice.post(`/tenants/${made.id}/workspaces`, { slug: "dev", name: "Dev", type: "dev" }),
  ).id as string;
  return { ...made, alice, w, ws: `/tenants/${made.id}/workspaces/${w}` };
}
async function move(alice: Client, id: string, history: boolean) {
  const out = await alice.post(`/tenants/${id}/exports`, { passphrase: PASSPHRASE, history });
  expect(out.status).toBe(200);
  return b.admin.upload("/instance/tenant-imports", out.bytes, "application/x-tar", {
    "x-export-passphrase": PASSPHRASE,
  });
}

describe("work that was going on when the tenant was exported (#1059)", () => {
  /** A pipeline run of two models, the second reading the first, before either ran. */
  async function piped(slug: string) {
    const s = await setUp(slug);
    const unsigned = {
      formatVersion: 1 as const,
      sdkVersion: "0.5.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: [
        manifest("table", "orders", { columns: { amount: { type: "integer" } } }),
        manifest("model", "one", { sql: "select amount from orders" }),
        manifest("model", "two", { sql: "select amount from one" }),
      ],
      code: "",
    };
    const stored = fine(
      await s.alice.post(`${s.ws}/bundles`, { ...unsigned, digest: bundleDigest(unsigned) }),
    );
    fine(await s.alice.post(`${s.ws}/deployments`, { bundleId: stored.id }));
    fine(await s.alice.post(`${s.ws}/models/run`, { model: "one", downstream: true }));
    return s;
  }
  const states = async (tenant: string) =>
    (
      await sql<Any>`
        select m.model_path as model, m.status, m.finished_at is not null as ended, m.error, p.status as run
        from model_run m join pipeline_run p on p.id = m.pipeline_run_id
        where p.tenant_id = ${tenant} order by 1`.execute(b.db)
    ).rows;
  const runnerPasses = async () => {
    for (let pass = 0; pass < 3; pass += 1) {
      await runModelJobs(b.kernel);
      await settleModelJobs(b.kernel);
    }
  };

  test("a pipeline run in progress arrives canceled, and the tenant can be deleted", async () => {
    const s = await piped("pipe");
    const report = fine(await move(s.alice, s.id, true));
    expect(report.cancelled).toEqual({ runs: 0, flowRuns: 0, pipelineRuns: 1 });
    await runnerPasses();
    const canceled = {
      status: "cancelled",
      ended: true,
      error: expect.objectContaining({ code: "cancelled" }),
      run: "cancelled",
    };
    expect(await states(s.id)).toEqual([
      { model: "one", ...canceled },
      { model: "two", ...canceled },
    ]);
    expect((await b.admin.post(`/tenants/${s.id}/deletion`, { confirm: "pipe" })).status).toBe(204);
  });

  test("a model run with no answer from its database arrives as not known, and its rows are not added again", async () => {
    const s = await setUp("unasked");
    const unsigned = {
      formatVersion: 1 as const,
      sdkVersion: "0.5.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: [
        manifest("table", "orders", { columns: { amount: { type: "integer" } } }),
        manifest("model", "kept", {
          sql: "select amount from orders",
          writeMode: "append",
          triggers: [{ type: "inputs", quietSeconds: 0 }],
        }),
      ],
      code: "",
    };
    const stored = fine(
      await s.alice.post(`${s.ws}/bundles`, { ...unsigned, digest: bundleDigest(unsigned) }),
    );
    fine(await s.alice.post(`${s.ws}/deployments`, { bundleId: stored.id }));
    // Three writes there arrive as one here: the numbers of the changes differ.
    for (const amount of [1, 2, 3])
      fine(await s.alice.post(`${s.ws}/rows/orders`, { rows: [{ amount }] }));
    fine(await s.alice.post(`${s.ws}/models/run`, { model: "kept" }));
    await runModelJobs(a.kernel);
    await settleModelJobs(a.kernel);
    // Its rows are in the table, and the answer to its commit was lost.
    await sql`
      update model_run set status = 'running', finished_at = null,
        error = ${JSON.stringify(asking("connection"))}::jsonb
      where tenant_id = ${s.id}`.execute(a.db);
    await sql`
      update pipeline_run set status = 'running', finished_at = null where tenant_id = ${s.id}`.execute(
      a.db,
    );
    fine(await move(s.alice, s.id, true));
    await sql`update workspace set triggers_paused = false where tenant_id = ${s.id}`.execute(b.db);
    const later = new Date(Date.now() + 3_600_000);
    await askUnansweredModelRuns(b.kernel, later);
    await startChangedModels(b.kernel, later);
    await runnerPasses();
    const arrived = await states(s.id);
    expect(arrived).toMatchObject([
      {
        model: "kept",
        status: "cancelled",
        ended: true,
        error: { code: "not_known" },
        run: "cancelled",
      },
    ]);
    expect(arrived[0].error.message).toContain("Volvel does not know if its rows were saved");
  });

  test("a model that waited for one that had ended does not run", async () => {
    const s = await piped("pipew");
    await sql`
      update model_run set status = 'succeeded', started_at = now(), finished_at = now()
      where tenant_id = ${s.id} and model_path = 'one'`.execute(a.db);
    fine(await move(s.alice, s.id, true));
    await runnerPasses();
    expect((await states(s.id)).map((one: Any) => [one.model, one.status, one.run])).toEqual([
      ["one", "succeeded", "cancelled"],
      ["two", "cancelled", "cancelled"],
    ]);
  });

  test("a failure that nobody was told of before the export is not told of here (#1162)", async () => {
    const s = await piped("untold");
    await sql`
      update pipeline_run set status = 'failed', finished_at = now() - interval '5 minutes',
        error = '{"message": "boom"}' where tenant_id = ${s.id}`.execute(a.db);
    fine(await move(s.alice, s.id, true));
    expect(await tellOwedFailures(b.kernel)).toBe(0);
    // Where it failed, it is still owed.
    expect(await tellOwedFailures(a.kernel)).toBe(1);
  });

  test("a model run that waits for one started after it arrives, wherever the export's batches are cut", async () => {
    const s = await piped("pipelate");
    const first = await a.db
      .selectFrom("pipeline_run")
      .select("id")
      .where("tenant_id", "=", s.id)
      .executeTakeFirstOrThrow();
    // A later run takes "two" while the first run is still at "one".
    fine(await s.alice.post(`${s.ws}/models/run`, { model: "two" }));
    await sql`
      update model_run set status = 'succeeded', started_at = now(), finished_at = now()
      where tenant_id = ${s.id} and model_path = 'one'`.execute(a.db);
    await advancePipelineRun(a.kernel, first.id);
    const runs = await a.db
      .selectFrom("model_run")
      .select(["id", "waiting_for"])
      .where("tenant_id", "=", s.id)
      .orderBy("id")
      .execute();
    expect(runs.map((one) => one.waiting_for)).toEqual([null, runs[2]?.id, null]);
    // An import takes 500 rows at a time: with 498 before them, the later run is in the next 500.
    await sql`
      insert into model_run select (jsonb_populate_record(null::model_run, to_jsonb(m) ||
        jsonb_build_object('id', '00000000-0000-7000-8000-' || lpad(i::text, 12, '0')))).*
      from model_run m, generate_series(1, 498) as i
      where m.id = ${runs[0]?.id}`.execute(a.db);
    fine(await move(s.alice, s.id, true));
    await runnerPasses();
    const here = await states(s.id);
    expect(here).toHaveLength(501);
    expect(here.filter((one: Any) => one.model === "two").map((one: Any) => one.status)).toEqual([
      "cancelled",
      "cancelled",
    ]);
  });

  test("a change the assistant was making arrives as failed", async () => {
    const s = await setUp("acting");
    const conversation = newId();
    const id = newId();
    await a.db
      .insertInto("assistant_conversation")
      .values({
        id: conversation,
        tenant_id: s.id,
        member_id: s.members.alice as string,
        workspace_id: s.w,
      })
      .execute();
    const message = newId();
    await a.db
      .insertInto("assistant_message")
      .values({
        id: message,
        conversation_id: conversation,
        tenant_id: s.id,
        seq: 1,
        role: "assistant",
        parts: "[]",
      })
      .execute();
    await sql`
      insert into assistant_action
        (id, tenant_id, conversation_id, message_id, call_id, position, tool, input, summary, status)
      values (${id}, ${s.id}, ${conversation}, ${message}, 'c1', 0, 'deploy', '{}', 'Deploy', 'running')
    `.execute(a.db);
    fine(await move(s.alice, s.id, true));
    const here = await b.db
      .selectFrom("assistant_action")
      .select(["status", "result"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(here.status).toBe("failed");
    expect(here.result).toContain("was not carried over");
  });
});

describe("a removed member's own dashboards (#1061)", () => {
  const board = async (s: Awaited<ReturnType<typeof setUp>>, title: string) =>
    fine(await (s.clients.bob as Client).post(`${s.ws}/dashboards`, { title })).id as string;
  const remove = async (s: Awaited<ReturnType<typeof setUp>>) =>
    expect((await s.alice.delete(`/tenants/${s.id}/members/${s.members.bob}`)).status).toBe(204);
  const here = async (tenant: string) =>
    (
      await b.db
        .selectFrom("member_dashboard")
        .select(["title", "member_id"])
        .where("tenant_id", "=", tenant)
        .orderBy("title")
        .execute()
    ).map((one) => [one.title, one.member_id]);

  test("do not keep the tenant from arriving, with or without history", async () => {
    for (const history of [false, true]) {
      const s = await setUp(history ? "board-history" : "board");
      await board(s, "Mine");
      await remove(s);
      fine(await move(s.alice, s.id, history));
      expect(await here(s.id)).toEqual([]);
    }
  });

  test("one that others had open arrives too, and a tenant admin has it", async () => {
    const s = await setUp("shared-board");
    const group = fine(await s.alice.post(`/tenants/${s.id}/groups`, { name: "Team" })).id;
    await a.db
      .updateTable("member_dashboard")
      .set({ shared: true })
      .where("id", "=", await board(s, "For everyone"))
      .execute();
    await a.db
      .insertInto("dashboard_share")
      .values({
        dashboard_id: await board(s, "For the team"),
        group_id: group,
        tenant_id: s.id,
      })
      .execute();
    await board(s, "Only Bob's");
    await remove(s);
    fine(await move(s.alice, s.id, false));
    expect(await here(s.id)).toEqual([
      ["For everyone", s.members.alice],
      ["For the team", s.members.alice],
    ]);
    expect(
      await b.db
        .selectFrom("dashboard_share")
        .select("group_id")
        .where("tenant_id", "=", s.id)
        .execute(),
    ).toEqual([{ group_id: group }]);
  });
});

test("an import that fails after its commit keeps the files, because the tenant is there", async () => {
  const s = await setUp("late-fault");
  fine(await s.alice.upload(`${s.ws}/files?name=a.txt`, "bytes", "text/plain"));
  const { storage_key: key } = await a.db
    .selectFrom("file")
    .select("storage_key")
    .where("tenant_id", "=", s.id)
    .executeTakeFirstOrThrow();
  const forget = b.kernel.data.forgetTenant;
  b.kernel.data.forgetTenant = () => {
    throw new Error("Failed after the commit.");
  };
  try {
    expect((await move(s.alice, s.id, false)).status).toBe(500);
  } finally {
    b.kernel.data.forgetTenant = forget;
  }
  expect((await b.admin.get(`/tenants/${s.id}`)).status).toBe(200);
  expect((await b.kernel.storage.get(key)).toString()).toBe("bytes");
});
