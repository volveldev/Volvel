import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Database, newId, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { type Bundle, type BundleManifest, bundleDigest, type ModelBody } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import {
  DESCRIBE_WAIT_MS,
  describeWait,
  EDITOR_READ_WAIT_MS,
  editorReadWait,
} from "./kernel/data/source-descriptions.js";
import { endTask } from "./kernel/execution/tasks.js";
import { checkWorkspaceModel } from "./kernel/models.js";
import { pruneOnce } from "./kernel/retention.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";
/** The whole file runs twice: `*-dedicated.test.ts` runs it with the tables in a database of their own. */
const OWN_DATABASE = process.env.VX_DATA_MODE === "dedicated";

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let alice: Client;
let aliceId: string;
let bob: { id: string; client: Client };
let other: Client;
let worker: Worker;
let working: Promise<unknown>;
let externalDb: TestDatabase;
let external: Database;
let sourceConfig: Record<string, unknown>;
let sourcePassword: string;
let workerToken: string;

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;
const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const object = { type: "object" };
const script = (path: string, entry: string, uses: Record<string, string[]> = {}) =>
  manifest("script", path, {
    entry,
    input: object,
    output: object,
    timeoutSeconds: 30,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    uses: { connections: [], secrets: [], variables: [], ...uses },
  });

const code = `
export const writer = { execute: async (input, ctx) => {
  const tasks = ctx.table("tasks");
  const made = await tasks.insert({ title: input.title, owner_id: input.owner });
  const many = await tasks.insertMany([{ title: input.title + " (2)" }, { title: input.title + " (3)" }]);
  const changed = await tasks.update(many[0].id, { done: true });
  await tasks.delete(many[1].id);
  const found = await tasks.find({ filter: { column: "title", op: "contains", value: input.title }, sort: ["title"] });
  const totals = await tasks.aggregate({ group: ["done"], measures: ["count"], sort: ["-count"] });
  return { id: made.id, titles: found.map((row) => row.title), done: changed.done, gone: await tasks.get(many[1].id), totals: totals.items };
} };
export const asPerson = { execute: async (input, ctx) => {
  const mine = ctx.table("tasks").as(input.person);
  const titles = (await mine.find({ sort: ["title"] })).map((row) => row.title);
  let forged = "allowed";
  try { await mine.insert({ title: "not mine", owner_id: input.someoneElse }); } catch (error) { forged = error.message; }
  const own = await mine.insert({ title: "written for them" });
  return { titles, forged, ownOwner: own.owner_id, all: (await ctx.table("tasks").find()).length };
} };
export const asGroup = { execute: async (input, ctx) => {
  const notes = ctx.table("notes");
  const theirs = (await notes.as(input.person).find({ sort: ["title"] })).map((row) => row.title);
  let wrote = "allowed";
  try { await notes.as(input.person).insert({ title: "by them", team: "ops" }); } catch (error) { wrote = error.message; }
  return { theirs, wrote, all: (await notes.find()).length };
} };
export const attacher = { execute: async (input, ctx) => {
  const said = async (work) => { try { await work(); return "allowed"; } catch (error) { return error.message; } };
  const mine = ctx.table("tasks").as(input.person);
  return {
    insert: await said(() => mine.insert({ title: "with a file", attachment: input.file })),
    update: await said(() => mine.update(input.row, { attachment: input.file })),
    workspace: await said(() => ctx.table("tasks").insert({ title: "as the workspace", attachment: input.file })),
  };
} };
export const undeclared = { execute: async (input, ctx) => ({ rows: await ctx.table("tasks").find() }) };
export const erpSync = { execute: async (input, ctx) => {
  const customers = ctx.source("erp").table("customers");
  const vip = await customers.find({ filter: { column: "vip", value: true }, sort: ["name"] });
  const added = await customers.insert({ name: input.name, balance: 12.5 });
  const updated = await customers.update(String(added.id), { vip: true });
  return { vip: vip.map((row) => row.name), added: added.name, nowVip: updated.vip };
} };
export const filer = { execute: async (input, ctx) => {
  const stored = await ctx.files.put("report.txt", "Total: " + input.total, "text/plain");
  const read = await ctx.files.get(stored.id);
  const row = await ctx.table("tasks").insert({ title: "with a file", attachment: stored.id });
  return { id: stored.id, name: read.name, type: read.contentType, text: Buffer.from(read.content).toString("utf8"), attachment: row.attachment };
} };
export const swapper = { execute: async (input, ctx) => {
  const row = await ctx.table("tasks").update(input.row, { attachment: input.file });
  return { attachment: row.attachment };
} };
export const sink = { execute: async (input) => ({ got: input }) };
export const looper = { execute: async (input, ctx) => ({ id: (await ctx.table("tasks").insert({ title: "again" })).id }) };
export const counter = { execute: async (input, ctx) => (await ctx.table("tasks").aggregate({ measures: ["count"] })) };
`;

function bundle(extra: BundleManifest[] = []): Bundle {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.2.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      manifest("table", "tasks", {
        columns: {
          title: { type: "text", required: true },
          done: { type: "boolean", default: false },
          owner_id: { type: "uuid" },
          attachment: { type: "file" },
        },
        policy: { type: "owner", column: "owner_id" },
      }),
      manifest("table", "notes", {
        columns: { title: { type: "text", required: true }, team: { type: "text" } },
        policy: {
          type: "rules",
          rules: [{ allow: "read", when: { column: "team", in: "groups" } }],
        },
      }),
      manifest("data_source", "erp", { connector: "postgres" }),
      script("writer", "writer", { tables: ["tasks"] }),
      script("as-person", "asPerson", { tables: ["tasks"] }),
      script("attacher", "attacher", { tables: ["tasks"] }),
      script("as-group", "asGroup", { tables: ["notes"] }),
      script("undeclared", "undeclared"),
      script("erp-sync", "erpSync", { sources: ["erp"] }),
      script("filer", "filer", { tables: ["tasks"] }),
      script("swapper", "swapper", { tables: ["tasks"] }),
      script("sink", "sink"),
      script("looper", "looper", { tables: ["tasks"] }),
      script("counter", "counter", { tables: ["tasks"] }),
      ...extra,
    ],
    code,
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
async function deploy(content: Bundle) {
  const uploaded = await alice.post(`${ws()}/bundles`, content);
  if (uploaded.status >= 300) return uploaded;
  return alice.post(`${ws()}/deployments`, { bundleId: uploaded.body.id });
}
async function ran(scriptPath: string, input: object = {}): Promise<Any> {
  const started = await alice.post(`${ws()}/runs`, { script: scriptPath, input });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  for (let i = 0; i < 200; i++) {
    const current = (await alice.get(`${ws()}/runs/${started.body.id}`)).body;
    if (current.status !== "queued" && current.status !== "running") return current;
    await sleep(100);
  }
  throw new Error("the run did not finish");
}

beforeAll(async () => {
  t = await startTestApp({ tablesInOwnDatabase: OWN_DATABASE });
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const seed = async (slug: string, email: string) => {
    const id = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
    const grant = await t.admin.post(`/tenants/${id}/access-grants`, {
      reason: "Setup",
      roleId: roles.tenant_admin,
    });
    const member = await t.admin.post(`/tenants/${id}/members`, {
      email,
      name: email,
      password: PASSWORD,
    });
    await t.admin.post(`/tenants/${id}/bindings`, {
      principalType: "member",
      principalId: member.body.id,
      roleId: roles.tenant_admin,
    });
    await t.admin.delete(`/tenants/${id}/access-grants/${grant.body.id}`);
    return { id, memberId: member.body.id as string, client: await t.signIn(email, PASSWORD) };
  };
  const acme = await seed("acme", "alice@acme.example");
  tenant = acme.id;
  alice = acme.client;
  aliceId = acme.memberId;
  other = (await seed("globex", "gina@globex.example")).client;
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main-dev",
      name: "Dev",
      type: "dev",
      // Its triggers are exercised here: a dev workspace would otherwise start them paused.
      triggersPaused: false,
    })
  ).body.id;
  const rowsOnly = (
    await alice.post(`/tenants/${tenant}/roles`, {
      name: "rows_only",
      permissions: ["data:read", "data:write", "file:read"],
    })
  ).body.id;
  const member = await alice.post(`/tenants/${tenant}/members`, {
    email: "bob@acme.example",
    name: "Bob",
    password: PASSWORD,
  });
  await alice.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: rowsOnly,
  });
  bob = { id: member.body.id, client: await t.signIn("bob@acme.example", PASSWORD) };

  // A database that is not the platform's: the client's own.
  externalDb = await createTestDatabase();
  external = new Database({ connectionString: externalDb.connectionString });
  const there = external.router.platform();
  await sql`create table customers (id serial primary key, name text not null, vip boolean not null default false, balance numeric, tags text[], joined date)`.execute(
    there,
  );
  await sql`insert into customers (name, vip, balance, joined) values ('Ada', true, 100.50, '2026-01-02'), ('Grace', false, 0, null), ('Linus', true, 7, null)`.execute(
    there,
  );
  await sql`create table log (message text, at timestamptz default now())`.execute(there);
  const parsed = new URL(externalDb.connectionString);
  sourceConfig = {
    host: parsed.hostname,
    port: Number(parsed.port),
    database: parsed.pathname.slice(1),
    user: decodeURIComponent(parsed.username),
  };
  sourcePassword = decodeURIComponent(parsed.password);

  const credential = await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "data" });
  workerToken = credential.body.token;
  worker = new Worker({ url, token: workerToken, claimWaitSeconds: 1 });
  working = worker.run();
}, 60_000);

afterAll(async () => {
  worker?.stop();
  await working;
  await t.stop();
  await external.close();
  await externalDb.drop();
});

describe("an external Postgres database as a data source", () => {
  test("a dev workspace takes a bundle that uses a source not bound yet, and says so", async () => {
    const deployed = await deploy(bundle());
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect(deployed.body.summary.warnings).toEqual([
      {
        path: "/sources/erp",
        message: 'the data source "erp" is not set up in this workspace',
        notSetUp: true,
      },
    ]);
  });

  test("binding it, with the password kept out of every answer", async () => {
    expect(
      (await alice.put(`${ws()}/data-source-bindings/erp`, { config: { host: "x" } })).status,
    ).toBe(400);
    expect(
      (await bob.client.put(`${ws()}/data-source-bindings/erp`, { config: sourceConfig })).status,
    ).toBe(403);
    expect(
      (
        await alice.put(`${ws()}/data-source-bindings/erp`, {
          config: sourceConfig,
          password: sourcePassword,
        })
      ).status,
    ).toBe(204);
    const listed = (await alice.get(`${ws()}/data-source-bindings`)).body.items;
    expect(listed).toEqual([
      expect.objectContaining({ path: "erp", bound: true, hasPassword: true, defined: true }),
    ]);
    // The local test password is an ordinary word that also appears in the user name, so look for the field, not the word.
    expect(JSON.stringify(listed)).not.toMatch(/"password"|"credential"/);
    const stored = await t.db
      .selectFrom("data_source_binding")
      .select("credential")
      .executeTakeFirstOrThrow();
    expect(stored.credential?.includes(Buffer.from(sourcePassword))).toBe(false);
    const audit = (await alice.get(`/tenants/${tenant}/audit?action=data_source.bound`)).body;
    expect(JSON.stringify(audit)).not.toMatch(/"password"|"credential"/);
    const deployed = await deploy(bundle());
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  });

  test("its tables are listed with what the platform can do with each", async () => {
    const tables = (await alice.get(`${ws()}/data-source-tables/erp`)).body.items;
    expect(tables.map((table: Any) => [table.name, table.key])).toEqual([
      ["customers", "id"],
      ["log", null],
    ]);
    const columns = Object.fromEntries(
      tables[0].columns.map((c: Any) => [c.name, [c.type, c.writable]]),
    );
    expect(columns).toEqual({
      id: ["integer", true],
      name: ["text", true],
      vip: ["boolean", true],
      balance: ["number", true],
      // An array is kept as json, as an extract keeps it (decision 0018 §6): read, not written.
      tags: ["json", false],
      joined: ["date", true],
    });
  });

  test("its columns are typed by the one type map, and a time without a zone is read as UTC (#520)", async () => {
    const there = external.router.platform();
    await sql`create type mood as enum ('calm', 'busy')`.execute(there);
    await sql`create domain positive as int4 check (value > 0)`.execute(there);
    await sql`create table typed (id int primary key, seen timestamp, state mood, tries positive, tags text[], span interval, raw bytea, price money)`.execute(
      there,
    );
    await sql`insert into typed values (1, '2019-03-01 10:45:00', 'calm', 3, array['a', 'b'], '1 day', '\\x00', 12.5)`.execute(
      there,
    );
    try {
      const tables = (await alice.get(`${ws()}/data-source-tables/erp`)).body.items;
      const typed = tables.find((table: Any) => table.name === "typed");
      expect(
        Object.fromEntries(typed.columns.map((c: Any) => [c.name, [c.type, c.writable]])),
      ).toEqual({
        id: ["integer", true],
        seen: ["timestamp", true],
        state: ["text", true],
        tries: ["integer", true],
        tags: ["json", false],
        span: ["text", false],
        raw: ["bytea", false],
        price: ["number", false],
      });
      const row = (await alice.get(`${ws()}/source-row/typed/1/erp`)).body;
      // The source's 10:45 is 10:45 UTC, whatever zone the control plane runs in: the rule an
      // extract follows, so the source's pages and its extracts show the same moment.
      expect(row).toMatchObject({
        seen: "2019-03-01T10:45:00.000Z",
        state: "calm",
        tries: 3,
        tags: ["a", "b"],
        span: "1 day",
        price: 12.5,
      });
      // Written as it is read: a moment in UTC is kept as its UTC wall time.
      expect(
        (
          await alice.patch(`${ws()}/source-row/typed/1/erp`, {
            seen: "2019-03-02T08:00:00.000Z",
            state: "busy",
          })
        ).body,
      ).toMatchObject({ seen: "2019-03-02T08:00:00.000Z", state: "busy" });
      const kept = await sql<{ seen: string }>`select seen::text as seen from typed`.execute(there);
      expect(kept.rows[0]?.seen).toBe("2019-03-02 08:00:00");
    } finally {
      await sql`drop table typed`.execute(there);
      await sql`drop type mood`.execute(there);
      await sql`drop domain positive`.execute(there);
    }
  });

  test("an extract's table is read by the worker at deploy, and its derived table typed by the one map (#520)", async () => {
    const there = external.router.platform();
    await sql`create table visit (visit_no int primary key, seen_at timestamp, fee_amt numeric(10,2), photo bytea, updated_at timestamptz not null default now())`.execute(
      there,
    );
    try {
      const extract = (more: object = {}) =>
        manifest("model", "old/visits", {
          extract: { source: "erp", table: "visit", rename: { updated_at: "changed_at" }, ...more },
          writeMode: "merge",
          mergeKey: ["visit_no"],
        });
      const deployed = await deploy(bundle([extract()]));
      expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
      // A worker read the table for the deploy, and what it read is kept for the next one.
      const kept = await t.db
        .selectFrom("data_source_description")
        .select(["source", "table_name", "description", "task_id"])
        .where("workspace_id", "=", dev)
        .execute();
      expect(kept).toEqual([
        expect.objectContaining({
          source: "erp",
          table_name: "visit",
          task_id: expect.any(String),
        }),
      ]);
      const table = await t.tables
        .selectFrom("data_table")
        .select(["id", "built_by"])
        .where("workspace_id", "=", dev)
        .where("name", "=", "old/visits")
        .where("status", "=", "active")
        .executeTakeFirstOrThrow();
      expect(table.built_by).toBe("old/visits");
      const columns = await t.tables
        .selectFrom("data_column")
        .select(["name", "type"])
        .where("table_id", "=", table.id)
        .orderBy(sql`coalesce(position, 0)`)
        .orderBy("created_at")
        .execute();
      expect(columns.map((one) => [one.name, one.type])).toEqual([
        ["visit_no", "integer"],
        ["seen_at", "timestamp"],
        ["fee_amt", "number"],
        ["changed_at", "timestamp"],
      ]);
      // The editor's check says the same, from what the worker read.
      // (The route is `checkWorkspaceModel`; a POST here would be a write the guards below count.)
      const checked = await checkWorkspaceModel(t.db, dev, {
        path: "old/visits",
        body: extract().body as ModelBody,
      });
      expect(checked.problems).toEqual([]);
      expect(checked.extract?.describedAt).toEqual(expect.any(String));
      expect(checked.extract?.lines).toEqual([
        "`seen_at` is a time without a time zone: it is read as UTC. Name its zone under `extract.zones` if it is another.",
        "`fee_amt` is numeric, kept as a number: about 15 significant digits are kept.",
        "`photo` is bytea, which a table's column cannot hold: it is left out.",
      ]);
      // A deploy's review says how the source's types are kept.
      const store = async (content: Bundle) =>
        (await alice.post(`${ws()}/bundles`, content)).body.id as string;
      const reviewOf = async (content: Bundle) =>
        (
          (await alice.get(`${ws()}/deployment-preview?bundleId=${await store(content)}`)).body
            .summary.models as Any[]
        ).find((one) => one.path === "old/visits");
      const narrower = bundle([extract({ columns: ["visit_no", "seen_at", "updated_at"] })]);
      expect((await reviewOf(narrower)).table).toContain(
        "`seen_at` is a time without a time zone: it is read as UTC. Name its zone under `extract.zones` if it is another.",
      );
      // With no worker to answer, the deploy keeps what was last read, and the review says so.
      worker.stop();
      await working;
      describeWait.ms = 300;
      try {
        const columns = bundle([extract({ columns: ["visit_no", "fee_amt", "updated_at"] })]);
        const said = await reviewOf(columns);
        expect(said.notes).toEqual([
          expect.stringMatching(
            /^Columns as last read from erp on .*; no worker answered to read them again\.$/,
          ),
        ]);
        expect((await deploy(columns)).status).toBe(201);
      } finally {
        describeWait.ms = DESCRIBE_WAIT_MS;
        worker = new Worker({ url, token: workerToken, claimWaitSeconds: 1 });
        working = worker.run();
      }
      // A table the source does not have is refused at deploy, as the worker read it.
      const missing = await deploy(bundle([extract({ table: "visits" })]));
      expect(missing.status).toBe(400);
      expect(JSON.stringify(missing.body)).toContain(
        'There is no table \\"visits\\" in the data source \\"erp\\"',
      );
      // An extract cannot run when its inputs change: a data source never says they did.
      const triggered = await deploy(
        bundle([{ ...extract(), body: { ...extract().body, triggers: [{ type: "inputs" }] } }]),
      );
      expect(triggered.status).toBe(400);
    } finally {
      await deploy(bundle());
      await sql`drop table visit`.execute(there);
    }
  });

  /** Asks for the whole schema to be read, and waits for its parts as the editor does (#607). */
  const readWhole = async () => {
    const asked = await alice.post(`${ws()}/data-source-reads/erp`);
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    for (let i = 0; i < 600; i++) {
      const read = (await alice.get(`${ws()}/data-source-reads/erp`)).body;
      if (read.reading === null || read.reading.status === "failed") return read;
      await sleep(100);
    }
    throw new Error("the read did not end");
  };

  test("the extract editor reads a source's tables, and a few rows of one, through a worker (#527)", async () => {
    const there = external.router.platform();
    await sql`create table visit (visit_no int primary key, seen_at timestamp, fee_amt numeric(10,2), photo bytea)`.execute(
      there,
    );
    await sql`insert into visit values (1, '2026-03-05 08:30:00.5', 8412.50, null)`.execute(there);
    // What the deploys above read (and the table they named that was not there) is left behind.
    await t.db.deleteFrom("data_source_description").where("workspace_id", "=", dev).execute();
    const ended = async (taskId: string) => {
      for (let i = 0; i < 200; i++) {
        const task = (await alice.get(`${ws()}/tasks/${taskId}`)).body;
        if (task.status === "succeeded" || task.status === "failed") return task;
        await sleep(100);
      }
      throw new Error("the task did not end");
    };
    const previewed = async (body: object) => {
      const asked = await alice.post(`${ws()}/extract-previews`, body);
      expect(asked.status, JSON.stringify(asked.body)).toBe(202);
      await ended(asked.body.taskId);
      return {
        task: (await alice.get(`${ws()}/tasks/${asked.body.taskId}`)).body,
        preview: (await alice.get(`${ws()}/extract-previews/${asked.body.taskId}`)).body,
      };
    };
    try {
      // The whole schema is read by a worker, and listed with what each column becomes.
      const read = await readWhole();
      expect(read).toMatchObject({
        bound: true,
        pool: null,
        // Its worker reads Postgres: nothing is said of a database no worker reads.
        noReader: null,
        schema: "public",
        reading: null,
        gone: [],
        describedAt: expect.any(String),
      });
      const visit = read.items.find((one: Any) => one.name === "visit");
      expect(visit.key).toBe("visit_no");
      expect(visit.columns.map((one: Any) => [one.name, one.sourceType, one.type])).toEqual([
        ["visit_no", "int4", "integer"],
        ["seen_at", "timestamp", "timestamp"],
        ["fee_amt", "numeric", "number"],
        ["photo", "bytea", null],
      ]);
      expect(read.items.map((one: Any) => one.name)).toEqual(
        expect.arrayContaining(["customers", "log", "visit"]),
      );

      // A few rows, with the extract's names and conversions, as the source's own text.
      const { task, preview } = await previewed({
        extract: { source: "erp", table: "visit", rename: { fee_amt: "fee" } },
        rows: 5,
      });
      expect(preview).toMatchObject({ status: "succeeded", error: null, noWorker: false });
      expect(preview.columns).toEqual([
        { name: "visit_no", source: "visit_no", type: "integer" },
        { name: "seen_at", source: "seen_at", type: "timestamp" },
        { name: "fee", source: "fee_amt", type: "number" },
      ]);
      expect(preview.rows).toEqual([["1", "2026-03-05 08:30:00.5+00", "8412.50"]]);
      // The task's own route, read with `run:read`, does not carry the source's rows.
      // The amount is longer than the seconds of a time, which the task has too.
      expect(JSON.stringify(task.result)).not.toContain("8412.50");
      const audit = (await alice.get(`/tenants/${tenant}/audit?action=data_source.sampled`)).body;
      expect(JSON.stringify(audit)).toContain("visit");

      // A source not set up here has nothing to read.
      expect((await alice.post(`${ws()}/data-source-reads/elsewhere`)).status).toBe(409);
      // Someone who may not read the workspace's sources is not given its rows.
      expect((await bob.client.post(`${ws()}/data-source-reads/erp`)).status).toBe(403);

      // A table gone since: the preview says so, and the table is listed as gone.
      await sql`drop table visit`.execute(there);
      const gone = await previewed({ extract: { source: "erp", table: "visit" } });
      expect(gone.preview.status).toBe("failed");
      expect(gone.preview.error).toMatch(/visit/);
      expect((await alice.get(`${ws()}/data-source-reads/erp`)).body.gone).toEqual(["visit"]);
      expect(
        (
          await alice.post(`${ws()}/extract-previews`, {
            extract: { source: "erp", table: "visit" },
          })
        ).status,
      ).toBe(409);

      // With no worker to take it, the read is given up after the editor's wait, saying so.
      worker.stop();
      await working;
      try {
        const waiting = await alice.post(`${ws()}/data-source-reads/erp`);
        editorReadWait.ms = 0;
        const said = (await alice.get(`${ws()}/data-source-reads/erp`)).body.reading;
        expect(said).toMatchObject({
          taskId: waiting.body.taskId,
          status: "failed",
          noWorker: true,
        });
        expect(said.error).toBe(
          'No worker of the default pool answered in 30 seconds to read the data source "erp". Start a worker for it, then try again.',
        );
      } finally {
        editorReadWait.ms = EDITOR_READ_WAIT_MS;
        worker = new Worker({ url, token: workerToken, claimWaitSeconds: 1 });
        working = worker.run();
      }
    } finally {
      await sql`drop table if exists visit`.execute(there);
      await t.db.deleteFrom("data_source_description").where("workspace_id", "=", dev).execute();
    }
  });

  test("a schema of 1,000 tables is read in parts, each a task's result can hold (#607)", async () => {
    const there = external.router.platform();
    const columns = Array.from({ length: 12 }, (_, at) => `, c${at} text`).join("");
    const names = Array.from({ length: 1000 }, (_, at) => `wide_${String(at).padStart(4, "0")}`);
    for (let at = 0; at < names.length; at += 100) {
      await sql
        .raw(
          names
            .slice(at, at + 100)
            .map((name) => `create table ${name} (id int primary key${columns});`)
            .join("\n"),
        )
        .execute(there);
    }
    await t.db.deleteFrom("data_source_description").where("workspace_id", "=", dev).execute();
    try {
      const read = await readWhole();
      expect(read.reading).toBeNull();
      const wide = read.items.filter((one: Any) => one.name.startsWith("wide_"));
      expect(wide.map((one: Any) => one.name)).toEqual(names);
      expect(wide.every((one: Any) => one.columns.length === 13 && one.key === "id")).toBe(true);
      // One list of names, then parts of at most 200 tables, every one under a result's limit.
      const asked = await t.db
        .selectFrom("task")
        .select(["request", "result"])
        .where("workspace_id", "=", dev)
        .where("kind", "=", "describe-source")
        .orderBy("created_at", "desc")
        .limit(6)
        .execute();
      const parts = asked.filter((one) => Array.isArray((one.request as Any).tables));
      expect(parts.length).toBeGreaterThanOrEqual(5);
      for (const part of parts) {
        expect((part.request as Any).tables.length).toBeLessThanOrEqual(200);
        expect(Buffer.byteLength(JSON.stringify(part.result))).toBeLessThan(256 * 1024);
      }
      // Tables gone are said from the full list of names, at any size.
      await sql
        .raw(
          names
            .slice(0, 3)
            .map((name) => `drop table ${name};`)
            .join("\n"),
        )
        .execute(there);
      expect((await readWhole()).gone).toEqual(names.slice(0, 3));
    } finally {
      for (let at = 0; at < names.length; at += 100) {
        await sql
          .raw(`drop table if exists ${names.slice(at, at + 100).join(", ")}`)
          .execute(there);
      }
      await t.db.deleteFrom("data_source_description").where("workspace_id", "=", dev).execute();
    }
  }, 120_000);

  test("a whole schema's list goes on in parts, and a part not taken fails the read (#607)", async () => {
    worker.stop();
    await working;
    await t.db.deleteFrom("data_source_description").where("workspace_id", "=", dev).execute();
    try {
      await t.db
        .insertInto("data_source_description")
        .values({
          tenant_id: tenant,
          workspace_id: dev,
          source: "erp",
          table_name: "was_there",
          description: JSON.stringify({ name: "was_there", columns: [], key: null }),
          described_at: new Date(),
          task_id: null,
        })
        .execute();
      const head = (await alice.post(`${ws()}/data-source-reads/erp`)).body.taskId as string;
      // The first part of the list says there are more: its tables are asked for, and the rest.
      await endTask(t.kernel, undefined, head, {
        result: { names: ["a", "b"], sizes: [150_000, 100_000], more: true, at: "" },
      });
      const after = async () =>
        (await t.db
          .selectFrom("task")
          .selectAll()
          .where("workspace_id", "=", dev)
          .where(sql<string>`request->>'part'`, "=", head)
          .orderBy("created_at")
          .orderBy("id")
          .execute()) as Any[];
      let parts = await after();
      expect(parts.map((one) => one.request.tables ?? one.request.list)).toEqual(
        expect.arrayContaining([["a"], ["b"], { after: "b" }]),
      );
      const reading = (await alice.get(`${ws()}/data-source-reads/erp`)).body.reading;
      expect(reading.status).toBe("queued");
      expect(parts.map((one) => one.id)).toContain(reading.taskId);
      // The last part of the list: a table read before and in no part of it is gone.
      const next = parts.find((one) => one.request.list) as Any;
      await endTask(t.kernel, undefined, next.id, {
        result: { names: ["c"], sizes: [300], more: false, at: "" },
      });
      parts = await after();
      expect(parts).toHaveLength(4);
      expect((await alice.get(`${ws()}/data-source-reads/erp`)).body.gone).toEqual(["was_there"]);
      // A part no worker took in the editor's wait fails the read, saying so.
      editorReadWait.ms = 0;
      const said = (await alice.get(`${ws()}/data-source-reads/erp`)).body.reading;
      expect(said).toMatchObject({ status: "failed", noWorker: true });
      expect(parts.map((one) => one.id)).toContain(said.taskId);
    } finally {
      editorReadWait.ms = EDITOR_READ_WAIT_MS;
      await t.db.deleteFrom("data_source_description").where("workspace_id", "=", dev).execute();
      worker = new Worker({ url, token: workerToken, claimWaitSeconds: 1 });
      working = worker.run();
    }
  });

  test("its rows are read and written through the same calls as a workspace table", async () => {
    const rows = `${ws()}/source-rows/customers/erp`;
    const vip = encodeURIComponent(JSON.stringify({ column: "vip", op: "eq", value: true }));
    expect((await alice.get(`${rows}?filter=${vip}&sort=-balance`)).body.items).toEqual([
      { id: 1, name: "Ada", vip: true, balance: 100.5, tags: null, joined: "2026-01-02" },
      { id: 3, name: "Linus", vip: true, balance: 7, tags: null, joined: null },
    ]);
    const added = await alice.post(rows, { name: "Margaret", balance: 3 });
    expect(added.status).toBe(201);
    expect(added.body.items[0]).toMatchObject({ id: 4, name: "Margaret", vip: false });
    const row = `${ws()}/source-row/customers/4/erp`;
    expect((await alice.patch(row, { vip: true })).body.vip).toBe(true);
    expect((await alice.get(row)).body.name).toBe("Margaret");
    // A change that says what it was made from is refused when the source holds another value.
    const change = (values: object, from: object) =>
      alice.post(`${ws()}/source-row-changes/customers/4/erp`, { values, from });
    expect((await change({ name: "Maggie" }, { name: "Margaret" })).body.name).toBe("Maggie");
    const late = await change({ name: "Meg" }, { name: "Margaret" });
    expect([late.status, late.body.code]).toEqual([409, "row_changed"]);
    expect((await alice.get(row)).body.name).toBe("Maggie");
    // A long text, with its old value beside it.
    const long = "a".repeat(900 * 1024);
    expect((await change({ name: long }, { name: "Maggie" })).status).toBe(200);
    expect((await change({ name: "Maggie" }, { name: long })).status).toBe(200);
    // Numbers that JSON cannot carry are compared as the API gives them, not refused each time.
    const database = external.router.platform();
    await sql`create table odd_numbers (id int primary key, held json)`.execute(database);
    await sql`insert into odd_numbers values (1, '{"z":-0,"a":1e400,"k":1}')`.execute(database);
    const held = (await alice.get(`${ws()}/source-row/odd_numbers/1/erp`)).body.held;
    const odd = (from: unknown) =>
      alice.post(`${ws()}/source-row-changes/odd_numbers/1/erp`, {
        values: { held: { k: 2 } },
        from: { held: from },
      });
    expect((await odd({ ...held, k: 5 })).status).toBe(409);
    expect((await odd(held)).status).toBe(200);
    await sql`drop table odd_numbers`.execute(database);
    const both = await Promise.all(
      ["Peg", "Greta"].map((name) => change({ name }, { name: "Maggie" })),
    );
    expect(both.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(
      (
        await bob.client.post(`${ws()}/source-row-changes/customers/4/erp`, {
          values: { name: "x" },
          from: { name: "y" },
        })
      ).status,
    ).toBe(403);
    expect((await alice.delete(row)).status).toBe(204);
    expect((await alice.get(row)).status).toBe(404);
    // What was written is really in the client's database.
    const there = await sql<{ n: string }>`select count(*) as n from customers`.execute(
      external.router.platform(),
    );
    expect(there.rows[0]?.n).toBe("3");

    expect((await alice.post(rows, { name: 5 })).body.errors).toEqual([
      { path: "/name", message: "must be text" },
    ]);
    expect((await alice.post(rows, { name: "x", tags: ["a"] })).body.errors).toEqual([
      { path: "/tags", message: '"tags" has a type Volvel only reads' },
    ]);
    expect((await alice.get(`${ws()}/source-rows/nope/erp`)).status).toBe(404);
    // A table with no key can be read and added to, not changed.
    expect((await alice.post(`${ws()}/source-rows/log/erp`, { message: "hello" })).status).toBe(
      201,
    );
    expect((await alice.get(`${ws()}/source-rows/log/erp`)).body.items[0].message).toBe("hello");
    expect((await alice.patch(`${ws()}/source-row/log/1/erp`, { message: "x" })).status).toBe(400);
    expect((await bob.client.get(rows)).status).toBe(403);
  });

  test("pages of a table with no key are in a fixed order, so none repeats or is skipped (DAT-29)", async () => {
    const there = external.router.platform();
    await sql`create table plain_log (message text, n integer, extra jsonb)`.execute(there);
    await sql`insert into plain_log values ('c', 1, '{}'), ('a', 2, '{}'), ('b', 1, '{}'), ('a', 1, '[]'), ('c', 0, null)`.execute(
      there,
    );
    const rows = `${ws()}/source-rows/plain_log/erp`;
    const read = async (query: string) => (await alice.get(`${rows}?${query}`)).body;
    const first = await read("limit=2");
    const second = await read(`limit=2&cursor=${first.nextCursor}`);
    const third = await read(`limit=2&cursor=${second.nextCursor}`);
    const seen = [...first.items, ...second.items, ...third.items].map(
      (row: Any) => `${row.message}${row.n}`,
    );
    // By every column in turn: the same rows in the same order, whatever order the database holds them.
    expect(seen).toEqual(["a1", "a2", "b1", "c0", "c1"]);
  });

  test("TAB-32 and TAB-16: whole numbers past 2^53 are not rounded, and `infinity` is shown as what it is", async () => {
    const there = external.router.platform();
    await sql`create table big (id bigint primary key, note text, seen timestamptz, price numeric)`.execute(
      there,
    );
    await sql`insert into big values (9007199254740993, 'odd', 'infinity', 12345678901234567890.123456), (9007199254740992, 'even', '-infinity', 1.5), (5, 'small', now(), 2)`.execute(
      there,
    );
    try {
      const rows = `${ws()}/source-rows/big/erp`;
      const listed = (await alice.get(`${rows}?limit=2`)).body;
      // Paged by key and sorted by it: both keys are read and none is rounded into the other.
      const all = [
        ...listed.items,
        ...(listed.nextCursor
          ? (await alice.get(`${rows}?limit=2&cursor=${listed.nextCursor}`)).body.items
          : []),
      ];
      expect(all.map((row: Any) => String(row.id)).sort()).toEqual([
        "5",
        "9007199254740992",
        "9007199254740993",
      ]);
      const odd = all.find((row: Any) => row.note === "odd");
      expect(odd.id).toBe("9007199254740993");
      expect(odd.seen).toBe("Infinity");
      expect(odd.price).toBe("12345678901234567890.123456");
      const small = all.find((row: Any) => row.note === "small");
      expect(small.id).toBe(5);
      // Each key opens its own row, and changing one leaves the other alone.
      const one = `${ws()}/source-row/big/9007199254740993/erp`;
      expect((await alice.get(one)).body.note).toBe("odd");
      expect((await alice.patch(one, { note: "changed" })).body.note).toBe("changed");
      expect((await alice.get(`${ws()}/source-row/big/9007199254740992/erp`)).body.note).toBe(
        "even",
      );
    } finally {
      await sql`drop table big`.execute(there);
    }
  });

  test("a source that cannot be reached, or refuses the password, says so", async () => {
    await alice.put(`${ws()}/data-source-bindings/wrong-password`, {
      config: sourceConfig,
      password: "not-the-password",
    });
    const refused = await alice.get(`${ws()}/data-source-tables/wrong-password`);
    // A local test server may trust every connection, in which case the password is not checked at all.
    if (refused.status !== 200) {
      expect(refused.status).toBe(502);
      expect(refused.body.detail).toBe(
        'The data source "wrong-password" refused the user name or password.',
      );
    }
    await alice.put(`${ws()}/data-source-bindings/nowhere`, {
      config: { ...sourceConfig, host: "127.0.0.1", port: 1 },
    });
    const unreachable = await alice.get(`${ws()}/data-source-tables/nowhere`);
    expect(unreachable.status).toBe(502);
    expect(unreachable.body).toMatchObject({
      code: "source_unreachable",
      detail: 'The data source "nowhere" could not be reached. Check its address.',
    });
    expect((await alice.delete(`${ws()}/data-source-bindings/nowhere`)).status).toBe(204);
    expect((await alice.delete(`${ws()}/data-source-bindings/nowhere`)).status).toBe(404);
    expect((await alice.get(`${ws()}/data-source-tables/nowhere`)).status).toBe(404);

    // An internal address the operator did not allow is never connected to.
    await alice.put(`${ws()}/data-source-bindings/metadata`, {
      config: { ...sourceConfig, host: "169.254.169.254", port: 5432 },
    });
    const guarded = await alice.get(`${ws()}/data-source-tables/metadata`);
    expect(guarded.status).toBe(400);
    expect(guarded.body).toMatchObject({ code: "egress_refused" });
    expect(guarded.body.detail).toMatch(/169\.254\.169\.254 is a private or internal address/);
  });
});

describe("scripts and data", () => {
  test("a script reads and writes the tables it declared", async () => {
    const done = await ran("writer", { title: "Call the client", owner: bob.id });
    expect(done.status, JSON.stringify(done.error)).toBe("succeeded");
    expect(done.output).toMatchObject({
      titles: ["Call the client", "Call the client (2)"],
      done: true,
      gone: null,
    });
    // A script counts and sums through the same call an app does.
    expect(done.output.totals).toHaveLength(2);
    expect(done.output.totals.map((item: Any) => item.values.count)).toEqual([1, 1]);
    // The rows are there for the API too.
    expect(
      (await alice.get(`${ws()}/rows/tasks?sort=title`)).body.items.map((row: Any) => [
        row.title,
        row.owner_id,
      ]),
    ).toEqual([
      ["Call the client", bob.id],
      ["Call the client (2)", null],
    ]);
  });

  test("a table the script did not declare is refused", async () => {
    const done = await ran("undeclared");
    expect(done.status).toBe("failed");
    expect(done.error.message).toContain('a declared use of the table "tasks"');
  });

  test("acting for a person, a script is held to what that person may see and write", async () => {
    await alice.post(`${ws()}/rows/tasks`, { title: "Alice's own", owner_id: aliceId });
    const done = await ran("as-person", { person: bob.id, someoneElse: aliceId });
    expect(done.status, JSON.stringify(done.error)).toBe("succeeded");
    expect(done.output.titles).toEqual(["Call the client"]);
    expect(done.output.forged).toContain("only lets you write rows you own");
    expect(done.output.ownOwner).toBe(bob.id);
    // As the workspace, the same script sees every row.
    expect(done.output.all).toBe(4);
    // And Bob sees through the API exactly what the script saw for him, plus the row written for him.
    expect(
      (await bob.client.get(`${ws()}/rows/tasks?sort=title`)).body.items.map(
        (row: Any) => row.title,
      ),
    ).toEqual(["Call the client", "written for them"]);
  });

  test("acting for a person, a script is held to a table's rules through that person's groups", async () => {
    await alice.post(`${ws()}/rows/notes`, {
      rows: [
        { title: "For ops", team: "ops" },
        { title: "For sales", team: "sales" },
      ],
    });
    const group = await alice.post(`/tenants/${tenant}/groups`, { name: "ops" });
    const asBob = () => ran("as-group", { person: bob.id });
    // Before he is in the group, the rules give him nothing.
    expect((await asBob()).output.theirs).toEqual([]);
    await alice.put(`/tenants/${tenant}/groups/${group.body.id}/members/${bob.id}`);
    const done = await asBob();
    expect(done.status, JSON.stringify(done.error)).toBe("succeeded");
    expect(done.output.theirs).toEqual(["For ops"]);
    // The rule lets his group read. Nothing lets it write.
    expect(done.output.wrote).toContain(
      "only lets you write rows you own, or rows its rules give you",
    );
    expect(done.output.all).toBe(2);

    // The group is renamed. A row holds its key, which did not change, so it is still its row.
    expect(group.body.key).toBe("ops");
    const renamed = await alice.patch(`/tenants/${tenant}/groups/${group.body.id}`, {
      name: "Operations",
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect((await asBob()).output.theirs).toEqual(["For ops"]);
    // A row that holds what the group is called now matches too, as rows written by name do.
    await alice.post(`${ws()}/rows/notes`, { title: "By its name", team: "Operations" });
    expect((await asBob()).output.theirs.sort()).toEqual(["By its name", "For ops"]);
  });

  test("a script reads and writes an external source it declared", async () => {
    const done = await ran("erp-sync", { name: "Hedy" });
    expect(done.status, JSON.stringify(done.error)).toBe("succeeded");
    expect(done.output).toEqual({ vip: ["Ada", "Linus"], added: "Hedy", nowVip: true });
  });

  test("a row changing is an event that scripts can listen for", async () => {
    const listening = bundle([
      manifest("trigger", "on-row", {
        type: "event",
        script: "sink",
        event: "platform/row-changed",
        filter: "event.payload.table == 'tasks' && event.payload.change == 'inserted'",
      }),
    ]);
    expect((await deploy(listening)).status).toBe(201);
    const inserted = (await alice.post(`${ws()}/rows/tasks`, { title: "Announce me" })).body
      .items[0];
    await alice.patch(`${ws()}/row/${inserted.id}/tasks`, { done: true });
    let heard: Any[] = [];
    for (let i = 0; i < 100 && heard.length === 0; i++) {
      await sleep(100);
      heard = (await alice.get(`${ws()}/runs?script=sink`)).body.items.filter(
        (run: Any) => run.status === "succeeded",
      );
    }
    expect(heard).toHaveLength(1);
    expect((await alice.get(`${ws()}/runs/${heard[0].id}`)).body.input).toEqual({
      table: "tasks",
      change: "inserted",
      id: inserted.id,
    });
    // Both changes were stored as events, because something listens. Only the insert passed the filter.
    const events = (await alice.get(`${ws()}/events?name=platform/row-changed`)).body.items;
    expect(events.map((event: Any) => event.payload.change).sort()).toEqual([
      "inserted",
      "updated",
    ]);
  });
});

describe("a script that writes the table it listens to", () => {
  test("a chain of its own changes stops, as a chain of events does", async () => {
    const listening = bundle([
      manifest("trigger", "on-any-task", {
        type: "event",
        script: "looper",
        event: "platform/row-changed",
        filter: "event.payload.table == 'tasks' && event.payload.change == 'inserted'",
      }),
    ]);
    expect((await deploy(listening)).status).toBe(201);
    await alice.post(`${ws()}/rows/tasks`, { title: "Start the chain" });
    let count = 0;
    for (let i = 0; i < 60; i++) {
      await sleep(100);
      const runs = (await alice.get(`${ws()}/runs?script=looper&limit=100`)).body.items as Any[];
      count = runs.length;
      if (
        runs.length > 0 &&
        runs.every((run) => run.status !== "queued" && run.status !== "running")
      ) {
        await sleep(300);
        count = ((await alice.get(`${ws()}/runs?script=looper&limit=100`)).body.items as Any[])
          .length;
        break;
      }
    }
    // The first change is by a person, at depth 0; each run it causes writes one more, a step deeper.
    expect(count).toBe(10);
  });

  test("an aggregate is no change, so it announces nothing and logs no error", async () => {
    const before = (await alice.get(`${ws()}/events?name=platform/row-changed&limit=200`)).body
      .items.length;
    const errors: unknown[][] = [];
    const log = t.kernel.log.error.bind(t.kernel.log);
    t.kernel.log.error = ((...given: unknown[]) => {
      errors.push(given);
      return log(...(given as [object, string]));
    }) as typeof t.kernel.log.error;
    try {
      const done = await ran("counter");
      expect(done.status, JSON.stringify(done.error)).toBe("succeeded");
      await sleep(300);
    } finally {
      t.kernel.log.error = log;
    }
    expect(JSON.stringify(errors)).not.toContain("platform event could not be published");
    const after = (await alice.get(`${ws()}/events?name=platform/row-changed&limit=200`)).body.items
      .length;
    expect(after).toBe(before);
  });
});

describe("files", () => {
  const csv = "name,total\nAda,100\n";
  let fileId: string;

  test("a file is uploaded, listed, attached to a row and downloaded as it was", async () => {
    const uploaded = await alice.upload(
      `${ws()}/files?name=${encodeURIComponent("orders 2026.csv")}`,
      csv,
      "text/csv",
    );
    expect(uploaded.status).toBe(201);
    expect(uploaded.body).toMatchObject({
      name: "orders 2026.csv",
      contentType: "text/csv",
      sizeBytes: csv.length,
    });
    fileId = uploaded.body.id;
    expect((await alice.get(`${ws()}/files`)).body.items[0].id).toBe(fileId);
    expect((await alice.get(`${ws()}/files/${fileId}`)).body.name).toBe("orders 2026.csv");

    const row = (await alice.post(`${ws()}/rows/tasks`, { title: "Import", attachment: fileId }))
      .body.items[0];
    expect(row.attachment).toBe(fileId);

    const download = await t.app.inject({
      url: `/api/v1${ws()}/files/${fileId}/content`,
      headers: {
        authorization: `Bearer ${(await alice.post("/api-keys", { name: "dl" })).body.token}`,
      },
    });
    expect(download.statusCode).toBe(200);
    expect(download.body).toBe(csv);
    expect(download.headers["content-type"]).toBe("text/csv");
    expect(download.headers["content-disposition"]).toBe(
      "attachment; filename*=UTF-8''orders%202026.csv",
    );
    expect(download.headers["x-content-type-options"]).toBe("nosniff");
    // Opened on its own, a file has no origin and runs nothing.
    expect(download.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
  });

  test("any kind of bytes is stored exactly, and a JSON file is not mistaken for a request", async () => {
    const bytes = Buffer.from(Array.from({ length: 5000 }, (_, n) => (n * 31) % 256));
    const binary = await alice.upload(
      `${ws()}/files?name=blob.bin`,
      bytes,
      "application/octet-stream",
    );
    const key = (
      await t.db
        .selectFrom("file")
        .select("storage_key")
        .where("id", "=", binary.body.id)
        .executeTakeFirstOrThrow()
    ).storage_key;
    const kept = await t.kernel.storage.get(key);
    expect(createHash("sha256").update(kept).digest("hex")).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    const json = await alice.upload(`${ws()}/files?name=data.json`, '{"a": 1}', "application/json");
    expect(json.body).toMatchObject({ name: "data.json", sizeBytes: 8 });
  });

  test("uploads are limited, need a name and a body, and need permission", async () => {
    expect(
      (
        await alice.upload(
          `${ws()}/files?name=big.bin`,
          Buffer.alloc(25 * 1024 * 1024 + 1),
          "application/octet-stream",
        )
      ).status,
    ).toBe(413);
    expect((await alice.upload(`${ws()}/files`, "x", "text/plain")).status).toBe(400);
    expect((await alice.upload(`${ws()}/files?name=empty.txt`, "", "text/plain")).status).toBe(400);
    // Bob may read files, not add or remove them. A file is read through a row he may read: the
    // row that names it is Alice's, so it is none of his, and is said not to exist.
    expect((await bob.client.upload(`${ws()}/files?name=x.txt`, "x", "text/plain")).status).toBe(
      403,
    );
    expect((await bob.client.get(`${ws()}/files/${fileId}`)).status).toBe(404);
    expect((await bob.client.get(`${ws()}/files`)).status).toBe(403);
    expect((await bob.client.delete(`${ws()}/files/${fileId}`)).status).toBe(403);
    expect((await other.get(`${ws()}/files/${fileId}`)).status).toBe(404);
  });

  test("a script stores a file and reads it back", async () => {
    const done = await ran("filer", { total: 42 });
    expect(done.status, JSON.stringify(done.error)).toBe("succeeded");
    expect(done.output).toMatchObject({
      name: "report.txt",
      type: "text/plain",
      text: "Total: 42",
    });
    expect(done.output.attachment).toBe(done.output.id);
    expect((await alice.get(`${ws()}/files/${done.output.id}`)).body.sizeBytes).toBe(9);
  });

  test("a replaced or removed file stays while the row's history does, and goes when that history has run out", async () => {
    const upload = async (name: string) => {
      const made = await alice.upload(`${ws()}/files?name=${name}`, name, "text/plain");
      return made.body.id as string;
    };
    const keyOf = async (id: string) =>
      (
        await t.db
          .selectFrom("file")
          .select("storage_key")
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).storage_key;
    const first = await upload("first.txt");
    const second = await upload("second.txt");
    const row = (await alice.post(`${ws()}/rows/tasks`, { title: "Kept", attachment: first })).body
      .items[0];
    const at = `${ws()}/row/${row.id}/tasks`;

    // Replaced: the row names the new file, and the old one is still there.
    expect((await alice.patch(at, { attachment: second })).body.attachment).toBe(second);
    expect((await alice.get(`${ws()}/files/${first}`)).status).toBe(200);
    await t.kernel.storage.get(await keyOf(first));
    // Removed: the row names none, and the second is kept as well.
    expect((await alice.patch(at, { attachment: null })).body.attachment).toBeNull();
    expect((await alice.get(`${ws()}/files/${second}`)).status).toBe(200);
    const notes = await t.db
      .selectFrom("row_file_history")
      .select(["file_id", "row_id", "column_name"])
      .where("file_id", "in", [first, second])
      .execute();
    expect(notes.map((note) => note.file_id).sort()).toEqual([first, second].sort());
    expect(notes[0]).toMatchObject({ row_id: row.id, column_name: "attachment" });

    // A pass finds the history still within what is kept: nothing goes.
    await pruneOnce(t.kernel);
    expect((await alice.get(`${ws()}/files/${first}`)).status).toBe(200);

    // The note of the first file runs out, and the file goes with it. The second stays.
    const firstKey = await keyOf(first);
    await t.db
      .updateTable("row_file_history")
      .set({ replaced_at: new Date(Date.now() - 500 * 86_400_000) })
      .where("file_id", "=", first)
      .execute();
    const pruned = await pruneOnce(t.kernel);
    expect(pruned !== "busy" && pruned.files).toBe(1);
    expect((await alice.get(`${ws()}/files/${first}`)).status).toBe(404);
    await expect(t.kernel.storage.get(firstKey)).rejects.toThrow();
    expect((await alice.get(`${ws()}/files/${second}`)).status).toBe(200);

    // A file named by a row again is no longer noted, so it does not go.
    expect((await alice.patch(at, { attachment: second })).body.attachment).toBe(second);
    expect(
      await t.db
        .selectFrom("row_file_history")
        .select("id")
        .where("file_id", "=", second)
        .execute(),
    ).toEqual([]);
  });

  test("a file a script's update replaces is kept and removed the same way", async () => {
    const upload = async (name: string) =>
      (await alice.upload(`${ws()}/files?name=${name}`, name, "text/plain")).body.id as string;
    const old = await upload("old.txt");
    const fresh = await upload("fresh.txt");
    const row = (await alice.post(`${ws()}/rows/tasks`, { title: "Swapped", attachment: old })).body
      .items[0];
    const done = await ran("swapper", { row: row.id, file: fresh });
    expect(done.status, JSON.stringify(done.error)).toBe("succeeded");
    expect(done.output.attachment).toBe(fresh);

    // The replaced file is noted, and a pass inside the window leaves it.
    const notes = await t.db
      .selectFrom("row_file_history")
      .select(["row_id", "column_name", "replaced_by_type"])
      .where("file_id", "=", old)
      .execute();
    expect(notes).toEqual([
      { row_id: row.id, column_name: "attachment", replaced_by_type: "script" },
    ]);
    await pruneOnce(t.kernel);
    expect((await alice.get(`${ws()}/files/${old}`)).status).toBe(200);

    // Once the note has run out the file goes. The one the row names stays.
    await t.db
      .updateTable("row_file_history")
      .set({ replaced_at: new Date(Date.now() - 500 * 86_400_000) })
      .where("file_id", "=", old)
      .execute();
    await pruneOnce(t.kernel);
    expect((await alice.get(`${ws()}/files/${old}`)).status).toBe(404);
    expect((await alice.get(`${ws()}/files/${fresh}`)).status).toBe(200);
  });

  test("a deleted file is gone from the list and from storage", async () => {
    const key = (
      await t.db
        .selectFrom("file")
        .select("storage_key")
        .where("id", "=", fileId)
        .executeTakeFirstOrThrow()
    ).storage_key;
    // A row that names it holds it in place: it goes once no row does.
    expect((await alice.delete(`${ws()}/files/${fileId}`)).status).toBe(409);
    const naming = (
      await alice.post(`${ws()}/row-deletions/tasks`, {
        ids: (
          await alice.get(
            `${ws()}/rows/tasks?filter=${encodeURIComponent(JSON.stringify({ column: "attachment", op: "eq", value: fileId }))}`,
          )
        ).body.items.map((row: Any) => row.id),
      })
    ).body.deleted;
    expect(naming.length).toBeGreaterThan(0);
    expect((await alice.delete(`${ws()}/files/${fileId}`)).status).toBe(204);
    expect((await alice.get(`${ws()}/files/${fileId}`)).status).toBe(404);
    await expect(t.kernel.storage.get(key)).rejects.toThrow();
  });
});

describe("files follow the rows that name them (D22)", () => {
  let carol: Client;
  let carolId: string;
  const upload = async (who: Client, name: string) => {
    const made = await who.upload(`${ws()}/files?name=${name}`, name, "text/plain");
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.id as string;
  };
  const exists = async (id: string) =>
    (await t.db.selectFrom("file").select("id").where("id", "=", id).executeTakeFirst()) !==
    undefined;
  const notesOf = (id: string) =>
    t.db.selectFrom("row_file_history").select("id").where("file_id", "=", id).execute();
  const age = (id: string) =>
    t.db
      .updateTable("row_file_history")
      .set({ replaced_at: new Date(Date.now() - 500 * 86_400_000) })
      .where("file_id", "=", id)
      .execute();

  beforeAll(async () => {
    const role = (
      await alice.post(`/tenants/${tenant}/roles`, {
        name: "rows_and_files",
        permissions: ["data:read", "data:write", "file:read", "file:write"],
      })
    ).body.id;
    const made = await alice.post(`/tenants/${tenant}/members`, {
      email: "carol@acme.example",
      name: "Carol",
      password: PASSWORD,
    });
    carolId = made.body.id;
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: carolId,
      roleId: role,
    });
    carol = await t.signIn("carol@acme.example", PASSWORD);
  });

  test("DAT-05: listing and deleting every file need the permission past the row policy", async () => {
    const mine = await upload(carol, "mine.txt");
    const hers = await upload(alice, "alices.txt");
    expect((await carol.get(`${ws()}/files`)).status).toBe(403);
    expect((await carol.delete(`${ws()}/files/${mine}`)).status).toBe(403);
    expect((await alice.get(`${ws()}/files`)).status).toBe(200);
    // One she uploaded she reads; one only another person's row names, she does not.
    expect((await carol.get(`${ws()}/files/${mine}`)).status).toBe(200);
    expect((await carol.get(`${ws()}/files/${hers}/content`)).status).toBe(404);
    await alice.post(`${ws()}/rows/tasks`, { title: "Hers", attachment: hers });
    expect((await carol.get(`${ws()}/files/${hers}`)).status).toBe(404);
    expect((await carol.delete(`${ws()}/files/${hers}`)).status).toBe(403);
    // A row she may read names a file she did not upload: she reads it.
    const given = await upload(alice, "given.txt");
    await alice.post(`${ws()}/rows/tasks`, {
      title: "Given",
      attachment: given,
      owner_id: carolId,
    });
    expect((await carol.get(`${ws()}/files/${given}`)).status).toBe(200);
    expect((await carol.get(`${ws()}/files/${given}/content`)).status).toBe(200);
  });

  describe("a file that a retired table or column names too", () => {
    const owned = (path: string, ...files: string[]) =>
      manifest("table", path, {
        columns: {
          owner_id: { type: "uuid" },
          ...Object.fromEntries(files.map((name) => [name, { type: "file" }])),
        },
        policy: { type: "owner", column: "owner_id" },
      });
    const deployed = async (...tables: BundleManifest[]) => {
      const made = await deploy(bundle(tables));
      expect(made.status, JSON.stringify(made.body)).toBe(201);
    };
    const add = async (table: string, row: Record<string, unknown>) => {
      const made = await alice.post(`${ws()}/rows/${table}`, row);
      expect(made.status, JSON.stringify(made.body)).toBe(201);
    };
    const statusOf = async (id: string) => (await carol.get(`${ws()}/files/${id}`)).status;
    afterEach(() => deployed());

    test("is read through the live table that names it, and only as that table's rows allow", async () => {
      const hers = await upload(alice, "invoice.txt");
      const others = await upload(alice, "others.txt");
      await deployed(owned("old_papers", "paper"));
      // Both rows of the table to be retired are Carol's: it gives her nothing once it is retired.
      await add("old_papers", { paper: hers, owner_id: carolId });
      await add("old_papers", { paper: others, owner_id: carolId });
      expect([await statusOf(hers), await statusOf(others)]).toEqual([200, 200]);
      await deployed();
      expect([await statusOf(hers), await statusOf(others)]).toEqual([404, 404]);
      await deployed(owned("papers", "paper"));
      await add("papers", { paper: hers, owner_id: carolId });
      await add("papers", { paper: others });
      expect([await statusOf(hers), await statusOf(others)]).toEqual([200, 404]);
    });

    test("is read through the column that names it now, not through the retired one", async () => {
      const hers = await upload(alice, "scan.txt");
      const before = await upload(alice, "before.txt");
      await deployed(owned("scans", "scan"));
      await add("scans", { scan: hers, owner_id: carolId });
      await add("scans", { scan: before, owner_id: carolId });
      expect([await statusOf(hers), await statusOf(before)]).toEqual([200, 200]);
      await deployed(owned("scans", "document"));
      await add("scans", { document: hers, owner_id: carolId });
      expect([await statusOf(hers), await statusOf(before)]).toEqual([200, 404]);
    });
  });

  test("a row is given only a file the caller could already read, as an unknown file is refused", async () => {
    const hers = await upload(alice, "kept-from-carol.txt");
    await alice.post(`${ws()}/rows/tasks`, { title: "Alice's", attachment: hers });
    const mine = await upload(carol, "carols.txt");
    const row = (await carol.post(`${ws()}/rows/tasks`, { title: "Carol's" })).body.items[0];
    const at = `${ws()}/row/${row.id}/tasks`;

    const refused = await carol.patch(at, { attachment: hers });
    const unknown = await carol.patch(at, { attachment: newId() });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toBe(unknown.body.detail);
    expect((await carol.post(`${ws()}/rows/tasks`, { title: "X", attachment: hers })).status).toBe(
      400,
    );
    expect(
      (await carol.post(`${ws()}/rows/tasks`, { rows: [{ title: "Y", attachment: hers }] })).status,
    ).toBe(400);
    // Her own upload is hers to name, and naming it again changes nothing, so is not asked again.
    expect((await carol.patch(at, { attachment: mine })).status).toBe(200);
    expect((await carol.patch(at, { attachment: mine, title: "Again" })).status).toBe(200);
    // Whoever may read every row may name any file.
    expect((await alice.post(`${ws()}/rows/tasks`, { title: "Z", attachment: mine })).status).toBe(
      201,
    );
  });

  test("a script acting for a person names only a file that person may read; as the workspace it names any", async () => {
    const hidden = await upload(alice, "script-hidden.txt");
    await alice.post(`${ws()}/rows/tasks`, { title: "Alice's", attachment: hidden });
    const shown = await upload(alice, "script-shown.txt");
    await alice.post(`${ws()}/rows/tasks`, { title: "Bob's", attachment: shown, owner_id: bob.id });
    const row = (await alice.post(`${ws()}/rows/tasks`, { title: "Bob's blank", owner_id: bob.id }))
      .body.items[0];

    const refused = await ran("attacher", { person: bob.id, file: hidden, row: row.id });
    expect(refused.status, JSON.stringify(refused.error)).toBe("succeeded");
    expect(refused.output.insert).toContain("not a file of this workspace");
    expect(refused.output.update).toContain("not a file of this workspace");
    expect(refused.output.workspace).toBe("allowed");

    const accepted = await ran("attacher", { person: bob.id, file: shown, row: row.id });
    expect(accepted.output).toEqual({
      insert: "allowed",
      update: "allowed",
      workspace: "allowed",
    });
  });

  test("DAT-10: a file a row names is not deleted, and the answer says so", async () => {
    const id = await upload(alice, "named.txt");
    const row = (await alice.post(`${ws()}/rows/tasks`, { title: "Names", attachment: id })).body
      .items[0];
    const refused = await alice.delete(`${ws()}/files/${id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toContain("A row still names this file");
    expect(await exists(id)).toBe(true);
    // The row lets go of it: it is noted, and can be deleted.
    await alice.patch(`${ws()}/row/${row.id}/tasks`, { attachment: null });
    expect((await alice.delete(`${ws()}/files/${id}`)).status).toBe(204);
    expect(await exists(id)).toBe(false);
  });

  test("TAB-P10: the list says which table names each file, pages by a cursor, and finds by name", async () => {
    const first = await upload(alice, "p10-a.txt");
    const second = await upload(alice, "p10-b.txt");
    const third = await upload(alice, "p10-c.txt");
    await alice.post(`${ws()}/rows/tasks`, { title: "P10 one", attachment: first });
    await alice.post(`${ws()}/rows/tasks`, { title: "P10 two", attachment: first });
    const page = await alice.get(`${ws()}/files?limit=2&search=P10-`);
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(page.body.items.map((one: { id: string }) => one.id)).toEqual([third, second]);
    expect(page.body.items[0].namedBy).toEqual([]);
    expect(typeof page.body.nextCursor).toBe("string");
    const next = await alice.get(
      `${ws()}/files?limit=2&search=p10-&cursor=${encodeURIComponent(page.body.nextCursor)}`,
    );
    expect(next.body.items.map((one: { id: string }) => one.id)).toEqual([first]);
    expect(next.body.nextCursor).toBeNull();
    // Named by two rows of one table: the answer says the table, the column and how many.
    expect(next.body.items[0].namedBy).toEqual([
      expect.objectContaining({ table: "tasks", column: "attachment", rows: 2 }),
    ]);
    // A wildcard typed in the search is text.
    expect((await alice.get(`${ws()}/files?search=%25`)).body.items).toEqual([]);
    expect((await alice.get(`${ws()}/files?limit=0`)).status).toBe(400);
    for (const id of [first, second, third]) {
      await alice.delete(`${ws()}/files/${id}`);
    }
  });

  test("a deleted row's files are kept for the audit period, as a replaced one is", async () => {
    const one = await upload(alice, "gone-one.txt");
    const two = await upload(alice, "gone-two.txt");
    const a = (await alice.post(`${ws()}/rows/tasks`, { title: "A", attachment: one })).body
      .items[0];
    const b = (await alice.post(`${ws()}/rows/tasks`, { title: "B", attachment: two })).body
      .items[0];
    expect((await alice.delete(`${ws()}/row/${a.id}/tasks`)).status).toBe(204);
    expect((await alice.post(`${ws()}/row-deletions/tasks`, { ids: [b.id] })).body.deleted).toEqual(
      [b.id],
    );
    for (const id of [one, two]) expect(await notesOf(id)).toHaveLength(1);
    await pruneOnce(t.kernel);
    expect(await exists(one)).toBe(true);
    expect(await exists(two)).toBe(true);
    await age(one);
    await pruneOnce(t.kernel);
    expect(await exists(one)).toBe(false);
    expect(await exists(two)).toBe(true);
  });

  test("a file of a row that a reference's rule deletes, or of a dropped table, is kept for the audit period", async () => {
    const table = (columns: Record<string, unknown>, path: string) =>
      alice.put(`${ws()}/resources/${path}`, {
        kind: "table",
        schemaVersion: 1,
        ownership: "ui",
        body: { columns },
      });
    expect((await table({ name: { type: "text" } }, "kb_boards")).status).toBe(201);
    expect(
      (
        await table(
          {
            board: { type: "reference", references: "kb_boards", onDelete: "cascade" },
            file: { type: "file" },
          },
          "kb_cards",
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await table(
          {
            card: { type: "reference", references: "kb_cards", onDelete: "cascade" },
            file: { type: "file" },
          },
          "kb_notes",
        )
      ).status,
    ).toBe(201);
    const board = (await alice.post(`${ws()}/rows/kb_boards`, { name: "b" })).body.items[0].id;
    const cardFile = await upload(alice, "card.txt");
    const noteFile = await upload(alice, "note.txt");
    const card = (await alice.post(`${ws()}/rows/kb_cards`, { board, file: cardFile })).body
      .items[0].id;
    await alice.post(`${ws()}/rows/kb_notes`, { card, file: noteFile });
    expect((await alice.delete(`${ws()}/row/${board}/kb_boards`)).status).toBe(204);
    // Both rows went with the board, and neither file is lost the moment they did.
    expect(await notesOf(cardFile)).toHaveLength(1);
    expect(await notesOf(noteFile)).toHaveLength(1);
    await age(cardFile);
    await pruneOnce(t.kernel);
    expect(await exists(cardFile)).toBe(false);
    expect(await exists(noteFile)).toBe(true);

    // A table that is dropped for good: its files are noted, and kept as any other.
    const dropFile = await upload(alice, "dropped.txt");
    await alice.post(`${ws()}/rows/kb_cards`, { file: dropFile });
    expect((await alice.delete(`${ws()}/resources/kb_notes`)).status).toBe(204);
    expect((await alice.delete(`${ws()}/resources/kb_cards`)).status).toBe(204);
    const purged = await alice.post(`${ws()}/table-purges`, { table: "kb_cards" });
    expect(purged.status, JSON.stringify(purged.body)).toBe(200);
    expect(await notesOf(dropFile)).toHaveLength(1);
    await pruneOnce(t.kernel);
    expect(await exists(dropFile)).toBe(true);
  });

  test("TAB-09: a file a row still names is not removed by the retention pass", async () => {
    // (a) replaced in row A, then row B is inserted naming it.
    const first = await upload(alice, "again.txt");
    const second = await upload(alice, "again-2.txt");
    const a = (await alice.post(`${ws()}/rows/tasks`, { title: "A", attachment: first })).body
      .items[0];
    await alice.patch(`${ws()}/row/${a.id}/tasks`, { attachment: second });
    expect(await notesOf(first)).toHaveLength(1);
    await alice.post(`${ws()}/rows/tasks`, { title: "B", attachment: first });
    expect(await notesOf(first)).toHaveLength(0);

    // (b) two rows name one file, and one lets go: the note ages while the other names it.
    const shared = await upload(alice, "shared.txt");
    const c = (await alice.post(`${ws()}/rows/tasks`, { title: "C", attachment: shared })).body
      .items[0];
    await alice.post(`${ws()}/rows/tasks`, { title: "D", attachment: shared });
    await alice.patch(`${ws()}/row/${c.id}/tasks`, { attachment: null });
    await age(shared);
    await pruneOnce(t.kernel);
    expect(await exists(shared)).toBe(true);
    expect(await exists(first)).toBe(true);
  });

  test("while the tables' database does not answer, the retention pass keeps every note and file, and ends", async () => {
    const id = await upload(alice, "unasked.txt");
    const row = (await alice.post(`${ws()}/rows/tasks`, { title: "Unasked", attachment: id })).body
      .items[0];
    await alice.patch(`${ws()}/row/${row.id}/tasks`, { attachment: null });
    await age(id);
    const down = vi
      .spyOn(t.kernel.data, "forTenant")
      .mockRejectedValue(new Error("could not be reached"));
    try {
      expect(await pruneOnce(t.kernel)).toMatchObject({ files: 0 });
    } finally {
      down.mockRestore();
    }
    expect(await exists(id)).toBe(true);
    expect(await notesOf(id)).toHaveLength(1);
    // It answers again: the next pass does what this one left.
    await pruneOnce(t.kernel);
    expect(await exists(id)).toBe(false);
  });

  test("TAB-02: a row names only a file of its workspace, and another tenant's note is left alone", async () => {
    const globex = await t.db
      .selectFrom("tenant")
      .select("id")
      .where("slug", "=", "globex")
      .executeTakeFirstOrThrow();
    const foreignWorkspace = (
      await other.post(`/tenants/${globex.id}/workspaces`, {
        slug: "main-dev",
        name: "Dev",
        type: "dev",
      })
    ).body.id;
    const foreign = (
      await other.upload(
        `/tenants/${globex.id}/workspaces/${foreignWorkspace}/files?name=f.txt`,
        "f",
        "text/plain",
      )
    ).body.id as string;
    await t.db
      .insertInto("row_file_history")
      .values({
        id: newId(),
        tenant_id: globex.id,
        workspace_id: foreignWorkspace,
        file_id: foreign,
        table_name: "orders",
        row_id: "1",
        column_name: "doc",
        replaced_by_type: "member",
      })
      .execute();
    const refused = await alice.post(`${ws()}/rows/tasks`, { title: "X", attachment: foreign });
    expect(refused.status).toBe(400);
    const made = (await alice.post(`${ws()}/rows/tasks`, { title: "Y" })).body.items[0];
    expect(
      (await alice.patch(`${ws()}/row/${made.id}/tasks`, { attachment: foreign })).status,
    ).toBe(400);
    expect(
      (await alice.patch(`${ws()}/row/${made.id}/tasks`, { attachment: newId() })).status,
    ).toBe(400);
    expect(await notesOf(foreign)).toHaveLength(1);
  });
});

describe("guards", () => {
  test("every change by a principal went through the write path, and every such route was exercised", () => {
    expect(
      t.unaudited.filter(
        (route) =>
          !/\/(rows?|source-rows?|row-deletions|row-changes|source-row-changes)\//.test(route),
      ),
      JSON.stringify(t.unaudited),
    ).toEqual([]);
    expect(
      t.unexercised(
        (route) =>
          /\/(data-source-bindings|files)(\/|$)/.test(route) && !route.includes("/worker/"),
      ),
    ).toEqual([]);
  });
});
