import { readFile } from "node:fs/promises";
import { sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  advancePipelineRun,
  runModelJobs,
  settleModelJobs,
  startChangedModels,
} from "./kernel/pipelines.js";
import { pruneOnce } from "./kernel/retention.js";
import { type Client, startTestApp, TENANT_PASSWORD, type TestApp, tenantWith } from "./testing.js";

/**
 * What a model with the trigger `inputs` does in a copy of its workspace: in a tenant that was
 * imported, on another instance or back on its own, and in a clone. A change that its last run read
 * in the original is no change in the copy, so an append model does not add its rows again; a
 * change that no run read still is one.
 */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const PASSPHRASE = "correct horse battery staple";
let a: TestApp;
let b: TestApp;
let own: TestDatabase;

beforeAll(async () => {
  [a, b, own] = await Promise.all([startTestApp(), startTestApp(), createTestDatabase()]);
  fine(
    await a.admin.put("/instance/database-locations/own", {
      connectionString: own.connectionString,
    }),
  );
}, 120_000);
afterAll(async () => {
  await a?.stop();
  await b?.stop();
  await own?.drop();
});

const fine = (r: Any) => {
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};
const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const model = (path: string, more: Record<string, unknown>) =>
  manifest("model", path, {
    sql: "select ref from orders",
    triggers: [{ type: "inputs", quietSeconds: 0 }],
    ...more,
  });
const MODELS = ["adds", "merges", "replaces"];

/** Everything due is started and run to its end, as an hour from now. Returns how many started. */
async function step(t: TestApp) {
  const started = await startChangedModels(t.kernel, new Date(Date.now() + 3_600_000));
  await drain(t);
  return started;
}
async function drain(t: TestApp) {
  for (let i = 0; i < 20; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const going = await t.db
      .selectFrom("pipeline_run")
      .select("id")
      .where("finished_at", "is", null)
      .execute();
    if (going.length === 0) return;
    for (const one of going) await advancePipelineRun(t.kernel, one.id);
  }
  throw new Error("the model runs did not end");
}

/** Deploys the orders and the models. `adds` is the append model's SELECT, or null for no such model. */
async function deploy(
  who: Client,
  ws: string,
  adds: string | null = "select ref from orders",
  /** The name the orders have: their key stays, so another one is a rename. */
  orders = "orders",
) {
  const renamed = (one: BundleManifest) => ({
    ...one,
    path: one.path === "orders" ? orders : one.path,
    key: one.path,
    body: one.body.sql ? { ...one.body, sql: `select ref from ${orders}` } : one.body,
  });
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.13.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      // A clone copies the tables by name: these three are where a test makes it wait (`holdAt`).
      ...["aaa", "bbb", "orders", "zzz"].map((path) =>
        manifest("table", path, { columns: { ref: { type: "text" } } }),
      ),
      ...(adds === null ? [] : [model("adds", { sql: adds, writeMode: "append" })]),
      model("merges", { writeMode: "merge", mergeKey: ["ref"] }),
      model("replaces", {}),
    ].map((one) => (orders === "orders" ? one : renamed(one))),
    code: "",
  };
  const stored = fine(
    await who.post(`${ws}/bundles`, { ...unsigned, digest: bundleDigest(unsigned) }),
  );
  fine(await who.post(`${ws}/deployments`, { bundleId: stored.id }));
}

/** Each model of the workspace has a run that is going: if it saved its rows is not known. */
const running = (s: Made) =>
  sql`
    insert into model_run (id, tenant_id, workspace_id, resource_id, model_path, model_key,
      table_path, write_mode, status)
    select gen_random_uuid(), tenant_id, workspace_id, id, path, key, path,
      coalesce(body->>'writeMode', 'replace'), 'running'
    from resource where workspace_id = ${s.w} and kind = 'model'
  `.execute(a.db);
const stopped = (s: Made) =>
  a.db
    .updateTable("model_run")
    .set({ status: "cancelled", finished_at: new Date() })
    .where("workspace_id", "=", s.w)
    .where("status", "=", "running")
    .execute();

/** A workspace with three orders, written one by one, that each model has read in a good run. */
async function setUp(slug: string, dataLocation?: string) {
  const made = await tenantWith(a, slug, ["alice"]);
  if (dataLocation) {
    // Its tables go to a database of their own before it has any.
    await a.db
      .updateTable("tenant")
      .set({ data_location: JSON.stringify({ kind: "dedicated", ref: dataLocation }) })
      .where("id", "=", made.id)
      .execute();
    a.kernel.data.forgetTenant(made.id);
  }
  const alice = made.clients.alice as Client;
  const w = fine(
    await alice.post(`/tenants/${made.id}/workspaces`, {
      slug: "dev",
      name: "Dev",
      type: "dev",
      triggersPaused: false,
    }),
  ).id as string;
  const ws = `/tenants/${made.id}/workspaces/${w}`;
  await deploy(alice, ws);
  for (const ref of ["one", "two", "three"]) await order(alice, ws, ref);
  expect(await step(a)).toBe(3);
  expect(await step(a)).toBe(0);
  // The step looks at every workspace of the instance: this one is still from here on.
  await pause(a, w);
  return { id: made.id, slug, alice, w, ws };
}
type Made = Awaited<ReturnType<typeof setUp>>;
const order = async (who: Client, ws: string, ref: string) =>
  fine(await who.post(`${ws}/rows/orders`, { rows: [{ ref }] }));

const exported = async (s: Made, history = true) =>
  (await s.alice.post(`/tenants/${s.id}/exports`, { passphrase: PASSPHRASE, history })).bytes;
const arrive = async (t: TestApp, bytes: Any, query = "") =>
  fine(
    await t.admin.upload(`/instance/tenant-imports${query}`, bytes, "application/x-tar", {
      "x-export-passphrase": PASSPHRASE,
    }),
  );
const paused = (on: boolean) => (t: TestApp, w: string) =>
  t.db.updateTable("workspace").set({ triggers_paused: on }).where("id", "=", w).execute();
const pause = paused(true);
const resume = paused(false);

/** What an instance says of each model of a workspace, by its path. */
async function statuses(who: Client, s: Made, w = s.w): Promise<Record<string, Any>> {
  const { models } = fine(await who.get(`/tenants/${s.id}/workspaces/${w}/models/status`));
  return Object.fromEntries(models.map((one: Any) => [one.path, one]));
}
/** Alice, on the instance her tenant arrived on, where she sets the password she had. */
async function aliceOn(t: TestApp, s: Made) {
  const email = `alice@${s.slug}.example`;
  const had = await sql<{ password: string }>`
    select c.password from member_account c join member m on m.id = c.member_id
    where m.email = ${email} and c.password is not null
  `.execute(a.db);
  await sql`
    insert into member_account (id, member_id, account_id, provider_id, password, created_at, updated_at)
    select gen_random_uuid(), m.id, m.id::text, 'credential', ${had.rows[0]?.password}, now(), now()
    from member m where m.email = ${email}
      and not exists (select 1 from member_account c where c.member_id = m.id)
  `.execute(t.db);
  return t.signIn(email, TENANT_PASSWORD);
}

/** The refs in each model's table, in order. */
async function held(t: TestApp, tenant: string, w: string) {
  const { owner } = await t.kernel.data.forTenant(tenant);
  const { loadCatalog, workspaceSchema } = await import("./kernel/data/apply.js");
  const found: Record<string, string[]> = {};
  for (const table of await loadCatalog(owner, w)) {
    if (!MODELS.includes(table.name)) continue;
    const ref = table.columns.find((one) => one.name === "ref")?.physicalName as string;
    const rows = await sql<{ ref: string }>`
      select ${sql.id(ref)} as ref from ${sql.id(workspaceSchema(w), table.physicalName)} order by 1
    `.execute(owner);
    found[table.name] = rows.rows.map((one) => one.ref);
  }
  return found;
}
const each = (refs: string[]) => Object.fromEntries(MODELS.map((one) => [one, refs]));
const THREE = ["one", "three", "two"];

/** Clones a workspace with its data, and waits for its end. */
async function clone(s: Made, slug = "copy") {
  const asked = fine(
    await s.alice.post(`${s.ws}/clones`, {
      slug,
      name: slug,
      withData: true,
      safe: true,
    }),
  );
  for (let i = 0; i < 200; i += 1) {
    const now = (await s.alice.get(`/tenants/${s.id}/workspace-clones/${asked.id}`)).body;
    if (now.status === "failed") throw new Error(now.error);
    if (now.status === "succeeded") return now.workspaceId as string;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error("the clone did not end");
}

/** Holds a clone at a table of the source, until the returned function lets it go on. */
async function holdAt(s: Made, name: string) {
  const { owner } = await a.kernel.data.forTenant(s.id);
  const { loadCatalog, workspaceSchema } = await import("./kernel/data/apply.js");
  const table = (await loadCatalog(owner, s.w)).find((one) => one.name === name);
  const relation = table?.physicalName as string;
  const trx = await owner.startTransaction().execute();
  await sql`lock table ${sql.id(workspaceSchema(s.w), relation)} in access exclusive mode`.execute(
    trx,
  );
  return {
    reached: () =>
      expect
        .poll(
          async () =>
            (
              await sql`select 1 from pg_locks l join pg_class c on c.oid = l.relation
                where not l.granted and c.relname = ${relation}`.execute(owner)
            ).rows.length,
          { timeout: 15_000 },
        )
        .toBeGreaterThan(0),
    goOn: () => trx.commit().execute(),
  };
}
/** The source reads what its inputs hold: each model has a good run. */
async function runSource(s: Made, started = 3) {
  await resume(a, s.w);
  expect(await step(a)).toBe(started);
  await pause(a, s.w);
}

describe("a tenant imported on another instance", () => {
  test("nothing changed: nothing runs, and no row is added again", async () => {
    const s = await setUp("same");
    await arrive(b, await exported(s));
    await resume(b, s.w);
    expect(await step(b)).toBe(0);
    expect(await held(b, s.id, s.w)).toEqual(each(THREE));
  });

  test("a row that changed after the export, before the resume, starts each model", async () => {
    const s = await setUp("after");
    await arrive(b, await exported(s));
    const { owner } = await b.kernel.data.forTenant(s.id);
    await addOrder(owner, s.w, "four");
    await resume(b, s.w);
    expect(await step(b)).toBe(3);
    const now = await held(b, s.id, s.w);
    expect(now.merges).toEqual(["four", ...THREE]);
    expect(now.replaces).toEqual(["four", ...THREE]);
    expect(now.adds).toContain("four");
    expect(await step(b)).toBe(0);
  });

  test("a row that no run had read when it was exported starts each model", async () => {
    const s = await setUp("unread");
    await order(s.alice, s.ws, "four");
    await arrive(b, await exported(s));
    await resume(b, s.w);
    expect(await step(b)).toBe(3);
    expect((await held(b, s.id, s.w)).merges).toEqual(["four", ...THREE]);
    expect(await step(b)).toBe(0);
  });

  test("without history: nothing changed, nothing runs", async () => {
    const s = await setUp("bare");
    await arrive(b, await exported(s, false));
    await resume(b, s.w);
    expect(await step(b)).toBe(0);
    expect(await held(b, s.id, s.w)).toEqual(each(THREE));
    // No run is recorded here, but its rows are: it is not a model that was never built.
    const alice = await aliceOn(b, s);
    const { adds } = await statuses(alice, s);
    expect(adds).toMatchObject({ last: null, copied: true, inputsChanged: false });
    const table = fine(await alice.get(`${s.ws}/tables/adds`));
    expect(table.model).toMatchObject({ copied: true, runs: [] });
    // Its own first run here says how it stands from then on.
    await order(alice, s.ws, "four");
    expect(await step(b)).toBe(3);
    expect((await statuses(alice, s)).adds).toMatchObject({
      last: { status: "succeeded" },
      copied: false,
    });
  });

  test("a model whose trigger is made after the import does not start for what was read", async () => {
    const s = await setUp("later");
    await arrive(b, await exported(s, false));
    // As if its trigger was made only now: nothing that it holds is older than the import.
    const kept = await b.db
      .deleteFrom("trigger_state")
      .where("workspace_id", "=", s.w)
      .returningAll()
      .execute();
    for (const one of kept) {
      await b.db
        .insertInto("trigger_state")
        .values({
          ...one,
          config: JSON.stringify(one.config),
          cursor: "{}",
          filter: null,
          last_fired_at: null,
        } as Any)
        .execute();
    }
    await resume(b, s.w);
    expect(await step(b)).toBe(0);
    expect(await held(b, s.id, s.w)).toEqual(each(THREE));
  });

  test("exported while its models ran: only the append model waits, and a person sees why", async () => {
    const s = await setUp("going");
    await order(s.alice, s.ws, "four");
    await running(s);
    const bytes = await exported(s);
    await stopped(s);
    const report = await arrive(b, bytes);
    expect(report.heldModels).toEqual([{ workspace: "dev", model: "adds" }]);
    await resume(b, s.w);
    expect(await step(b)).toBe(2);
    expect(await held(b, s.id, s.w)).toEqual({
      adds: THREE,
      merges: ["four", ...THREE],
      replaces: ["four", ...THREE],
    });
    const alice = await aliceOn(b, s);
    const now = await statuses(alice, s);
    expect(now.adds).toMatchObject({ inputsChanged: true, heldSinceCopy: true });
    expect(now.merges).toMatchObject({ inputsChanged: false, heldSinceCopy: false });
    const table = fine(await alice.get(`${s.ws}/tables/adds`));
    expect(table.model).toMatchObject({ inputsChanged: true, heldSinceCopy: true });
    // A person starts it, and then it is like any other.
    fine(await alice.post(`${s.ws}/models/run`, { model: "adds" }));
    await drain(b);
    expect((await held(b, s.id, s.w)).adds).toContain("four");
    expect((await statuses(alice, s)).adds).toMatchObject({
      inputsChanged: false,
      heldSinceCopy: false,
    });
    expect(await step(b)).toBe(0);
  });

  test("exported again before anything ran there: what was read is still known", async () => {
    const s = await setUp("onward");
    await arrive(b, await exported(s, false));
    const again = await exported({ ...s, alice: await aliceOn(b, s) }, false);
    fine(await b.admin.post(`/tenants/${s.id}/deletion`, { confirm: s.slug }));
    await arrive(b, again);
    await resume(b, s.w);
    expect(await step(b)).toBe(0);
    expect(await held(b, s.id, s.w)).toEqual(each(THREE));
  });
});

test("a tenant that comes back to its own database: nothing changed, nothing runs", async () => {
  const s = await setUp("back", "own");
  const bytes = await exported(s);
  fine(await a.admin.post(`/tenants/${s.id}/deletion`, { confirm: s.slug }));
  await arrive(a, bytes, "?dataLocation=own");
  await resume(a, s.w);
  expect(await step(a)).toBe(0);
  expect(await held(a, s.id, s.w)).toEqual(each(THREE));
});

describe("a clone with its data", () => {
  test("nothing changed: nothing runs, and no row is added again", async () => {
    const s = await setUp("cloned");
    const copy = await clone(s);
    await resume(a, copy);
    expect(await step(a)).toBe(0);
    expect(await held(a, s.id, copy)).toEqual(each(THREE));
  });

  /** A clone made while the source's append model ran, after a row that it may have read or not. */
  async function heldBack(slug: string) {
    const s = await setUp(slug);
    await order(s.alice, s.ws, "four");
    await running(s);
    const copy = await clone(s);
    await stopped(s);
    const at = `/tenants/${s.id}/workspaces/${copy}`;
    await resume(a, copy);
    expect(await step(a)).toBe(2);
    expect((await statuses(s.alice, s, copy)).adds.heldSinceCopy).toBe(true);
    return { s, copy, at };
  }

  test("a model held back starts for the next change of an input", async () => {
    const { s, copy, at } = await heldBack("held-change");
    await order(s.alice, at, "five");
    expect(await step(a)).toBe(3);
    expect((await held(a, s.id, copy)).adds).toEqual(expect.arrayContaining(["five", "four"]));
    expect((await statuses(s.alice, s, copy)).adds.heldSinceCopy).toBe(false);
    await pause(a, copy);
  });

  test("a new version and a rollback do not start a model held back, and it is still said", async () => {
    const { s, copy, at } = await heldBack("held-version");
    const first = fine(await s.alice.get(`${at}/deployments`)).items[0].bundleId;
    await deploy(s.alice, at, "select ref from orders where true");
    expect(await step(a)).toBe(0);
    fine(await s.alice.post(`${at}/deployments`, { bundleId: first }));
    expect(await step(a)).toBe(0);
    expect((await statuses(s.alice, s, copy)).adds.heldSinceCopy).toBe(true);
    await pause(a, copy);
  });

  test("a clone of the clone holds it back too, and deleting the model forgets it", async () => {
    const { s, copy, at } = await heldBack("held-again");
    await pause(a, copy);
    const again = await clone({ ...s, ws: at }, "copy-two");
    await resume(a, again);
    expect(await step(a)).toBe(0);
    expect((await statuses(s.alice, s, again)).adds.heldSinceCopy).toBe(true);
    expect((await held(a, s.id, again)).adds).toEqual(THREE);
    const rows = () =>
      a.db
        .selectFrom("model_copied")
        .select("resource_id")
        .where("workspace_id", "=", again)
        .execute();
    expect(await rows()).toHaveLength(3);
    await deploy(s.alice, `/tenants/${s.id}/workspaces/${again}`, null);
    expect(await rows()).toHaveLength(2);
    await pause(a, again);
  });

  test("an input that is deleted and made again starts what reads it", async () => {
    const s = await setUp("remade");
    const copy = await clone(s);
    // The new table counts from the start, so its count can be the one that the copy had read.
    const { owner } = await a.kernel.data.forTenant(s.id);
    await sql`delete from data_change where table_id in
      (select id from data_table where workspace_id = ${copy} and name = 'orders')`.execute(owner);
    await sql`delete from data_mark where table_id in
      (select id from data_table where workspace_id = ${copy} and name = 'orders')`.execute(owner);
    await sql`update model_copied set read = '{"01a2a048-0000-7000-8000-000000000000": 1}',
      unknown = '{}' where workspace_id = ${copy}`.execute(a.db);
    await order(s.alice, `/tenants/${s.id}/workspaces/${copy}`, "new");
    await resume(a, copy);
    expect(await step(a)).toBe(3);
    await pause(a, copy);
  });

  test("a model whose last run failed is tried once in the clone", async () => {
    const s = await setUp("failed");
    await order(s.alice, s.ws, "four");
    // A run after the good one, which had the fourth order to read and failed.
    await sql`insert into model_run select (jsonb_populate_record(m, jsonb_build_object(
        'id', gen_random_uuid(), 'status', 'failed', 'finished_at', now(),
        'error', jsonb_build_object('code', 'sql', 'message', 'No.'),
        'input_marks', (select jsonb_object_agg(key, value::int + 1) from jsonb_each_text(m.input_marks)),
        'table_marks', (select jsonb_object_agg(key, value::int + 1) from jsonb_each_text(m.table_marks))
      ))).* from model_run m where m.workspace_id = ${s.w}`.execute(a.db);
    await resume(a, s.w);
    expect(await step(a)).toBe(0);
    await pause(a, s.w);
    const copy = await clone(s);
    await resume(a, copy);
    expect(await step(a)).toBe(3);
    expect(await step(a)).toBe(0);
    await pause(a, copy);
  });

  test("a row that no run had read starts each model of the clone", async () => {
    const s = await setUp("cloned-unread");
    await order(s.alice, s.ws, "four");
    const copy = await clone(s);
    await resume(a, copy);
    expect(await step(a)).toBe(3);
    expect((await held(a, s.id, copy)).merges).toEqual(["four", ...THREE]);
  });
});

describe("a clone made while the source is in use", () => {
  const FOUR = ["four", ...THREE];
  const reportOf = async (copy: string) =>
    (
      await a.db
        .selectFrom("workspace_clone")
        .select("report")
        .where("workspace_id", "=", copy)
        .executeTakeFirstOrThrow()
    ).report;

  test.each([undefined, "own"])(
    "a write and the runs that read it, after the model's table was copied (database: %s)",
    async (at) => {
      const s = await setUp(`torn-${at ?? "shared"}`, at);
      const wait = await holdAt(s, "bbb");
      const going = clone(s);
      await wait.reached();
      // Each model says "nothing changed" before this and after it, and the copy has no "four" in `adds`.
      await order(s.alice, s.ws, "four");
      await runSource(s);
      await wait.goOn();
      const copy = await going;
      expect((await held(a, s.id, copy)).adds).toEqual(THREE);
      expect((await statuses(s.alice, s, copy)).adds).toMatchObject({
        inputsChanged: true,
        heldSinceCopy: true,
      });
      expect(await reportOf(copy)).toMatchObject({ heldModels: ["adds"] });
      await resume(a, copy);
      expect(await step(a)).toBe(2);
      expect(await held(a, s.id, copy)).toEqual({ adds: THREE, merges: FOUR, replaces: FOUR });
      await pause(a, copy);
    },
  );

  test("a row read by a run, and one that no run read, while the tables are copied", async () => {
    const s = await setUp("torn-twice");
    await order(s.alice, s.ws, "four");
    const [first, last] = [await holdAt(s, "aaa"), await holdAt(s, "zzz")];
    const going = clone(s);
    await first.reached();
    await runSource(s);
    await first.goOn();
    await last.reached();
    // Each model is behind before and after: what it is behind with is not the same.
    await order(s.alice, s.ws, "five");
    await last.goOn();
    const copy = await going;
    const { adds } = await held(a, s.id, copy);
    expect(adds).toContain("four");
    await resume(a, copy);
    expect(await step(a)).toBe(2);
    expect((await held(a, s.id, copy)).adds).toEqual(adds);
    await pause(a, copy);
  });

  test("a held model whose run fails is held in a copy of the copy, and a good run ends it", async () => {
    const s = await setUp("held-failed");
    await order(s.alice, s.ws, "four");
    await running(s);
    const copy = await clone(s);
    await stopped(s);
    const at = `/tenants/${s.id}/workspaces/${copy}`;
    await resume(a, copy);
    expect(await step(a)).toBe(2);
    const run = fine(await s.alice.post(`${at}/models/run`, { model: "adds" })).pipelineRun.id;
    await drain(a);
    // The run failed, for a reason of the SELECT's, after it had taken the counts of its inputs.
    await a.db
      .updateTable("model_run")
      .set({ status: "failed", error: JSON.stringify({ code: "sql", message: "No." }) })
      .where("pipeline_run_id", "=", run)
      .execute();
    expect((await statuses(s.alice, s, copy)).adds.heldSinceCopy).toBe(true);
    expect(await step(a)).toBe(0);
    await pause(a, copy);
    const again = await clone({ ...s, w: copy, ws: at }, "copy-two");
    expect((await statuses(s.alice, s, again)).adds.heldSinceCopy).toBe(true);
    await resume(a, again);
    expect(await step(a)).toBe(0);
    await pause(a, again);
    // What it replaces is said before it starts: only the rows of a model that adds rows are lost.
    const check = async (body: Record<string, unknown>) =>
      fine(await s.alice.post(`${at}/models/run`, { ...body, check: true })).plan.models[0];
    // Three came with the copy, and the run above had saved four more: "failed" is only its record.
    expect((await check({ model: "adds", full: true })).rowsReplaced).toBe(7);
    expect((await check({ model: "adds" })).rowsReplaced).toBeNull();
    expect((await check({ model: "merges", full: true })).rowsReplaced).toBeNull();
    fine(await s.alice.post(`${at}/models/run`, { model: "adds", full: true }));
    await drain(a);
    // A full refresh gives each row once, also those of which it was not known.
    expect((await held(a, s.id, copy)).adds).toEqual(FOUR);
    expect((await statuses(s.alice, s, copy)).adds.heldSinceCopy).toBe(false);
  });

  test("a model with no rows yet does not wait: nothing can be there twice", async () => {
    const s = await setUp("no-rows");
    const { owner } = await a.kernel.data.forTenant(s.id);
    const { loadCatalog, workspaceSchema } = await import("./kernel/data/apply.js");
    const table = (await loadCatalog(owner, s.w)).find((one) => one.name === "adds");
    await sql`delete from ${sql.id(workspaceSchema(s.w), table?.physicalName as string)}`.execute(
      owner,
    );
    await a.db.deleteFrom("model_run").where("workspace_id", "=", s.w).execute();
    const wait = await holdAt(s, "bbb");
    const going = clone(s);
    await wait.reached();
    await order(s.alice, s.ws, "four");
    await wait.goOn();
    const copy = await going;
    expect(await reportOf(copy)).toMatchObject({ heldModels: [] });
    await resume(a, copy);
    expect(await step(a)).toBe(3);
    expect((await held(a, s.id, copy)).adds).toEqual(FOUR);
    await pause(a, copy);
  });
});

test("a run that saves its rows between the two snapshots of an export is not known", async () => {
  const s = await setUp("two-snapshots", "own");
  await order(s.alice, s.ws, "four");
  const { owner } = await a.kernel.data.forTenant(s.id);
  const start = owner.startTransaction.bind(owner);
  let ran = false;
  // The snapshot of the platform database is taken, and that of the tenant's own is not yet.
  const spy = vi.spyOn(owner, "startTransaction").mockImplementation(() => {
    const builder = start();
    if (ran) return builder;
    ran = true;
    const level = builder.setIsolationLevel.bind(builder);
    builder.setIsolationLevel = (asked) => {
      const next = level(asked);
      const mode = next.setAccessMode.bind(next);
      next.setAccessMode = (access) => {
        const last = mode(access);
        const execute = last.execute.bind(last);
        last.execute = async () => {
          await runSource(s);
          return execute();
        };
        return last;
      };
      return next;
    };
    return builder;
  });
  const bytes = await exported(s, false);
  spy.mockRestore();
  expect(ran).toBe(true);
  const report = await arrive(b, bytes);
  expect(report.heldModels).toEqual([{ workspace: "dev", model: "adds" }]);
  const { adds } = await held(b, s.id, s.w);
  expect(adds).toContain("four");
  await resume(b, s.w);
  expect(await step(b)).toBe(2);
  expect((await held(b, s.id, s.w)).adds).toEqual(adds);
});

test("a model whose runs are older than the tenant keeps does not run again", async () => {
  const s = await setUp("old");
  const long = new Date(Date.now() - 4000 * 86_400_000);
  // One more of the same age, which nothing needs: it is deleted.
  fine(await s.alice.post(`${s.ws}/models/run`, { model: "merges" }));
  await drain(a);
  const runs = () =>
    a.db
      .selectFrom("pipeline_run")
      .select("id")
      .where("workspace_id", "=", s.w)
      .orderBy("id")
      .execute();
  const before = await runs();
  for (const table of ["pipeline_run", "model_run"] as const) {
    await sql`update ${sql.table(table)} set finished_at = finished_at - (now() - ${long}::timestamptz)
      where workspace_id = ${s.w}`.execute(a.db);
  }
  await pruneOnce(a.kernel);
  const after = await runs();
  expect(after.length).toBe(before.length - 1);
  await resume(a, s.w);
  expect(await step(a)).toBe(0);
  expect(await held(a, s.id, s.w)).toEqual(each(THREE));
  await pause(a, s.w);
});

test("an input renamed before a copy is made, and again in the copy, starts nothing (#1335)", async () => {
  const s = await setUp("renamed");
  await deploy(s.alice, s.ws, undefined, "sales");
  const copy = await clone(s);
  await arrive(b, await exported(s));
  const alice = await aliceOn(b, s);
  for (const [t, who, w] of [
    [a, s.alice, s.w],
    [a, s.alice, copy],
    [b, alice, s.w],
  ] as const) {
    const ws = `/tenants/${s.id}/workspaces/${w}`;
    await resume(t, w);
    expect(await step(t)).toBe(0);
    await deploy(who, ws, undefined, "deals");
    expect(await step(t)).toBe(0);
    expect(await held(t, s.id, w)).toEqual(each(THREE));
    fine(await who.post(`${ws}/rows/deals`, { rows: [{ ref: "four" }] }));
    expect(await step(t)).toBe(3);
    await pause(t, w);
  }
});

test("a model deleted and made again waits in a copy too, also after a new change (#1340)", async () => {
  const s = await setUp("again");
  await deploy(s.alice, s.ws, null);
  await deploy(s.alice, s.ws);
  const copy = await clone(s);
  await arrive(b, await exported(s));
  const alice = await aliceOn(b, s);
  for (const [t, who, w] of [
    [a, s.alice, copy],
    [b, alice, s.w],
  ] as const) {
    await resume(t, w);
    expect(await step(t)).toBe(0);
    expect((await statuses(who, s, w)).adds.heldForRows).toBe(true);
    await order(who, `/tenants/${s.id}/workspaces/${w}`, "four");
    expect(await step(t)).toBe(2);
    expect((await held(t, s.id, w)).adds).toEqual(THREE);
    await pause(t, w);
  }
});

/** An order written past the API, for a tenant whose people cannot sign in here. */
async function addOrder(owner: Any, w: string, ref: string) {
  const { loadCatalog, workspaceSchema } = await import("./kernel/data/apply.js");
  const table = (await loadCatalog(owner, w)).find((one) => one.name === "orders");
  const column = table?.columns.find((one) => one.name === "ref")?.physicalName as string;
  await sql`insert into ${sql.id(workspaceSchema(w), table?.physicalName as string)}
    (id, ${sql.id(column)}) values (gen_random_uuid(), ${ref})`.execute(owner);
}

describe("copies older than the records of what was read", () => {
  /** Leaves an instance as the version before did, and does what the migration does with it. */
  async function update(t: TestApp) {
    const file = new URL("../../../packages/db/migrations/0149_model_copied.sql", import.meta.url);
    const fill = /insert into model_copied[^;]+;/.exec(await readFile(file, "utf8"))?.[0] as string;
    // The copies of the tests above lose their records too, so they are still from here on.
    await t.db.updateTable("workspace").set({ triggers_paused: true }).execute();
    await t.db.deleteFrom("model_copied").execute();
    await sql.raw(fill).execute(t.db);
  }

  test("a clone: the append model waits, and starts for the next change", async () => {
    const s = await setUp("older-clone");
    const copy = await clone(s);
    const used = await clone(s, "used");
    fine(await s.alice.post(`/tenants/${s.id}/workspaces/${used}/models/run`, { model: "adds" }));
    await drain(a);
    await update(a);
    const waits = () => statuses(s.alice, s, copy);
    expect((await waits()).adds).toMatchObject({ inputsChanged: true, heldSinceCopy: true });
    await resume(a, copy);
    // The two others run once more, as they did in that version: they write the same rows.
    expect(await step(a)).toBe(2);
    expect((await held(a, s.id, copy)).adds).toEqual(THREE);
    expect((await waits()).adds.heldSinceCopy).toBe(true);
    // The one that had a good run of its own does not wait.
    expect((await statuses(s.alice, s, used)).adds.heldSinceCopy).toBe(false);
    await order(s.alice, `/tenants/${s.id}/workspaces/${copy}`, "four");
    expect(await step(a)).toBe(3);
    await pause(a, copy);
  });

  test("which good runs count as since the copy: by when they started, with room for clocks", async () => {
    const s = await setUp("older-clocks");
    const copy = await clone(s);
    fine(await s.alice.post(`/tenants/${s.id}/workspaces/${copy}/models/run`, { model: "adds" }));
    await drain(a);
    const { finished_at: at } = await a.db
      .selectFrom("workspace_clone")
      .select("finished_at")
      .where("workspace_id", "=", copy)
      .executeTakeFirstOrThrow();
    const minutes = (n: number) => new Date((at as Date).getTime() + n * 60_000);
    /** Whether the migration marks the model, when its only good run was made and ran at these minutes. */
    const marked = async (created: number, started: number, ended: number) => {
      const time = minutes(created).getTime().toString(16).padStart(12, "0");
      const { rows } = await sql<{ resource_id: string }>`
        update model_run set started_at = ${minutes(started)}, finished_at = ${minutes(ended)},
          id = (${time} || substr(replace(id::text, '-', ''), 13))::uuid
        where workspace_id = ${copy} returning resource_id`.execute(a.db);
      expect(rows).toHaveLength(1);
      await update(a);
      const found = await a.db
        .selectFrom("model_copied")
        .select("resource_id")
        .where("resource_id", "=", rows[0]?.resource_id as string)
        .execute();
      return found.length === 1;
    };
    expect(await marked(30, 30, 31)).toBe(false);
    // Made by a replica whose clock is some minutes slow.
    expect(await marked(-5, 11, 12)).toBe(false);
    // Too near to the copy to be sure of the clocks.
    expect(await marked(5, 5, 6)).toBe(true);
    // Made and started before the copy was whole, and ended after it.
    expect(await marked(-60, -30, 60)).toBe(true);
    // Made more than a day before: not looked for, so the model waits.
    expect(await marked(-3 * 24 * 60, 30, 31)).toBe(true);
    // The clone's end was written by a slow clock: its models seem to be newer than the clone.
    await a.db
      .updateTable("workspace_clone")
      .set({ finished_at: minutes(-5) })
      .where("workspace_id", "=", copy)
      .execute();
    expect(await marked(-8, -8, -7)).toBe(true);
  });

  test("while its database does not answer, the model waits and the log says so once", async () => {
    const s = await setUp("older-away");
    const copy = await clone(s);
    await update(a);
    const open = async () =>
      (
        await a.db
          .selectFrom("model_copied")
          .select("resource_id")
          .where("workspace_id", "=", copy)
          .where("unknown", "is", null)
          .execute()
      ).length;
    const waiting = await open();
    expect(waiting).toBeGreaterThan(0);
    const said = vi.spyOn(a.kernel.log, "error");
    const lines = () =>
      said.mock.calls.filter(
        ([of, words]) =>
          words === "a copy's counts were not taken" && (of as Any).workspace === copy,
      ).length;
    const forTenant = a.kernel.data.forTenant.bind(a.kernel.data);
    const away = () =>
      vi.spyOn(a.kernel.data, "forTenant").mockImplementation(async (id, ...rest) => {
        if (id === s.id) throw new Error("connect ECONNREFUSED");
        return forTenant(id, ...rest);
      });
    try {
      let gone = away();
      for (let i = 0; i < 3; i += 1) await startChangedModels(a.kernel);
      expect(lines()).toBe(1);
      expect(await open()).toBe(waiting);
      gone.mockRestore();
      await startChangedModels(a.kernel);
      expect(await open()).toBe(0);
      // It answered, so the next time that it does not is said again.
      await update(a);
      gone = away();
      for (let i = 0; i < 3; i += 1) await startChangedModels(a.kernel);
      expect(lines()).toBe(2);
      gone.mockRestore();
      await startChangedModels(a.kernel);
    } finally {
      vi.restoreAllMocks();
    }
  });

  test("an imported tenant: one workspace had a good run since, and the other had none", async () => {
    const s = await setUp("older-import");
    const used = await clone(s, "used");
    // With its history: the good runs it brings are the original's, and end nothing here.
    await arrive(b, await exported(s));
    const alice = await aliceOn(b, s);
    fine(await alice.post(`/tenants/${s.id}/workspaces/${used}/models/run`, { model: "adds" }));
    await drain(b);
    await update(b);
    expect((await statuses(alice, s, used)).adds.heldSinceCopy).toBe(false);
    expect((await statuses(alice, s)).adds.heldSinceCopy).toBe(true);
    await resume(b, s.w);
    expect(await step(b)).toBe(2);
    expect((await held(b, s.id, s.w)).adds).toEqual(THREE);
  });
});
