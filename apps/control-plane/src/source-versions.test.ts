import { setTimeout as sleep } from "node:timers/promises";
import { Database, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { readTools } from "./kernel/assistant/read-tools.js";
import type { Caller } from "./kernel/assistant/tools.js";
import { check, checkMany } from "./kernel/authorize.js";
import { pruneVersions, readDueSchemas } from "./kernel/data/source-versions.js";
import { forbidden } from "./kernel/errors.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";
import { until } from "./testing-flows.js";

/**
 * A data source's schema kept as versions, and a change checked against what reads it (decision
 * 0026, #597). The source is a Postgres of its own, read by a real worker, as a client's would be.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let url: string;
let alice: Client;
let aliceId: string;
let tenant: string;
let dev: string;
let worker: Worker | undefined;
let working: Promise<unknown> | undefined;
let sourceDb: TestDatabase;
let source: Database;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const there = () => source.router.platform();

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});

const SOURCE = manifest("data_source", "old-records", { connector: "postgres" });
const VISITS = manifest("model", "visits", {
  extract: {
    source: "old-records",
    table: "visit",
    columns: ["visit_no", "fee_amt", "status", "notes"],
  },
});
// Five models downstream, as decision 0026 measured them: two read the extract, two read those.
const MODELS = [
  manifest("model", "daily_visits", {
    sql: "select status, sum(fee_amt) as fees from visits group by status",
  }),
  manifest("model", "branch_month", { sql: "select status, fees from daily_visits" }),
  manifest("model", "fee_bands", {
    sql: "select visit_no, case when fee_amt > 100 then 'high' else 'low' end as band from visits",
  }),
  manifest("model", "band_counts", {
    sql: "select band, count(*) as n from fee_bands group by band",
  }),
  manifest("model", "late_changes", { sql: "select visit_no from visits" }),
];
const ALL = [SOURCE, VISITS, ...MODELS];

async function deploy(manifests: BundleManifest[]) {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  const answer = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body;
}

/** Waits until no `describe-source` task of the workspace is queued or running, then a moment. */
async function readsEnded() {
  for (let i = 0; i < 200; i += 1) {
    const open = await t.db
      .selectFrom("task")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("kind", "=", "describe-source")
      .where("status", "in", ["queued", "running"])
      .execute();
    if (open.length === 0) {
      // A finding is made once the read is committed.
      await sleep(300);
      return;
    }
    await sleep(100);
  }
  throw new Error("the reads did not end");
}

const schema = async (query = "") => {
  const answer = await alice.get(`${ws()}/data-source-schemas/old-records${query}`);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
};
const versionsOf = async () =>
  t.db
    .selectFrom("data_source_version")
    .selectAll()
    .where("workspace_id", "=", dev)
    .where("table_name", "=", "visit")
    .orderBy("first_seen_at")
    .execute();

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
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "alice",
    password: PASSWORD,
  });
  aliceId = member.body.id;
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main-dev",
      name: "Dev",
      type: "dev",
      triggersPaused: false,
    })
  ).body.id;

  sourceDb = await createTestDatabase();
  source = new Database({ connectionString: sourceDb.connectionString });
  await sql`create table visit (visit_no int primary key, fee_amt numeric(9,2), status text,
    notes varchar(40), private text)`.execute(there());
  await sql`insert into visit select n, n * 1.5, 'seen', null, 'x' from generate_series(1, 20) as n`.execute(
    there(),
  );

  await deploy([SOURCE]);
  const parsed = new URL(sourceDb.connectionString);
  const bound = await alice.put(`${ws()}/data-source-bindings/old-records`, {
    config: {
      host: parsed.hostname,
      port: Number(parsed.port),
      database: parsed.pathname.slice(1),
      user: decodeURIComponent(parsed.username),
    },
    password: decodeURIComponent(parsed.password),
  });
  expect(bound.status, JSON.stringify(bound.body)).toBe(204);
  const token = (await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "reader" })).body
    .token;
  worker = new Worker({ url, token, claimWaitSeconds: 1 });
  working = worker.run();
  await deploy(ALL);
  await readsEnded();
  // The workspace's failure alert posts to a connection: here, one that is not set up, so what
  // was tried is kept on the finding.
  await t.db
    .updateTable("workspace")
    .set({ failure_alert: JSON.stringify({ notify: "chat" }) })
    .where("id", "=", dev)
    .execute();
}, 120_000);

afterAll(async () => {
  worker?.stop();
  await working;
  await t.stop();
  await source.close();
  await sourceDb.drop();
});

describe("a source's schema as versions (decision 0026 §1, §3)", () => {
  test("the deploy's read is the first version, and a read that finds it unchanged keeps none", async () => {
    const first = await versionsOf();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      asked: "deploy",
      changes: [{ change: "first read", weight: "none" }],
    });
    // The worker gives each column its type as written.
    expect((first[0] as Any).description.columns[1]).toMatchObject({
      name: "fee_amt",
      shown: "numeric(9,2)",
    });

    const asked = await alice.post(`${ws()}/data-source-reads/old-records`, { table: "visit" });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    await readsEnded();
    const again = await versionsOf();
    expect(again).toHaveLength(1);
    expect(again[0]?.last_seen_at.getTime()).toBeGreaterThan(
      (first[0] as Any).last_seen_at.getTime(),
    );
  });

  test("a widening is a note in the history, and finds nothing", async () => {
    await sql`alter table visit alter column notes type varchar(80)`.execute(there());
    expect(await readDueSchemas(t.kernel)).toBe(1);
    await readsEnded();
    const versions = await versionsOf();
    expect(versions).toHaveLength(2);
    expect(versions[1]).toMatchObject({
      asked: "schedule",
      changes: [
        {
          column: "notes",
          change: "retyped",
          from: "character varying(40)",
          to: "character varying(80)",
          weight: "note",
        },
      ],
    });
    // Asked on the schedule a moment ago: not asked again until the interval has passed.
    expect(await readDueSchemas(t.kernel)).toBe(0);
    expect((await schema()).findings).toEqual([]);
  });

  test("a change that breaks the extract is found, with the models downstream it breaks", async () => {
    await sql`alter table visit alter column fee_amt type varchar(12)`.execute(there());
    await sql`alter table visit drop column status`.execute(there());
    await alice.post(`${ws()}/data-source-reads/old-records`, {});
    await readsEnded();
    // The finding is made after the read is committed, and `notified` is written last, in a step
    // of its own after `alertedAt`.
    const kept = await until(async () => {
      const findings = await t.db
        .selectFrom("data_source_finding")
        .selectAll()
        .where("workspace_id", "=", dev)
        .execute();
      return typeof findings[0]?.alert?.notified === "boolean" && findings;
    }, 30_000);
    const body = await schema();
    expect(body.findings).toHaveLength(1);
    const [finding] = body.findings;
    expect(finding.extract).toBe("visits");
    expect(finding.changes.map((one: Any) => [one.column, one.change, one.weight])).toEqual([
      ["status", "dropped", "breaks"],
      ["fee_amt", "retyped", "breaks"],
      // Against the version the extract was built from: the widening before it is a note.
      ["notes", "retyped", "note"],
    ]);
    const broken = Object.fromEntries(finding.breaks.map((one: Any) => [one.model, one.error]));
    expect(Object.keys(broken).sort()).toEqual(["daily_visits", "fee_bands"]);
    expect(broken.fee_bands).toMatch(/operator does not exist: (character varying|text) > integer/);
    expect(finding.unchecked).toEqual(
      expect.arrayContaining([
        { model: "branch_month", why: "reads a model that breaks", via: "daily_visits" },
        { model: "band_counts", why: "reads a model that breaks", via: "fee_bands" },
      ]),
    );
    expect(finding.words.headline).toMatch(/^old-records changed on .+, and it breaks visits\.$/);
    // The check rolled back: the real tables are as the deploy made them.
    const visits = await alice.get(`${ws()}/rows/visits?limit=1`);
    expect(visits.status).toBe(200);

    // The history: the table's versions, newest first, with their words.
    const table = body.tables.find((one: Any) => one.name === "visit");
    expect(table.copiedBy).toEqual(["visits"]);
    expect(table.versions).toHaveLength(3);
    expect(table.versions[0].asked).toBe("person");
    expect(table.versions[0].changes.map((one: Any) => one.said)).toContain("`status` is gone.");
    expect(table.columns.find((one: Any) => one.name === "fee_amt")).toEqual({
      name: "fee_amt",
      sourceType: "character varying(12)",
      type: "text",
      nullable: true,
    });

    // Sent once, through the workspace's failure alert, and kept on the finding.
    expect(kept).toHaveLength(1);
    expect(kept[0]?.alert).toMatchObject({ alertedAt: expect.any(String), notified: false });

    // The graph and the editor's check mark the extract and the models it breaks.
    const graph = (await alice.get(`${ws()}/models/graph`)).body;
    const node = (path: string) => graph.models.find((one: Any) => one.path === path);
    expect(node("visits").finding).toMatchObject({ is: "extract", extract: "visits" });
    expect(node("daily_visits").finding).toMatchObject({
      is: "breaks",
      text: 'A change in old-records breaks this model: `column "status" does not exist`',
    });
    expect(node("late_changes").finding).toBeUndefined();
    const checked = await alice.post(`${ws()}/models/check`, {
      path: "fee_bands",
      body: MODELS[2]?.body,
    });
    expect(checked.body.finding).toMatchObject({ is: "breaks" });

    // The list of sources counts it.
    const list = (await alice.get(`${ws()}/data-source-schemas`)).body.items;
    expect(list).toEqual([
      expect.objectContaining({ path: "old-records", bound: true, tables: 1, findings: 1 }),
    ]);
  });

  test("a read that finds the same change again keeps nothing new and sends nothing", async () => {
    await alice.post(`${ws()}/data-source-reads/old-records`, { table: "visit" });
    await readsEnded();
    expect(await versionsOf()).toHaveLength(3);
    const kept = await t.db
      .selectFrom("data_source_finding")
      .selectAll()
      .where("workspace_id", "=", dev)
      .execute();
    expect(kept).toHaveLength(1);
    expect(kept[0]?.closed_at).toBeNull();
  });

  test("the assistant reads the change: what changed and when, what it breaks, the fix and links, from the source's table, the extract's and a model it breaks (#601)", async () => {
    const principal = { type: "member" as const, id: aliceId };
    const caller: Caller = {
      principal,
      allowed: async (permission, target) =>
        (await check(t.db, principal, permission, target)).allowed,
      allowedMany: async (permission, targets) =>
        (await checkMany(t.db, principal, permission, targets)).map((one) => one.allowed),
      authorize: async (permission, target) => {
        if (!(await check(t.db, principal, permission, target)).allowed) {
          throw forbidden(permission);
        }
      },
      mutate: async () => {
        throw new Error("Nothing is written here.");
      },
    };
    const tools = await readTools(t.kernel, caller, { id: dev, tenantId: tenant, slug: "dev" });
    const call = (name: string, input: Record<string, unknown>) =>
      tools.find((one) => one.name === name)?.call(input) as Promise<Any>;
    const finding = (await schema()).findings[0];
    const root = `/t/${tenant}/workspaces/${dev}`;
    const said = {
      source: "old-records",
      table: "visit",
      extract: "visits",
      foundAt: finding.foundAt,
      // In the words the source's page, the graph and the alert say it.
      said: finding.words.text,
      links: {
        extract: `${root}/pipelines/edit/visits`,
        source: `${root}/sources/old-records?item=visit`,
        breaks: {
          daily_visits: `${root}/pipelines/edit/daily_visits`,
          fee_bands: `${root}/pipelines/edit/fee_bands`,
        },
      },
    };
    expect(said.said).toMatch(/^old-records changed on .+, and it breaks visits\. /);
    expect(said.said).toContain("Change the models, then deploy again.");
    // "What changed in the old records?"
    expect((await call("list_tables", { source: "old-records" })).changed).toEqual([said]);
    expect(
      (await call("describe_table", { source: "old-records", table: "visit" })).changed,
    ).toEqual([said]);
    // "Why did the visits extract fail?", and a model downstream.
    expect((await call("describe_table", { table: "visits" })).changed).toEqual([said]);
    expect((await call("describe_table", { table: "daily_visits" })).changed).toEqual([said]);
    expect((await call("describe_table", { table: "branch_month" })).changed).toEqual([said]);
    // A model the change does not reach says nothing of it.
    expect((await call("describe_table", { table: "late_changes" })).changed).toBeUndefined();
  });

  test("the extract's run checks its table in its snapshot, and its read is kept", async () => {
    // Changed back while nobody looked: the run's own check finds the table as it was built.
    await sql`alter table visit add column status text`.execute(there());
    await sql`alter table visit alter column fee_amt type numeric(9,2) using fee_amt::numeric`.execute(
      there(),
    );
    const started = await alice.post(`${ws()}/models/run`, { model: "visits" });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const { runModelJobs, settleModelJobs } = await import("./kernel/pipelines.js");
    for (let i = 0; i < 300; i += 1) {
      await runModelJobs(t.kernel);
      await settleModelJobs(t.kernel);
      const run = await alice.get(`${ws()}/pipeline-runs/${started.body.pipelineRun.id}`);
      if (run.body.pipelineRun.finishedAt) break;
      await sleep(100);
    }
    await sleep(500);
    const versions = await versionsOf();
    expect(versions.at(-1)).toMatchObject({ asked: "run" });
    // The column came back last: compared with the version before, it is a drop and an add.
    const finding = await t.db
      .selectFrom("data_source_finding")
      .select(["closed_at", "closed_why"])
      .where("workspace_id", "=", dev)
      .executeTakeFirstOrThrow();
    expect(finding).toMatchObject({ closed_why: "changed back" });
  });

  test("a deploy takes a change that breaks no model, and closes its finding", async () => {
    await sql`alter table visit drop column notes`.execute(there());
    await alice.post(`${ws()}/data-source-reads/old-records`, { table: "visit" });
    await readsEnded();
    const [open] = (await schema()).findings;
    expect(open.breaks).toEqual([]);
    expect(open.words.consequence).toMatch(/No model downstream breaks/);
    // `columns:` names `notes`: the extract must stop copying it, and the deploy then takes it.
    const fixed = manifest("model", "visits", {
      extract: {
        source: "old-records",
        table: "visit",
        columns: ["visit_no", "fee_amt", "status"],
      },
    });
    const deployed = await deploy([SOURCE, fixed, ...MODELS]);
    expect((await schema()).findings).toEqual([]);
    const closed = await t.db
      .selectFrom("data_source_finding")
      .select("closed_why")
      .where("workspace_id", "=", dev)
      .orderBy("found_at", "desc")
      .executeTakeFirstOrThrow();
    expect(closed.closed_why).toBe("deployed");
    const review = (deployed.summary?.models ?? []).find((one: Any) => one.path === "visits");
    expect(review?.table.join(" ") ?? "").toMatch(/takes the change found in old-records/);
    // The deploy's version is the extract's: never trimmed while it names it.
    const built = await t.db
      .selectFrom("extract_built_from")
      .select("version_id")
      .executeTakeFirstOrThrow();
    expect(built.version_id).toBe((await versionsOf()).at(-1)?.id);
  });

  test("versions past their keeping are trimmed, never the last 20 or one an extract names", async () => {
    const base = await versionsOf();
    const old = new Date(Date.now() - 500 * 86_400_000);
    for (let n = 0; n < 25; n += 1) {
      await t.db
        .insertInto("data_source_version")
        .values({
          id: crypto.randomUUID(),
          tenant_id: tenant,
          workspace_id: dev,
          source: "old-records",
          table_name: "visit",
          description: null,
          changes: "[]",
          first_seen_at: new Date(old.getTime() - n * 1000),
          last_seen_at: new Date(old.getTime() - n * 1000),
          task_id: null,
          asked: "schedule",
          asked_by: null,
        })
        .execute();
    }
    const removed = await pruneVersions(t.db);
    const left = await versionsOf();
    expect(left).toHaveLength(20);
    expect(removed).toBe(base.length + 25 - 20);
    const built = await t.db
      .selectFrom("extract_built_from")
      .select("version_id")
      .executeTakeFirstOrThrow();
    expect(left.some((one) => one.id === built.version_id)).toBe(true);
  });
});
