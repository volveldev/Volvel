import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { foldAllChanges } from "./kernel/data/marks.js";
import {
  advancePipelineRun,
  runModelJobs,
  settleModelJobs,
  startChangedModels,
} from "./kernel/pipelines.js";
import { modelRunner } from "./kernel/tools/run-models.js";
import type { Caller } from "./kernel/tools/workspace-tools.js";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/**
 * A model with the trigger `inputs` whose input is renamed. The rows are the ones that its last run
 * read, so the rename starts no run: an append model would add every row a second time.
 */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
let t: TestApp;
let alice: Client;
let tenant: string;
let made = 0;

const fine = (r: Any) => {
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};
beforeAll(async () => {
  t = await startTestApp();
  const one = await tenantWith(t, "renamed-inputs", ["alice"]);
  tenant = one.id;
  alice = one.clients.alice as Client;
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

type Kind = "table" | "model";
const manifest = (kind: string, path: string, key: string, body: object): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  key,
  ownership: "code",
  body: body as Record<string, unknown>,
});
/** The input at a path, a table or a model, and the two models that read it. */
function parts(kind: Kind, input: string, options: { key?: string; renamedFrom?: string } = {}) {
  const from = options.renamedFrom ? { renamedFrom: options.renamedFrom } : {};
  const key = options.key ?? input;
  const reads = (path: string, more: object) =>
    manifest("model", path, path, {
      sql: `select ref from ${input.includes("/") ? `"${input}"` : input}`,
      triggers: [{ type: "inputs", quietSeconds: 0 }],
      ...more,
    });
  const columns = { ref: { type: "text" } };
  return [
    ...(kind === "table"
      ? [manifest("table", input, key, { columns, ...from })]
      : [
          manifest("table", "source", "source", { columns }),
          manifest("model", input, key, { sql: "select ref from source", ...from }),
        ]),
    reads("adds", { writeMode: "append" }),
    reads("merges", { writeMode: "merge", mergeKey: ["ref"] }),
  ];
}
async function deploy(ws: string, manifests: BundleManifest[], allowDelete: string[] = []) {
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.13.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "",
  };
  const stored = fine(
    await alice.post(`${ws}/bundles`, { ...unsigned, digest: bundleDigest(unsigned) }),
  );
  fine(await alice.post(`${ws}/deployments`, { bundleId: stored.id, allowDelete }));
}
async function drain() {
  for (let i = 0; i < 30; i += 1) {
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
async function step() {
  await foldAllChanges(t.kernel);
  const started = await startChangedModels(t.kernel, new Date(Date.now() + 3_600_000));
  await drain();
  return started;
}
const counts = async (ws: string) => {
  const of = async (path: string) => fine(await alice.get(`${ws}/rows/${path}`)).items.length;
  return { adds: await of("adds"), merges: await of("merges") };
};
/** A workspace whose two models have read three rows of their input, and are up to date. */
async function setUp(kind: Kind, input: string) {
  await t.db.updateTable("workspace").set({ triggers_paused: true }).execute();
  made += 1;
  const w = fine(
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: `w${made}`,
      name: `W${made}`,
      type: "dev",
      triggersPaused: false,
    }),
  ).id as string;
  const ws = `/tenants/${tenant}/workspaces/${w}`;
  await deploy(ws, parts(kind, input));
  const table = kind === "table" ? input : "source";
  fine(
    await alice.post(`${ws}/rows/${table}`, { rows: [{ ref: "1" }, { ref: "2" }, { ref: "3" }] }),
  );
  if (kind === "model") {
    fine(await alice.post(`${ws}/models/run`, { model: input }));
    await drain();
  }
  await step();
  expect(await step()).toBe(0);
  expect(await counts(ws)).toEqual({ adds: 3, merges: 3 });
  return { w, ws, table };
}

/** What the next step starts, and how many rows each model's table then has. */
const after = async (ws: string) => ({ started: await step(), ...(await counts(ws)) });
const STILL = { started: 0, adds: 3, merges: 3 };
const add = async (ws: string, table: string, ...refs: string[]) =>
  fine(await alice.post(`${ws}/rows/${table}`, { rows: refs.map((ref) => ({ ref })) }));
/** Leaves the runs of a workspace as the version before did: with names only. */
const older = (w: string) =>
  t.db.updateTable("model_run").set({ table_marks: null }).where("workspace_id", "=", w).execute();
/** Moves all that was written in a workspace, and then its runs, so many minutes back. */
async function aged(w: string, written: number, ran: number) {
  await foldAllChanges(t.kernel);
  await sql`update data_mark set changed_at = changed_at - make_interval(mins => ${written})
    where table_id in (select id from data_table where workspace_id = ${w})`.execute(t.db);
  await sql`update model_run set started_at = started_at - make_interval(mins => ${ran}),
    finished_at = finished_at - make_interval(mins => ${ran}) where workspace_id = ${w}`.execute(
    t.db,
  );
}
const statusOf = async (ws: string, path: string) =>
  fine(await alice.get(`${ws}/models/status`)).models.find((one: Any) => one.path === path);
const draft = async (ws: string, one: BundleManifest, path = one.path) =>
  fine(
    await alice.put(`${ws}/drafts/${one.path}`, {
      kind: one.kind,
      schemaVersion: 1,
      body: one.body,
      ...(path === one.path ? {} : { path }),
    }),
  );

for (const kind of ["table", "model"] as const)
  describe(`an input that is a ${kind}`, () => {
    test("renamed by a deploy, by its key", async () => {
      const { ws } = await setUp(kind, "orders");
      await deploy(ws, parts(kind, "sales", { key: "orders" }));
      expect(await after(ws)).toEqual(STILL);
    });

    test("renamed by a deploy, with renamedFrom", async () => {
      const { ws } = await setUp(kind, "orders");
      await deploy(ws, parts(kind, "sales", { renamedFrom: "orders" }));
      expect(await after(ws)).toEqual(STILL);
    });

    test("renamed in the console", async () => {
      const { ws } = await setUp(kind, "orders");
      const was = parts(kind, "orders").find((one) => one.path === "orders") as BundleManifest;
      await draft(ws, was, "sales");
      for (const one of parts(kind, "sales").filter((one) => ["adds", "merges"].includes(one.path)))
        await draft(ws, one);
      fine(await alice.post(`${ws}/changes/deploy`, {}));
      expect(await after(ws)).toEqual(STILL);
    });

    test("moved with its folder, by a deploy and in the console", async () => {
      const { ws } = await setUp(kind, "shop/orders");
      await deploy(ws, parts(kind, "store/orders", { key: "shop/orders" }));
      expect(await after(ws)).toEqual(STILL);
      fine(await alice.post(`${ws}/drafts/batch`, { move: { from: "store", to: "hall" } }));
      fine(await alice.post(`${ws}/changes/deploy`, {}));
      expect(await after(ws)).toEqual(STILL);
    });

    test("renamed, and then back to its old name", async () => {
      const { ws } = await setUp(kind, "orders");
      await deploy(ws, parts(kind, "sales", { key: "orders" }));
      expect(await after(ws)).toEqual(STILL);
      await deploy(ws, parts(kind, "orders"));
      expect(await after(ws)).toEqual(STILL);
    });

    test("renamed before the upgrade and again after it", async () => {
      const { w, ws } = await setUp(kind, "orders");
      await deploy(ws, parts(kind, "sales", { key: "orders" }));
      await older(w);
      expect(await after(ws)).toEqual(STILL);
      await deploy(ws, parts(kind, "deals", { key: "orders" }));
      expect(await after(ws)).toEqual(STILL);
      await deploy(ws, parts(kind, "orders"));
      expect(await after(ws)).toEqual(STILL);
      expect((await statusOf(ws, "adds")).inputsChanged).toBe(false);
    });
  });

test("rows written just before a rename, and after it, start one run each time", async () => {
  const { ws } = await setUp("table", "orders");
  await add(ws, "orders", "4");
  await deploy(ws, parts("table", "sales", { key: "orders" }));
  // The append model's SELECT gives all four rows, and a run adds what it gives.
  expect(await after(ws)).toEqual({ started: 2, adds: 7, merges: 4 });
  expect(await step()).toBe(0);
  await add(ws, "sales", "5");
  expect(await after(ws)).toEqual({ started: 2, adds: 12, merges: 5 });
  expect(await step()).toBe(0);
});

test("a new table at the old name is another table: its rows are new, whatever their count", async () => {
  const { ws } = await setUp("table", "orders");
  const [orders, ...models] = parts("table", "orders");
  const moved = { ...(orders as BundleManifest), path: "archive" };
  await deploy(ws, [moved, { ...(orders as BundleManifest), key: "orders-2" }, ...models]);
  expect(await after(ws)).toEqual(STILL);
  // One write, as the old table had: by its name and its count it looks the same.
  await add(ws, "orders", "8", "9");
  expect(await after(ws)).toEqual({ started: 2, adds: 5, merges: 5 });
});

test("a table deleted and then made again at its name is the same table, with its rows", async () => {
  const { ws } = await setUp("table", "orders");
  const all = parts("table", "orders");
  const id = async () => fine(await alice.get(`${ws}/tables/orders`)).id;
  const first = await id();
  // Nothing in `other`: the models read it while `orders` is gone.
  await deploy(ws, parts("table", "other"), ["orders"]);
  expect(await after(ws)).toEqual(STILL);
  await deploy(
    ws,
    all.map((one) => (one.path === "orders" ? { ...one, key: "orders-2" } : one)),
  );
  expect(await id()).toBe(first);
  expect(await after(ws)).toEqual(STILL);
  await add(ws, "orders", "8", "9");
  expect(await after(ws)).toEqual({ started: 2, adds: 8, merges: 5 });
});

test("a run from before the upgrade, and a new table at a name that another had", async () => {
  const { w, ws } = await setUp("table", "orders");
  const [orders, ...models] = parts("table", "orders");
  await older(w);
  await deploy(ws, [
    { ...(orders as BundleManifest), path: "archive" },
    { ...(orders as BundleManifest), key: "orders-2" },
    ...models,
  ]);
  await add(ws, "orders", "8", "9");
  // The name and the count are those that the run had of the other table. That is not a match.
  expect(await after(ws)).toEqual({ started: 1, adds: 3, merges: 5 });
  expect(await statusOf(ws, "adds")).toMatchObject({ inputsChanged: true, heldAfterRename: true });
});

describe("two tables that swap their names in one deploy", () => {
  const table = (path: string, key: string) =>
    manifest("table", path, key, { columns: { ref: { type: "text" } } });
  const both = [
    ["adds", { writeMode: "append" }],
    ["merges", { writeMode: "merge", mergeKey: ["ref"] }],
  ].map(([path, more]) =>
    manifest("model", path as string, path as string, {
      sql: "select ref from orders union all select ref from refunds",
      triggers: [{ type: "inputs", quietSeconds: 0 }],
      ...(more as object),
    }),
  );
  /** Two inputs with a different number of writes, both read; then what `before` does; then the swap. */
  async function swapped(before: (w: string) => Promise<unknown> = async () => undefined) {
    const { w, ws } = await setUp("table", "orders");
    await deploy(ws, [table("orders", "orders"), table("refunds", "refunds"), ...both]);
    await add(ws, "refunds", "6");
    await add(ws, "refunds", "7");
    await step();
    const had = await counts(ws);
    expect(await after(ws)).toEqual({ started: 0, ...had });
    await before(w);
    await deploy(ws, [table("refunds", "orders"), table("orders", "refunds"), ...both]);
    return { ws, had };
  }

  test("starts nothing", async () => {
    const { ws, had } = await swapped();
    expect(await after(ws)).toEqual({ started: 0, ...had });
    expect(await statusOf(ws, "adds")).toMatchObject({
      inputsChanged: false,
      heldAfterRename: false,
    });
  });

  test("a run from before the upgrade: well after the last write, it read all", async () => {
    const { ws, had } = await swapped(async (w) => {
      await older(w);
      await aged(w, 90, 60);
    });
    expect(await after(ws)).toEqual({ started: 0, ...had });
    expect(await statusOf(ws, "adds")).toMatchObject({
      inputsChanged: false,
      heldAfterRename: false,
    });
    // What is written now is new.
    await add(ws, "orders", "8");
    expect(await after(ws)).toEqual({ started: 2, adds: had.adds + 6, merges: had.merges + 1 });
  });

  test("a run from before the upgrade, near the last write: only the append model waits, and says so", async () => {
    const { ws, had } = await swapped(async (w) => {
      await older(w);
      await aged(w, 60, 60);
    });
    expect(await after(ws)).toEqual({ started: 1, ...had });
    expect(await statusOf(ws, "adds")).toMatchObject({
      inputsChanged: true,
      heldAfterRename: true,
    });
    expect(await statusOf(ws, "merges")).toMatchObject({ heldAfterRename: false });
    const page = fine(await alice.get(`${ws}/tables/adds`));
    expect(page.model.heldAfterRename).toBe(true);
    await add(ws, "orders", "8");
    expect(await after(ws)).toEqual({ started: 2, adds: had.adds + 6, merges: had.merges + 1 });
    expect((await statusOf(ws, "adds")).heldAfterRename).toBe(false);
  });
});

test.each([
  ["11 minutes before the run", 11, 0, 0, false],
  ["9 minutes before it", 9, 0, 0, true],
  ["9 minutes after it", 0, 9, 0, true],
  ["11 minutes after it", 0, 11, 1, false],
])(
  "with names alone and no sure match, a last write %s",
  async (_when, before, later, starts, held) => {
    const { w, ws } = await setUp("table", "orders");
    const [orders, ...models] = parts("table", "orders");
    // Two tables have had the name `orders`: no match is sure.
    await deploy(ws, [
      { ...(orders as BundleManifest), path: "sales" },
      { ...(orders as BundleManifest), key: "orders-2" },
      ...parts("table", "sales").slice(1),
    ]);
    expect(models).toHaveLength(2);
    await older(w);
    // Each lies in the past: the run an hour ago, and the write so long before or after it.
    await sql`update model_run set started_at = now() - interval '1 hour' where workspace_id = ${w}`.execute(
      t.db,
    );
    await foldAllChanges(t.kernel);
    await sql`update data_mark set changed_at = now() - interval '1 hour' + make_interval(mins => ${later - before})
    where table_id in (select id from data_table where workspace_id = ${w})`.execute(t.db);
    await t.db
      .deleteFrom("trigger_state")
      .where("workspace_id", "=", w)
      .where(
        "resource_id",
        "in",
        t.db
          .selectFrom("resource")
          .select("id")
          .where("workspace_id", "=", w)
          .where("path", "=", "merges"),
      )
      .execute();
    expect(await step()).toBe(starts);
    expect((await statusOf(ws, "adds")).heldAfterRename).toBe(held);
  },
);

describe("a deploy while the trigger looks at what changed", () => {
  const table = (path: string, key: string) =>
    manifest("table", path, key, { columns: { ref: { type: "text" } } });
  const reader = (input: string) =>
    manifest("model", "one", "one", {
      sql: `select ref from ${input}`,
      writeMode: "append",
      triggers: [{ type: "inputs", quietSeconds: 0 }],
    });
  const later = () => new Date(Date.now() + 3_600_000);
  const rows = async (ws: string) => fine(await alice.get(`${ws}/rows/one`)).items.length;
  /** A model that has read `orders`, written once, beside `refunds`, written twice. */
  async function made() {
    const { w, ws } = await setUp("table", "orders");
    await deploy(
      ws,
      [table("orders", "orders"), table("refunds", "refunds"), reader("orders")],
      ["adds", "merges"],
    );
    await add(ws, "refunds", "6");
    await add(ws, "refunds", "7");
    await step();
    expect(await rows(ws)).toBe(3);
    return { w, ws };
  }

  test("two names that swap between its two reads start nothing, and a later row does", async () => {
    const { ws } = await made();
    await foldAllChanges(t.kernel);
    // The models are read, and then the tables: the deploy ends between the two.
    let swaps = 0;
    const data = Object.create(t.kernel.data, {
      forTenant: {
        value: async (id: string) => {
          swaps += 1;
          if (swaps === 1)
            await deploy(ws, [
              table("refunds", "orders"),
              table("orders", "refunds"),
              reader("refunds"),
            ]);
          return t.kernel.data.forTenant(id);
        },
      },
    });
    const kernel = Object.create(t.kernel, { data: { value: data } }) as typeof t.kernel;
    expect(await startChangedModels(kernel, later())).toBe(0);
    expect(swaps).toBeGreaterThan(0);
    await drain();
    expect(await step()).toBe(0);
    expect(await rows(ws)).toBe(3);
    await add(ws, "refunds", "4");
    expect(await step()).toBe(1);
    expect(await rows(ws)).toBe(7);
  });

  test("a change is started after the deploy that goes on, not lost", async () => {
    const { w, ws } = await made();
    await add(ws, "orders", "4");
    // A deploy holds this row until its end.
    const going = await t.db.startTransaction().execute();
    try {
      await sql`select 1 from workspace where id = ${w} for update`.execute(going);
      expect(await step()).toBe(0);
      expect(await rows(ws)).toBe(3);
    } finally {
      await going.rollback().execute();
    }
    expect(await step()).toBe(1);
    expect(await rows(ws)).toBe(7);
  });
});

test("a run that was going during the rename has read what it read", async () => {
  const { w, ws } = await setUp("table", "orders");
  // The run waits here: it has marked its inputs, and has not written its rows.
  await sql`create function hold_run() returns trigger language plpgsql as $$ begin
    perform pg_advisory_xact_lock_shared(1335); return new; end $$`.execute(t.db);
  await sql`create trigger hold_run before update on model_run for each row
    when (new.backend_pid is not null and old.backend_pid is null) execute function hold_run()`.execute(
    t.db,
  );
  const lock = await t.db.startTransaction().execute();
  try {
    await sql`select pg_advisory_xact_lock(1335)`.execute(lock);
    await add(ws, "orders", "4");
    await foldAllChanges(t.kernel);
    expect(await startChangedModels(t.kernel, new Date(Date.now() + 3_600_000))).toBe(2);
    await runModelJobs(t.kernel);
    await vi.waitFor(async () => {
      const waits = await sql`select 1 from pg_locks where locktype = 'advisory' and objid = 1335
        and not granted`.execute(t.db);
      expect(waits.rows).toHaveLength(2);
    });
    await deploy(ws, parts("table", "sales", { key: "orders" }));
    await lock.commit().execute();
    await drain();
  } finally {
    if (!lock.isCommitted) await lock.rollback().execute();
    await sql`drop trigger hold_run on model_run`.execute(t.db);
    await sql`drop function hold_run()`.execute(t.db);
  }
  const ran = await t.db
    .selectFrom("model_run")
    .select(["status", "error"])
    .where("workspace_id", "=", w)
    .orderBy("id", "desc")
    .limit(2)
    .execute();
  expect(ran.map((one) => one.status)).toEqual(["succeeded", "succeeded"]);
  expect(await after(ws)).toEqual({ started: 0, adds: 7, merges: 4 });
});

describe("a model deleted and made again at its path, whose table comes back with its rows (#1340)", () => {
  /** Two models with three rows each, deleted and made again. */
  async function again(kind: Kind = "table") {
    const made = await setUp(kind, "orders");
    const all = parts(kind, "orders");
    const rest = all.filter((one) => !["adds", "merges"].includes(one.path));
    await deploy(made.ws, rest, ["adds", "merges"]);
    await deploy(made.ws, all);
    return made;
  }

  test("only the model that adds rows waits, and says why, until a full refresh", async () => {
    const { ws } = await again();
    expect(await after(ws)).toEqual({ started: 1, adds: 3, merges: 3 });
    expect(await statusOf(ws, "adds")).toMatchObject({
      last: null,
      inputsChanged: true,
      heldForRows: true,
    });
    expect(fine(await alice.get(`${ws}/tables/adds`)).model.heldForRows).toBe(true);
    // A new row is no reason either: a run adds the old ones with it.
    await add(ws, "orders", "4");
    expect(await after(ws)).toEqual({ started: 1, adds: 3, merges: 4 });
    fine(await alice.post(`${ws}/models/run`, { model: "adds", full: true }));
    await drain();
    expect(await after(ws)).toEqual({ started: 0, adds: 4, merges: 4 });
    expect((await statusOf(ws, "adds")).heldForRows).toBe(false);
    await add(ws, "orders", "5");
    expect(await after(ws)).toEqual({ started: 2, adds: 9, merges: 5 });
  });

  test("a run of the model that it reads does not take it along; its own run does run", async () => {
    const { w, ws } = await again("model");
    await step();
    const start = { model: "orders", downstream: true };
    const { plan } = fine(await alice.post(`${ws}/models/run`, { ...start, check: true }));
    const skips = Object.fromEntries(plan.models.map((one: Any) => [one.path, one.skips]));
    expect(skips).toEqual({
      orders: null,
      merges: null,
      adds: expect.stringContaining("had rows before the model's first run"),
    });
    expect(plan.modelRuns).toBe(2);
    fine(await alice.post(`${ws}/models/run`, start));
    await drain();
    expect(await counts(ws)).toEqual({ adds: 3, merges: 3 });
    const said = await t.db
      .selectFrom("model_run")
      .select(["status", "error"])
      .where("workspace_id", "=", w)
      .where("model_path", "=", "adds")
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();
    expect(said).toMatchObject({ status: "skipped", error: { code: "table_has_rows" } });
    fine(await alice.post(`${ws}/models/run`, { model: "adds" }));
    await drain();
    expect((await counts(ws)).adds).toBe(6);
  });

  test("a first run on an empty table starts by itself", async () => {
    const { ws } = await setUp("table", "orders");
    const more = manifest("model", "later", "later", {
      sql: "select ref from orders",
      writeMode: "append",
      triggers: [{ type: "inputs", quietSeconds: 0 }],
    });
    await deploy(ws, [...parts("table", "orders"), more]);
    expect(await step()).toBe(1);
    expect(fine(await alice.get(`${ws}/rows/later`)).items).toHaveLength(3);
  });

  test("a backfill of a pipeline and what reads it says which model it leaves out", async () => {
    const { ws } = await setUp("table", "orders");
    const visits = manifest("table", "visits", "visits", {
      columns: { ref: { type: "text" }, day: { type: "date" } },
    });
    const days = manifest("model", "p/days", "p/days", {
      sql: "select ref, day from visits",
      writeMode: "merge",
      mergeKey: ["ref"],
      incremental: { by: "day" },
    });
    const log = manifest("model", "q/log", "q/log", {
      sql: 'select ref from "p/days"',
      writeMode: "append",
    });
    await deploy(ws, [visits, days, log], ["orders", "adds", "merges"]);
    fine(await alice.post(`${ws}/rows/visits`, { rows: [{ ref: "1", day: "2026-12-01" }] }));
    fine(await alice.post(`${ws}/models/run`, { model: "p/days", downstream: true }));
    await drain();
    await deploy(ws, [visits, days], ["q/log"]);
    await deploy(ws, [visits, days, log]);
    const range = { from: "2026-12-01", to: "2026-12-02", slice: "day" };
    for (const of of [{ pipeline: "p" }, { model: "p/days" }]) {
      const { plan } = fine(
        await alice.post(`${ws}/models/run`, { ...of, downstream: true, range, check: true }),
      );
      expect(plan.modelRuns).toBe(2);
      expect(plan.words).toContain("`q/log` does not run: the table had rows");
      expect(plan.words).toContain("2 model runs in all.");
      expect(plan.words).not.toContain("once, after the last slice");
    }

    // The assistant's card says it too, of a run and of a backfill.
    const id = ws.split("/").at(-1) as string;
    const caller = { allowed: async () => true } as unknown as Caller;
    const at = { id, tenantId: tenant, slug: "w" };
    const card = async (call: object) => {
      const runner = await modelRunner(t.kernel, caller, at, () => ({}));
      const made = await runner?.resolve("p/days", { downstream: true, ...call });
      return (made as Any).tool.describe({}).summary as string;
    };
    const alone = "Run the model `p/days`: it writes its table again. ";
    expect(await card({})).toMatch(new RegExp(`^${alone}\`q/log\` does not run: the table had`));
    expect(await card({ range })).toContain("2 model runs in all.");

    // A model that a pause holds is not counted and not said to run, by the same rule.
    fine(await alice.put(`${ws}/models/pauses/q`, {}));
    for (const of of [{ pipeline: "p" }, { model: "p/days" }]) {
      const { plan } = fine(
        await alice.post(`${ws}/models/run`, { ...of, downstream: true, range, check: true }),
      );
      expect(plan.modelRuns).toBe(2);
      expect(plan.words).toContain("A pause holds `q/log`, so the backfill skips it. 2 model runs");
    }
    expect(await card({})).toBe(`${alone}A pause holds \`q/log\`, so the run skips it.`);
  });
});
