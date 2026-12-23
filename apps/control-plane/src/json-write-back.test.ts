import { setTimeout as sleep } from "node:timers/promises";
import { Database, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { bundleDigest, formatFor } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import type { AnyDb } from "./kernel/data/dialect.js";
import { describeTable, updateRow } from "./kernel/data/rows.js";
import { type Client, putSeen, startTestApp, type TestApp } from "./testing.js";
import { manifest } from "./testing-board.js";

/**
 * A script, a flow and a program read a long number in JSON rounded. When they change the row and
 * write the JSON back, the number that the row has is kept where only it can be meant (#1184).
 */

/** Two IDs that round to the same number. */
const A = "1234567890123456789";
const B = "1234567890123456788";
const READ = "1234567890123456800";
const PASSWORD = "a-good-long-password";

const CODE = `
const change = {
  key: (x) => ({ ...x, a: 2 }),
  front: (x) => ({ ...x, list: [{ n: "new" }, ...x.list] }),
  swap: (x) => ({ ...x, list: [...x.list].reverse() }),
};
export const edit = { execute: async ({ how, title, source, wait }, ctx) => {
  const table = source ? ctx.source("old").table("visit") : ctx.table("notes");
  if (how === "add") return void await table.insertMany([{ title, extra: { id: ${READ} } }, { title, extra: { id: ${READ} } }]);
  const [row] = await table.find({ filter: { column: "title", value: title } });
  if (how === "mean") return void await table.update(row.id, { extra: { id: ${READ} } });
  if (how === "empty") {
    await table.update(row.id, { extra: null });
    return void await table.update(row.id, { extra: { id: ${READ} } });
  }
  if (wait) await new Promise((done) => setTimeout(done, wait));
  const extra = { ...change[how](row.extra), ...(wait ? { by: wait } : {}) };
  await table.update(row.id, { extra });
  await table.update(row.id, { extra });
} };`;

const MANIFESTS = [
  manifest("table", "notes", { columns: { title: { type: "text" }, extra: { type: "json" } } }),
  manifest("data_source", "old", { connector: "postgres" }),
  manifest("script", "edit", {
    entry: "edit",
    input: { type: "object" },
    output: {},
    timeoutSeconds: 30,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    uses: { connections: [], secrets: [], variables: [], tables: ["notes"], sources: ["old"] },
  }),
];

let t: TestApp;
let url: string;
let alice: Client;
let own: TestDatabase;
let sourceDb: TestDatabase;
let source: Database;
const stops: (() => Promise<unknown>)[] = [];

interface Place {
  ws: string;
  put(title: string, extra: string): Promise<string>;
  stored(title: string): Promise<string>;
  /** Runs the script, and answers the lines of its log. */
  run(input: object): Promise<{ level: string; message: string }[]>;
  ended(path: string): Promise<void>;
  db: AnyDb;
}

/** A tenant with the script, a worker, and its rows in this database location. */
async function place(slug: string, dataLocation?: string): Promise<Place> {
  const made = await t.admin.post("/tenants", {
    slug,
    name: slug,
    addCreator: true,
    ...(dataLocation ? { dataLocation } : {}),
  });
  const tenant = made.body.id as string;
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: role.id,
  });
  alice ??= await t.signIn("alice@acme.example", PASSWORD);
  const workspace = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id as string;
  const ws = `/tenants/${tenant}/workspaces/${workspace}`;
  const unsigned = {
    formatVersion: formatFor(1, MANIFESTS),
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: MANIFESTS,
    code: CODE,
  };
  const sent = await alice.post(`${ws}/bundles`, { ...unsigned, digest: bundleDigest(unsigned) });
  const deployed = await alice.post(`${ws}/deployments`, { bundleId: sent.body.id });
  expect(deployed.status, JSON.stringify([sent.body, deployed.body])).toBe(201);
  const credential = await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "w" });
  const worker = new Worker({ url, token: credential.body.token, claimWaitSeconds: 1 });
  const working = worker.run();
  stops.push(() => {
    worker.stop();
    return Promise.race([working, sleep(5000)]);
  });
  const db = (await t.kernel.data.forTenant(tenant)).owner as unknown as AnyDb;
  const table = sql.id(workspaceSchema(workspace), "t_notes");
  const ended = async (path: string) => {
    await expect
      .poll(async () => (await alice.get(path)).body, { timeout: 40_000, interval: 100 })
      .toMatchObject({ status: "succeeded" });
  };
  return {
    ws,
    db,
    ended,
    put: async (title, extra) =>
      (
        await sql<{ id: string }>`
          insert into ${table} (id, title, extra)
          values (gen_random_uuid(), ${title}, ${extra}::jsonb) returning id
        `.execute(db)
      ).rows[0]?.id as string,
    stored: async (title) =>
      (
        await sql<{ x: string }>`
          select extra::text as x from ${table} where title = ${title}
        `.execute(db)
      ).rows[0]?.x as string,
    run: async (input) => {
      const started = await alice.post(`${ws}/runs`, { script: "edit", input });
      expect(started.status, JSON.stringify(started.body)).toBeLessThan(300);
      await ended(`${ws}/runs/${started.body.id}`);
      return t.db
        .selectFrom("run_log")
        .select(["level", "message"])
        .where("run_id", "=", started.body.id)
        .orderBy("seq")
        .execute();
    },
  };
}

let here: Place;
let apart: Place;

beforeAll(async () => {
  t = await startTestApp();
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  own = await createTestDatabase();
  const location = await t.admin.put("/instance/database-locations/acme-db", {
    connectionString: own.connectionString,
    description: "Its own",
  });
  expect(location.status).toBe(204);
  here = await place("acme");
  apart = await place("other", "acme-db");

  sourceDb = await createTestDatabase();
  source = new Database({ connectionString: sourceDb.connectionString });
  await sql
    .raw(
      `create table visit (id int primary key, title text, extra jsonb);
       insert into visit values (1, 'one', '{"id": ${A}}')`,
    )
    .execute(source.router.platform());
  const at = new URL(sourceDb.connectionString);
  const bound = await alice.put(`${here.ws}/data-source-bindings/old`, {
    config: {
      host: at.hostname,
      port: Number(at.port),
      database: at.pathname.slice(1),
      user: decodeURIComponent(at.username),
    },
    password: decodeURIComponent(at.password),
    writable: true,
  });
  expect(bound.status, JSON.stringify(bound.body)).toBe(204);
}, 120_000);

afterAll(async () => {
  await Promise.all(stops.map((stop) => stop()));
  await t?.stop();
  await source?.close();
  await sourceDb?.drop();
  await own?.drop();
}, 60_000);

const KEPT =
  "The run wrote a rounded number in `extra` of `notes`, at `/id`. Volvel kept the long number that the row had there.";
const two = `{"list": [{"n": "x", "id": ${A}}, {"n": "y", "id": ${B}}]}`;

describe.each([
  ["the platform's database", () => here],
  ["a tenant's own database", () => apart],
])("a script that changes a row in %s", (_, at) => {
  test("keeps the long number, and its log says so once", async () => {
    await at().put("one", `{"id": ${A}}`);
    expect(await at().run({ how: "key", title: "one" })).toEqual([
      { level: "info", message: KEPT },
    ]);
    expect(await at().stored("one")).toBe(`{"a": 2, "id": ${A}}`);
  }, 60_000);

  test("does not take the number of another item, and its log says that one can be rounded", async () => {
    await at().put("two", two);
    await at().run({ how: "key", title: "two" });
    expect(await at().stored("two")).toContain(two.slice(1, -1));
    const log = await at().run({ how: "swap", title: "two" });
    expect(log).toEqual([{ level: "warn", message: expect.stringContaining("at `/list/0/id`") }]);
    expect(await at().stored("two")).not.toMatch(new RegExp(`${A}|${B}`));
  }, 60_000);
});

test("two runs that change a row at once both keep it", async () => {
  await here.put("race", `{"id": ${A}, "list": []}`);
  await Promise.all([300, 310].map((wait) => here.run({ how: "front", title: "race", wait })));
  expect(await here.stored("race")).toContain(A);
}, 60_000);

test("a new row has nothing to keep, and the log says it once for all rows", async () => {
  const log = await here.run({ how: "add", title: "new" });
  expect(log).toEqual([{ level: "warn", message: expect.stringContaining("can be rounded") }]);
}, 60_000);

test("a row of a data source keeps it", async () => {
  const log = await here.run({ how: "key", title: "one", source: true });
  expect(log).toEqual([{ level: "info", message: KEPT.replace("`notes`", "`old/visit`") }]);
  const { rows } = await sql<{ x: string }>`select extra::text as x from visit`.execute(
    source.router.platform(),
  );
  expect(rows[0]?.x).toBe(`{"a": 2, "id": ${A}}`);
}, 60_000);

// A decision, not an accident: which of the two was meant cannot be seen.
test("the rounded number itself is stored only after the column was empty", async () => {
  await here.put("meant", `{"id": ${A}}`);
  expect(await here.run({ how: "mean", title: "meant" })).toEqual([
    { level: "info", message: KEPT },
  ]);
  expect(await here.stored("meant")).toBe(`{"id": ${A}}`);
  await here.run({ how: "empty", title: "meant" });
  expect(await here.stored("meant")).toBe(`{"id": ${READ}}`);
}, 60_000);

test("a step of a flow keeps it", async () => {
  const id = await here.put("flow", `{"id": ${A}}`);
  const step = (script: string, inputs: object) => ({
    type: "script",
    script,
    inputs: { table: "'notes'", ...inputs },
    with: { tables: ["notes"] },
  });
  const draft = await putSeen(alice, `${here.ws}/drafts/f`, {
    kind: "flow",
    schemaVersion: 1,
    body: {
      nodes: {
        start: { type: "trigger", trigger: { type: "manual" } },
        read: step("core/table-read", {
          filter: "{'column': 'title', 'op': 'eq', 'value': 'flow'}",
        }),
        write: step("core/table-write", {
          operation: "'update'",
          id: `'${id}'`,
          values: "{'extra': {'id': steps.read.output.rows[0].extra.id, 'b': 1}}",
        }),
      },
      edges: [
        { from: "start", to: "read" },
        { from: "read", to: "write" },
      ],
    },
  });
  expect(draft.status, JSON.stringify(draft.body)).toBe(200);
  const deployed = await alice.post(`${here.ws}/changes/deploy`, { paths: ["f"] });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  const started = await alice.post(`${here.ws}/flow-runs`, { flow: "f", input: {} });
  await here.ended(`${here.ws}/flow-runs/${started.body.id}`);
  expect(await here.stored("flow")).toBe(`{"b": 1, "id": ${A}}`);
}, 60_000);

test("the API keeps it, waits for another change of the row, and names what it kept", async () => {
  const id = await here.put("api", `{"id": ${A}}`);
  const change = () =>
    t.app.inject({
      method: "PATCH",
      url: `/api/v1${here.ws}/row/${id}/notes`,
      headers: alice.headers,
      payload: { extra: { id: Number(A), z: 1 } },
    });
  const first = await change();
  expect(first.statusCode, first.body).toBe(200);
  expect(first.headers["volvel-kept"]).toBe(`/extra/id=${A}`);

  let waiting: ReturnType<typeof change> | undefined;
  await here.db.transaction().execute(async (trx) => {
    const table = sql.id(workspaceSchema(here.ws.split("/").at(-1) as string), "t_notes");
    await sql`update ${table} set extra = ${`{"id": ${B}}`}::jsonb where id = ${id}`.execute(trx);
    waiting = change();
    await sleep(500);
  });
  expect((await waiting)?.headers["volvel-kept"]).toBe(`/extra/id=${B}`);
  expect(await here.stored("api")).toBe(`{"z": 1, "id": ${B}}`);
}, 60_000);

// A new row that refers to this one locks its key, so that lock must not stop a change of its JSON.
test("two at once can each add a row that refers to this one, and then change its JSON", async () => {
  const id = await apart.put("parent", `{"id": ${A}}`);
  const workspace = apart.ws.split("/").at(-1) as string;
  const schema = workspaceSchema(workspace);
  const child = sql.id(schema, "child");
  await sql`
    create table ${child} (n int primary key, note uuid references ${sql.id(schema, "t_notes")} (id))
  `.execute(apart.db);
  const target = await describeTable(apart.db, workspace, "notes");
  let added = 0;
  const one = (n: number) =>
    apart.db.transaction().execute(async (trx) => {
      await sql`insert into ${child} values (${n}, ${id})`.execute(trx);
      added += 1;
      await expect.poll(() => added, { timeout: 10_000, interval: 10 }).toBe(2);
      await updateRow(trx, target, id, { extra: { id: Number(A), by: n } });
    });
  await Promise.all([one(1), one(2)]);
  expect(await apart.stored("parent")).toContain(A);
}, 60_000);
