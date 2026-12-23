import { setTimeout as sleep } from "node:timers/promises";
import { Database, newId, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { tellOfWaits } from "./kernel/code-models.js";
import { startBackground } from "./kernel/execution/background.js";
import { beatTask, sweepTasks } from "./kernel/execution/tasks.js";
import { seeWorker } from "./kernel/execution/workers.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, poolGone, startTestApp, type TestApp } from "./testing.js";

/**
 * An extract's run (#521, decisions 0016, 0018, 0019): the tenant's worker reads one table of a
 * data source in one snapshot and lands its rows; the platform writes them as a model's write.
 * The source is a Postgres of its own, as a client's would be.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let url: string;
let alice: Client;
let tenant: string;
let dev: string;
let workerToken: string;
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

/** The upper bound of a read: the moment it was asked for, today (decision 0034). */
const ASKED = expect.stringMatching(new RegExp(`^${new Date().toISOString().slice(0, 4)}-`));

const SOURCE = manifest("data_source", "old-records", { connector: "postgres" });
const extract = (more: Record<string, unknown> = {}) =>
  manifest("model", "old_records_reader", {
    extract: {
      source: "old-records",
      table: "visit",
      rename: { updated_at: "changed_at" },
      zones: { seen_at: "America/Los_Angeles" },
    },
    writeMode: "merge",
    mergeKey: ["visit_no"],
    incremental: { by: "changed_at", lookback: "1 hour" },
    tests: [{ type: "not_null", column: "visit_no" }],
    ...more,
  });
// A SQL model that reads the extract's table runs after it (decision 0014).
const READER = manifest("model", "visit_fees", {
  sql: "select visit_no, fee_amt from old_records_reader where fee_amt > 0",
});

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
  // A bundle stored before is answered as it was.
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  const answer = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
}

function startWorker() {
  worker = new Worker({ url, token: workerToken, claimWaitSeconds: 1 });
  working = worker.run();
}
async function stopWorker() {
  worker?.stop();
  await working;
  worker = undefined;
}

/** Runs the models step, as the background loop would, until the pipeline run has ended. */
async function ran(body: Record<string, unknown>): Promise<{ pipelineRun: Any; modelRuns: Any[] }> {
  const started = await alice.post(`${ws()}/models/run`, body);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const id = started.body.pipelineRun.id as string;
  for (let i = 0; i < 400; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const now = await alice.get(`${ws()}/pipeline-runs/${id}`);
    if (now.body.pipelineRun.finishedAt) return now.body;
    await sleep(100);
  }
  throw new Error("the pipeline run did not end");
}

const runOf = (detail: { modelRuns: Any[] }, path: string) =>
  detail.modelRuns.find((one) => one.path === path);

async function rowsOf(path: string): Promise<Any[]> {
  const page = await alice.get(`${ws()}/rows/${path}?limit=1000`);
  expect(page.status, JSON.stringify(page.body)).toBe(200);
  return (page.body.items as Any[]).sort((a, b) => a.visit_no - b.visit_no);
}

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

  // The client's own database, with a clinic's visits as an old system kept them.
  sourceDb = await createTestDatabase();
  source = new Database({ connectionString: sourceDb.connectionString });
  await sql`create table visit (visit_no int primary key, seen_at timestamp, fee_amt numeric(10,2), photo bytea, updated_at timestamptz not null)`.execute(
    there(),
  );
  await sql`insert into visit (visit_no, seen_at, fee_amt, updated_at)
    select n, timestamp '2019-03-01 10:45:00' + make_interval(days => n), n * 1.5, timestamptz '2026-01-01 00:00:00+00' + make_interval(mins => n)
    from generate_series(1, 300) as n`.execute(there());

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
  workerToken = (await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "reader" })).body
    .token;
  startWorker();
  await deploy([SOURCE, extract(), READER]);
}, 90_000);

afterAll(async () => {
  await stopWorker();
  await t.stop();
  await source.close();
  await sourceDb.drop();
});

describe("an extract's run on the worker", () => {
  test("its first run reads every row in one snapshot, then the rows past its watermark", async () => {
    const first = await ran({ model: "old_records_reader", downstream: true });
    expect(first.pipelineRun.status, JSON.stringify(first.modelRuns)).toBe("succeeded");
    const read = runOf(first, "old_records_reader");
    expect(read.rows).toMatchObject({ given: 300, inserted: 300, updated: 0, deleted: 0 });
    expect(read.snapshot).toEqual({
      source: "old-records",
      table: "visit",
      at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/),
      rows: 300,
    });
    // An empty table has no watermark: its first run reads every row.
    expect(read.window).toEqual({
      by: "changed_at",
      from: null,
      to: ASKED,
      watermark: "2026-01-01 05:00:00+00",
    });
    expect(read.tests).toEqual([expect.objectContaining({ passed: true })]);
    // The SQL model that reads its table ran after it.
    expect(runOf(first, "visit_fees").status).toBe("succeeded");
    expect(runOf(first, "visit_fees").rows.given).toBe(300);

    const rows = await rowsOf("old_records_reader");
    expect(rows).toHaveLength(300);
    // VetBase's wall time in Los Angeles, as the instant it was (decision 0018 §6).
    expect(rows[0]).toMatchObject({
      visit_no: 1,
      seen_at: "2019-03-02T18:45:00.000Z",
      fee_amt: 1.5,
      changed_at: "2026-01-01T00:01:00.000Z",
    });
    expect(rows[0]).not.toHaveProperty("photo");

    // A change, a new row, and a delete at the source.
    await sql`update visit set fee_amt = 99, updated_at = timestamptz '2026-01-02 00:00:00+00' where visit_no = 7`.execute(
      there(),
    );
    await sql`insert into visit (visit_no, seen_at, fee_amt, updated_at) values (301, '2026-01-01 08:00:00', 3, '2026-01-02 00:30:00+00')`.execute(
      there(),
    );
    await sql`delete from visit where visit_no = 2`.execute(there());

    const second = await ran({ model: "old_records_reader" });
    expect(second.pipelineRun.status, JSON.stringify(second.modelRuns)).toBe("succeeded");
    const next = runOf(second, "old_records_reader");
    // From the highest kept less the lookback, included, to the moment it was asked for:
    // the rows of the hour before 05:00 (240 to 300), the change and the new row.
    expect(next.window).toEqual({
      by: "changed_at",
      from: "2026-01-01 04:00:00+00",
      to: ASKED,
      watermark: "2026-01-02 00:30:00+00",
    });
    expect(next.snapshot.rows).toBe(63);
    // The key and the lookback it read with, kept on the run (#625).
    expect(next.reads).toEqual({
      key: ["visit_no"],
      by: "changed_at",
      lookback: "1 hour",
      partition: null,
    });
    expect(next.rows).toMatchObject({ given: 63, inserted: 1, updated: 1, deleted: 0 });
    // The source's page says the last copy from the runner's answer (#599): its read and window.
    const status = (await alice.get(`${ws()}/models/status?model=old_records_reader`)).body;
    expect(status.models[0].last).toMatchObject({
      id: next.id,
      snapshot: { source: "old-records", table: "visit", rows: 63 },
      window: next.window,
    });
    // The list of sources says the extract uses its source, not "nothing deployed uses it".
    const uses = (await alice.get(`${ws()}/references?kind=data_source&name=old-records`)).body;
    expect(uses.items).toContainEqual({
      target: { kind: "data_source", name: "old-records" },
      by: { kind: "model", path: "old_records_reader" },
      how: "copies its table visit",
    });
    const after = await rowsOf("old_records_reader");
    expect(after.find((row) => row.visit_no === 7)?.fee_amt).toBe(99);
    expect(after.find((row) => row.visit_no === 301)).toBeTruthy();
    // A delete at the source is not seen by an incremental read.
    expect(after.find((row) => row.visit_no === 2)).toBeTruthy();

    // A full refresh reads every row and replaces the table: the delete is seen.
    const full = await ran({ model: "old_records_reader", full: true });
    expect(full.pipelineRun.status, JSON.stringify(full.modelRuns)).toBe("succeeded");
    const fresh = runOf(full, "old_records_reader");
    expect(fresh.writeMode).toBe("replace");
    // A full refresh writes as a replace: it merged on no key.
    expect(fresh.reads).toMatchObject({ key: [], by: "changed_at" });
    expect(fresh.window.from).toBeNull();
    expect(fresh.rows).toMatchObject({ given: 300, inserted: 300, deleted: 301 });
    expect((await rowsOf("old_records_reader")).some((row) => row.visit_no === 2)).toBe(false);
  }, 60_000);

  test("a row dated in the future waits, and does not stop the reads after it (#1068)", async () => {
    await sql`create table booking (booking_no int primary key, starts timestamptz)`.execute(
      there(),
    );
    await sql`insert into booking values (1, now() - interval '1 hour'), (2, now() + interval '1 year'), (3, null)`.execute(
      there(),
    );
    const bookings = (mode: string) =>
      manifest("model", `bookings_${mode}`, {
        extract: { source: "old-records", table: "booking" },
        writeMode: mode,
        ...(mode === "merge" ? { mergeKey: ["booking_no"] } : {}),
        incremental: { by: "starts", lookback: "1 day" },
      });
    const paths = ["bookings_merge", "bookings_replace"];
    const held = async (path: string) =>
      ((await alice.get(`${ws()}/rows/${path}?limit=100`)).body.items as Any[])
        .map((row) => row.booking_no)
        .sort();
    try {
      await deploy([SOURCE, extract(), READER, bookings("merge"), bookings("replace")]);
      for (const path of paths) {
        // Every row is read; the one to come is not written, and the one with no time is.
        const first = runOf(await ran({ model: path }), path);
        expect(first.status, JSON.stringify(first.error)).toBe("succeeded");
        expect(first.snapshot.rows).toBe(3);
        expect(first.rows).toMatchObject({ given: 2, inserted: 2 });
        expect(await held(path)).toEqual([1, 3]);
      }
      await sql`insert into booking values (4, now() - interval '1 minute')`.execute(there());
      for (const path of paths) {
        // The worker is asked for no row past the start of the read.
        const next = runOf(await ran({ model: path }), path);
        expect(next.status, JSON.stringify(next.error)).toBe("succeeded");
        expect(next.snapshot.rows).toBe(2);
        expect(await held(path)).toEqual([1, 3, 4]);
        const full = runOf(await ran({ model: path, full: true }), path);
        expect(full.rows).toMatchObject({ given: 3 });
        expect(await held(path)).toEqual([1, 3, 4]);
      }
      // The reader's own highest value is that row a year ahead, after a window and after a
      // backfill too. The next read starts from the table's rows, so it skips nothing between.
      const today = new Date().toISOString().slice(0, 10);
      const soon = async (path: string) => {
        const next = runOf(await ran({ model: path }), path);
        expect(next.status, JSON.stringify(next.error)).toBe("succeeded");
        expect(Date.parse(next.window.from)).toBeLessThan(Date.now());
        expect(Date.parse(next.window.to)).toBeLessThanOrEqual(Date.now());
      };
      await sql`insert into booking values (5, now())`.execute(there());
      for (const path of paths) {
        await soon(path);
        expect(await held(path)).toEqual([1, 3, 4, 5]);
        const filled = await ran({ model: path, range: { from: today, to: today } });
        expect(filled.pipelineRun.status, JSON.stringify(filled.modelRuns)).toBe("succeeded");
      }
      await sql`insert into booking values (6, now())`.execute(there());
      for (const path of paths) {
        await soon(path);
        expect(await held(path)).toEqual([1, 3, 4, 5, 6]);
      }
    } finally {
      await deploy([SOURCE, extract(), READER]);
    }
  }, 90_000);

  test("a replace reads its window and replaces only that window", async () => {
    await deploy([SOURCE, extract({ writeMode: "replace", mergeKey: undefined }), READER]);
    const before = (await rowsOf("old_records_reader")).length;
    await sql`update visit set fee_amt = 5 where visit_no = 7`.execute(there());
    await sql`insert into visit (visit_no, seen_at, fee_amt, updated_at) values (302, '2026-01-01 09:00:00', 4, '2026-01-02 00:10:00+00')`.execute(
      there(),
    );
    const done = await ran({ model: "old_records_reader" });
    const one = runOf(done, "old_records_reader");
    expect(one.status, JSON.stringify(one.error)).toBe("succeeded");
    // From 2026-01-02 00:30 less an hour: visits 7, 301 and the new 302.
    expect(one.window.from).toBe("2026-01-01 23:30:00+00");
    expect(one.statement).toContain(">= $1::timestamp with time zone");
    expect(one.rows).toMatchObject({ given: 3, inserted: 3, deleted: 2 });
    const rows = await rowsOf("old_records_reader");
    expect(rows).toHaveLength(before + 1);
    expect(rows.filter((row) => row.visit_no === 7)).toEqual([
      expect.objectContaining({ fee_amt: 5 }),
    ]);
    await deploy([SOURCE, extract(), READER]);
  }, 60_000);

  test("a replace by window keeps the rows of the hour the clocks go back over (#1019)", async () => {
    // Madrid, 25 October 2026: 02:00 to 03:00 happens twice. The source keeps wall times. The
    // newest row less the lookback is 00:30Z, the first 02:30 of that night.
    await sql`create table booked (visit_no int primary key, at timestamp not null)`.execute(
      there(),
    );
    await sql`insert into booked values (1, '2026-10-25 01:30'), (2, '2026-10-25 02:10'),
      (3, '2026-10-25 02:50'), (4, '2026-10-26 01:30')`.execute(there());
    const BOOKED = manifest("model", "booked_copy", {
      extract: { source: "old-records", table: "booked", zones: { at: "Europe/Madrid" } },
      writeMode: "replace",
      incremental: { by: "at", lookback: "1 day" },
    });
    try {
      await deploy([SOURCE, extract(), READER, BOOKED]);
      // Nothing changes at the source between the runs.
      for (const _ of ["every row", "its window", "its window again"]) {
        const detail = await ran({ model: "booked_copy" });
        expect(detail.pipelineRun.status, JSON.stringify(detail.modelRuns)).toBe("succeeded");
        expect((await rowsOf("booked_copy")).map((row) => row.visit_no)).toEqual([1, 2, 3, 4]);
      }
    } finally {
      await deploy([SOURCE, extract(), READER]);
      await sql`drop table booked`.execute(there());
    }
  });

  test("the source's faults are said in its words, and the table keeps its rows", async () => {
    const before = (await rowsOf("old_records_reader")).length;
    await sql`alter table visit rename column fee_amt to fee`.execute(there());
    try {
      const gone = await ran({ model: "old_records_reader", downstream: true });
      const one = runOf(gone, "old_records_reader");
      expect(one.status).toBe("failed");
      expect(one.error.message).toBe(
        'The table visit of the data source "old-records", or one of its columns, is gone or changed since the last deploy. Deploy again to read its columns. Nothing was written: the table keeps the rows it had.',
      );
      expect(runOf(gone, "visit_fees").status).toBe("blocked");
    } finally {
      await sql`alter table visit rename column fee to fee_amt`.execute(there());
    }
    expect((await rowsOf("old_records_reader")).length).toBe(before);
  }, 60_000);

  test("a run reads the source as its deploy read it, and a deploy after a changed source reads it again (#606)", async () => {
    const before = await rowsOf("old_records_reader");
    const describeTasks = async () =>
      (
        await t.db
          .selectFrom("task")
          .select("id")
          .where("workspace_id", "=", dev)
          .where("kind", "=", "describe-source")
          .execute()
      ).length;
    const feeType = async () =>
      (
        (
          await t.db
            .selectFrom("data_source_description")
            .select("description")
            .where("workspace_id", "=", dev)
            .where("table_name", "=", "visit")
            .executeTakeFirstOrThrow()
        ).description as Any
      ).columns.find((column: Any) => column.name === "fee_amt").type;
    await sql`alter table visit alter column fee_amt type varchar(20) using fee_amt::text`.execute(
      there(),
    );
    try {
      // The extract editor's "Read the tables again" reads the retyped column. A whole schema is
      // read in parts (#607): the read has ended when the editor's `reading` has.
      const asked = await alice.post(`${ws()}/data-source-reads/old-records`, {});
      expect(asked.status, JSON.stringify(asked.body)).toBe(202);
      for (let i = 0; i < 100; i += 1) {
        const { reading } = (await alice.get(`${ws()}/data-source-reads/old-records`)).body;
        if (reading === null) break;
        expect(reading.status).not.toBe("failed");
        await sleep(100);
      }
      // The list of the schema's tables is the read's first task; its parts read the columns (#607).
      for (let i = 0; i < 100; i += 1) {
        const open = await t.db
          .selectFrom("task")
          .select("id")
          .where("workspace_id", "=", dev)
          .where("kind", "=", "describe-source")
          .where("status", "in", ["queued", "running"])
          .execute();
        if (open.length === 0) break;
        await sleep(100);
      }
      expect(await feeType()).toBe("varchar");
      // The run reads as the deploy read it, a number: the text column fails it, landing nothing.
      const failed = runOf(await ran({ model: "old_records_reader" }), "old_records_reader");
      expect(failed.status).toBe("failed");
      expect(failed.error).toEqual({
        code: "source_changed",
        message:
          'The table visit of the data source "old-records", or one of its columns, is gone or changed since the last deploy. Deploy again to read its columns. Nothing was written: the table keeps the rows it had.',
      });
      expect(await rowsOf("old_records_reader")).toEqual(before);
    } finally {
      await sql`alter table visit alter column fee_amt type numeric(10,2) using fee_amt::numeric`.execute(
        there(),
      );
    }
    // The extract did not change, but its last run failed on its table: the deploy reads it again.
    const tasks = await describeTasks();
    await deploy([SOURCE, extract(), READER]);
    expect(await describeTasks()).toBe(tasks + 1);
    expect(await feeType()).toBe("numeric");
    // And once a run has read it, a deploy of the same extract does not.
    const again = runOf(await ran({ model: "old_records_reader" }), "old_records_reader");
    expect(again.status, JSON.stringify(again.error)).toBe("succeeded");
    await deploy([SOURCE, extract(), READER]);
    expect(await describeTasks()).toBe(tasks + 1);
  }, 60_000);

  test("a column retyped to one the same column holds, int4 to int8, still runs (#606)", async () => {
    // Nothing reads the table again: the run checks the source against what its deploy read, int4.
    await sql`alter table visit alter column visit_no type bigint`.execute(there());
    try {
      const done = runOf(await ran({ model: "old_records_reader" }), "old_records_reader");
      expect(done.status, JSON.stringify(done.error)).toBe("succeeded");
    } finally {
      await sql`alter table visit alter column visit_no type int`.execute(there());
    }
  }, 60_000);

  test("a value its column cannot hold fails the run, naming the column and the row's key", async () => {
    await sql`create table reading (reading_no int primary key, level numeric)`.execute(there());
    await sql`insert into reading values (1, 2.5), (2, 1e400), (3, 4)`.execute(there());
    const READING = manifest("model", "readings", {
      extract: { source: "old-records", table: "reading" },
      writeMode: "merge",
      mergeKey: ["reading_no"],
    });
    try {
      await deploy([SOURCE, extract(), READER, READING]);
      const done = await ran({ model: "readings" });
      expect(runOf(done, "readings").status).toBe("failed");
      // The landing fails the run at once, in its words; the worker's task ends a moment later,
      // and names the row by its key.
      const id = done.pipelineRun.id as string;
      let one: Any;
      for (let i = 0; i < 100; i += 1) {
        one = runOf((await alice.get(`${ws()}/pipeline-runs/${id}`)).body, "readings");
        if (/whose/.test(one.error.message)) break;
        await sleep(100);
      }
      expect(one.error.code).toBe("bad_value");
      expect(one.error.message).toMatch(
        /^A value the run gave does not fit its column \(row 2, column "level", chunk 1, line 3\): .*out of range.* It is the row of old-records\.reading whose reading_no 2\. Nothing was written\.$/,
      );
      expect((await alice.get(`${ws()}/rows/readings`)).body.items).toEqual([]);
    } finally {
      await deploy([SOURCE, extract(), READER]);
      await sql`drop table reading`.execute(there());
    }
  }, 60_000);

  test("a history keeps each version of a row it reads, in its window", async () => {
    const HISTORY = { ...extract({ writeMode: "history", history: { track: ["fee_amt"] } }) };
    HISTORY.path = "old_records_history";
    await deploy([SOURCE, extract(), READER, HISTORY]);
    try {
      const first = runOf(await ran({ model: HISTORY.path }), HISTORY.path);
      expect(first.status, JSON.stringify(first.error)).toBe("succeeded");
      await sql`update visit set fee_amt = 6, updated_at = timestamptz '2026-01-02 00:40:00+00' where visit_no = 301`.execute(
        there(),
      );
      const next = runOf(await ran({ model: HISTORY.path }), HISTORY.path);
      expect(next.status, JSON.stringify(next.error)).toBe("succeeded");
      expect(next.window.from).not.toBeNull();
      expect(next.rows).toMatchObject({ inserted: 1, closed: 1, gone: 0 });
      const versions = (
        await alice.get(`${ws()}/rows/${HISTORY.path}?limit=1000`)
      ).body.items.filter((row: Any) => row.visit_no === 301);
      expect(versions.map((row: Any) => [row.fee_amt, row.is_current]).sort()).toEqual([
        [3, false],
        [6, true],
      ]);
    } finally {
      await deploy([SOURCE, extract(), READER]);
    }
  }, 60_000);

  test("a backfill reads each slice's days alone from the source, and replaces only them", async () => {
    await deploy([SOURCE, extract({ writeMode: "replace", mergeKey: undefined }), READER]);
    try {
      // What the source holds of each day, by its updated_at.
      const count = async (from: string, to: string) =>
        Number(
          (
            await sql<{
              n: string;
            }>`select count(*)::text as n from visit where updated_at >= ${from}::timestamptz and updated_at < ${to}::timestamptz`.execute(
              there(),
            )
          ).rows[0]?.n,
        );
      const firstDay = await count("2026-01-01", "2026-01-02");
      const secondDay = await count("2026-01-02", "2026-01-03");
      expect(firstDay).toBeGreaterThan(0);
      expect(secondDay).toBeGreaterThan(0);
      const before = (await rowsOf("old_records_reader")).length;
      const started = await alice.post(`${ws()}/models/run`, {
        model: "old_records_reader",
        range: { from: "2026-01-01", to: "2026-01-02", slice: "day" },
      });
      expect(started.status, JSON.stringify(started.body)).toBe(201);
      const id = started.body.pipelineRun.id as string;
      let done: { pipelineRun: Any; modelRuns: Any[] } | undefined;
      for (let i = 0; i < 400 && !done; i += 1) {
        await runModelJobs(t.kernel);
        await settleModelJobs(t.kernel);
        const now = await alice.get(`${ws()}/pipeline-runs/${id}`);
        if (now.body.pipelineRun.finishedAt) done = now.body;
        else await sleep(100);
      }
      const slices = (done?.modelRuns ?? []).filter((one) => one.path === "old_records_reader");
      expect(slices).toHaveLength(2);
      const [first, second] = slices.sort((a, b) => a.window.from.localeCompare(b.window.from));
      expect(first.status, JSON.stringify(first.error)).toBe("succeeded");
      expect(second.status, JSON.stringify(second.error)).toBe("succeeded");
      // Each slice read its own day of the source, the day after its last excluded.
      expect(first.window).toMatchObject({
        from: "2026-01-01 00:00:00+00",
        to: "2026-01-02 00:00:00+00",
      });
      expect(first.snapshot.rows).toBe(firstDay);
      expect(second.window).toMatchObject({
        from: "2026-01-02 00:00:00+00",
        to: "2026-01-03 00:00:00+00",
      });
      expect(second.snapshot.rows).toBe(secondDay);
      expect(second.statement).toContain("< $2::timestamp with time zone");
      // Each day replaced by the same day: what the table held of them, and nothing else.
      expect((await rowsOf("old_records_reader")).length).toBe(before);
    } finally {
      await deploy([SOURCE, extract(), READER]);
    }
  }, 90_000);

  test("with no worker to take it, it waits, then fails in the words a task uses", async () => {
    await stopWorker();
    try {
      const started = await alice.post(`${ws()}/models/run`, { model: "old_records_reader" });
      const id = started.body.pipelineRun.id as string;
      await runModelJobs(t.kernel);
      await settleModelJobs(t.kernel);
      const waiting = runOf(
        (await alice.get(`${ws()}/pipeline-runs/${id}`)).body,
        "old_records_reader",
      );
      expect(waiting.status).toBe("queued");
      expect(waiting.snapshot).toEqual({
        source: "old-records",
        table: "visit",
        at: null,
        rows: null,
      });
      const waitEnds = async () => {
        await t.db
          .updateTable("task")
          .set({ expires_at: new Date(Date.now() - 1000) })
          .where("subject", "=", waiting.id)
          .execute();
        await sweepTasks(t.kernel);
        await runModelJobs(t.kernel);
        const now = (await alice.get(`${ws()}/pipeline-runs/${id}`)).body;
        return runOf(now, "old_records_reader").status;
      };
      // Its wait runs out while a worker of the pool is there: busy, so the read waits for its turn.
      await t.db
        .updateTable("worker")
        .set({ last_seen_at: new Date() })
        .where("tenant_id", "=", tenant)
        .execute();
      expect(await waitEnds()).toBe("queued");
      // And again, with none heard from.
      await t.db
        .updateTable("worker")
        .set({ last_seen_at: new Date(Date.now() - 3_600_000) })
        .where("tenant_id", "=", tenant)
        .execute();
      expect(await waitEnds()).toBe("failed");
      const ended = (await alice.get(`${ws()}/pipeline-runs/${id}`)).body;
      expect(ended.pipelineRun.status).toBe("failed");
      expect(runOf(ended, "old_records_reader").error).toEqual({
        code: "no_worker",
        message:
          "No worker took the read of old-records.visit in time. Start a worker for this workspace, or let the instance start one, then run it again. Nothing was written: the table keeps the rows it had.",
      });
    } finally {
      startWorker();
    }
  }, 60_000);

  describe("a read that waits while a worker of its pool is there", () => {
    const LONG_AGO = () => new Date(Date.now() - 3_600_000);
    /** A worker of the pool, last heard from an hour ago, as the only one there is. */
    async function onlyWorker() {
      const { id: credentialId } = await t.db
        .selectFrom("worker_credential")
        .select("id")
        .where("tenant_id", "=", tenant)
        .where("name", "=", "reader")
        .executeTakeFirstOrThrow();
      const scope = { credentialId, tenantId: tenant, workspaceId: null, pool: null };
      const id = newId();
      await seeWorker(t.kernel, scope, id);
      await t.db
        .updateTable("worker")
        .set({ last_seen_at: LONG_AGO() })
        .where("tenant_id", "=", tenant)
        .execute();
      return { scope, id };
    }
    async function readTask(over: { worker_id?: string; expires_at: Date }) {
      const id = newId();
      await t.db
        .insertInto("task")
        .values({
          id,
          tenant_id: tenant,
          workspace_id: dev,
          kind: "extract",
          connector: "postgres",
          request: "{}",
          status: over.worker_id ? "running" : "queued",
          ...(over.worker_id ? { started_at: new Date(), last_heartbeat_at: new Date() } : {}),
          ...over,
        })
        .execute();
      return id;
    }
    const statusOf = async (id: string) =>
      (
        await t.db
          .selectFrom("task")
          .select("status")
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).status;

    test("a worker whose one place is taken by a long read is heard from by its heartbeat", async () => {
      await stopWorker();
      const { scope, id } = await onlyWorker();
      const tasks: string[] = [];
      try {
        const long = await readTask({
          worker_id: id,
          expires_at: new Date(Date.now() + 3_600_000),
        });
        const waits = await readTask({ expires_at: new Date(Date.now() - 1000) });
        tasks.push(long, waits);
        await beatTask(t.kernel, scope, long);
        await sweepTasks(t.kernel);
        expect(await statusOf(waits)).toBe("queued");
      } finally {
        await t.db.deleteFrom("task").where("id", "in", tasks).execute();
        startWorker();
      }
    });

    test("a wait that ends in the middle of a sweep goes on", async () => {
      await stopWorker();
      const { scope, id } = await onlyWorker();
      await seeWorker(t.kernel, scope, id);
      const waits = await readTask({ expires_at: new Date(Date.now() + 3_600_000) });
      // Its wait ends right after the sweep's first statement, which lets the waits before it go on.
      await sql`create function wait_ends() returns trigger language plpgsql as ${sql.lit(
        `begin
          if pg_trigger_depth() = 1 then
            update task set expires_at = now() - interval '1 second' where id = '${waits}';
          end if;
          return null;
        end`,
      )}`.execute(t.db);
      await sql`create trigger wait_ends after update on task
        for each statement execute function wait_ends()`.execute(t.db);
      try {
        await sweepTasks(t.kernel);
        expect(await statusOf(waits)).toBe("queued");
      } finally {
        await sql`drop trigger wait_ends on task`.execute(t.db);
        await sql`drop function wait_ends()`.execute(t.db);
        await t.db.deleteFrom("task").where("id", "=", waits).execute();
        startWorker();
      }
    });
  });

  describe("a read that no worker takes (#1206)", () => {
    /** The pool's only worker, just heard from, with the kinds its places asked for. */
    async function onlyWorkerTaking(...places: string[][]) {
      const { id: credentialId } = await t.db
        .selectFrom("worker_credential")
        .select("id")
        .where("tenant_id", "=", tenant)
        .where("name", "=", "reader")
        .executeTakeFirstOrThrow();
      await t.db
        .updateTable("worker")
        .set({ last_seen_at: new Date(Date.now() - 3_600_000) })
        .where("tenant_id", "=", tenant)
        .execute();
      const id = newId();
      const scope = { credentialId, tenantId: tenant, workspaceId: null, pool: null };
      for (const kinds of places)
        await seeWorker(t.kernel, scope, id, "test", undefined, ["postgres"], kinds);
      return id;
    }
    /** A run of the extract, whose read is queued and has waited so many minutes. */
    async function waiting(minutes: number) {
      const started = await alice.post(`${ws()}/models/run`, { model: "old_records_reader" });
      const id = started.body.pipelineRun.id as string;
      await runModelJobs(t.kernel);
      await settleModelJobs(t.kernel);
      const now = async () => {
        await runModelJobs(t.kernel);
        const { body } = await alice.get(`${ws()}/pipeline-runs/${id}`);
        return { run: body.pipelineRun, model: runOf(body, "old_records_reader") };
      };
      const { model } = await now();
      await sql`update task set created_at = now() - make_interval(mins => ${minutes}),
        expires_at = now() - interval '1 second' where subject = ${model.id}`.execute(t.db);
      return { id, now };
    }
    const end = async (id: string) => {
      await alice.post(`${ws()}/pipeline-runs/${id}/cancel`, {});
      startWorker();
    };

    test("fails with the reason, when the connected workers do not take such work", async () => {
      await stopWorker();
      const worker = await onlyWorkerTaking(["send"], ["run", "send"]);
      expect(
        await t.db
          .selectFrom("worker")
          .select("kinds")
          .where("id", "=", worker)
          .executeTakeFirstOrThrow(),
      ).toEqual({ kinds: ["run", "send"] });
      const { id, now } = await waiting(11);
      try {
        const why =
          "The connected workers of the default pool do not copy tables from data sources. Upgrade them, or start another worker.";
        expect((await now()).model.waitsForWorker).toBe(
          `${why} If no such worker comes in 10 minutes, the run fails.`,
        );
        await sweepTasks(t.kernel);
        const { run, model } = await now();
        expect(run.status).toBe("failed");
        expect(model.error).toEqual({
          code: "no_worker",
          message: `${why} Nothing was written: the table keeps the rows it had.`,
        });
        expect(model.waitsForWorker).toBeUndefined();
      } finally {
        await end(id);
      }
    }, 60_000);

    test("waits on behind a busy worker, and a person is told once", async () => {
      await stopWorker();
      await onlyWorkerTaking(["run", "extract"]);
      const { id, now } = await waiting(29);
      const told = () =>
        t.db
          .selectFrom("pipeline_run")
          .select(["wait_told", "alert"])
          .where("id", "=", id)
          .executeTakeFirstOrThrow();
      const before = await t.db
        .selectFrom("workspace")
        .select("failure_alert")
        .where("id", "=", dev)
        .executeTakeFirstOrThrow();
      // A handler that is not there: that it was asked for is kept on the run, and nothing is sent.
      await t.db
        .updateTable("workspace")
        .set({ failure_alert: JSON.stringify({ script: "ops/nobody" }) })
        .where("id", "=", dev)
        .execute();
      try {
        await sweepTasks(t.kernel);
        const { model } = await now();
        expect(model.status).toBe("queued");
        expect(model.waitsForWorker).toBe(
          "The workers of the default pool are busy, their machine has little free memory, or a limit on runs is reached. It starts when one of them can take it.",
        );
        expect(await tellOfWaits(t.kernel)).toBe(0);
        const later = new Date(Date.now() + 120_000);
        expect(await tellOfWaits(t.kernel, later)).toBe(1);
        expect(await told()).toMatchObject({
          wait_told: true,
          alert: { alertedAt: expect.any(String) },
        });
        expect(await tellOfWaits(t.kernel, later)).toBe(0);
      } finally {
        await t.db
          .updateTable("workspace")
          .set({ failure_alert: JSON.stringify(before.failure_alert) })
          .where("id", "=", dev)
          .execute();
        await end(id);
      }
    }, 60_000);

    test("says that no worker is connected, when none is", async () => {
      await stopWorker();
      await onlyWorkerTaking();
      const { id, now } = await waiting(1);
      try {
        expect((await now()).model.waitsForWorker).toBe(
          "No worker of the default pool is connected now. If no such worker comes in 10 minutes, the run fails.",
        );
      } finally {
        await end(id);
      }
    }, 60_000);
  });

  test("with only workers that cannot read its database online, it fails saying so (#588)", async () => {
    await stopWorker();
    // The worker just stopped reads SQL Server: it is taken as gone, so the pool's only worker
    // online is the old one below.
    const gone = await poolGone(t, { tenantId: tenant, pool: null }, 86_400_000);
    // The source as a definition naming SQL Server will (#587), and a worker of the pool that
    // says nothing of what it reads, as one older than 0.12: it reads Postgres only.
    await sql`update resource set body = jsonb_set(body, '{connector}', '"sqlserver"')
      where workspace_id = ${dev} and kind = 'data_source' and path = 'old-records'`.execute(t.db);
    await seeWorker(t.kernel, gone.scope, newId(), "0.11.0");
    try {
      const started = await alice.post(`${ws()}/models/run`, { model: "old_records_reader" });
      const id = started.body.pipelineRun.id as string;
      await runModelJobs(t.kernel);
      await settleModelJobs(t.kernel);
      const waiting = runOf(
        (await alice.get(`${ws()}/pipeline-runs/${id}`)).body,
        "old_records_reader",
      );
      const task = await t.db
        .selectFrom("task")
        .select(["connector", "status"])
        .where("subject", "=", waiting.id)
        .executeTakeFirstOrThrow();
      expect(task).toEqual({ connector: "sqlserver", status: "queued" });
      await t.db
        .updateTable("task")
        .set({ expires_at: new Date(Date.now() - 1000) })
        .where("subject", "=", waiting.id)
        .execute();
      await sweepTasks(t.kernel);
      await runModelJobs(t.kernel);
      const ended = (await alice.get(`${ws()}/pipeline-runs/${id}`)).body;
      expect(runOf(ended, "old_records_reader").error).toEqual({
        code: "no_worker",
        message:
          "No worker of the default pool reads SQL Server sources. Upgrade the worker to 0.12 or later. Nothing was written: the table keeps the rows it had.",
      });
    } finally {
      await sql`update resource set body = jsonb_set(body, '{connector}', '"postgres"')
        where workspace_id = ${dev} and kind = 'data_source' and path = 'old-records'`.execute(
        t.db,
      );
      await gone.back();
      startWorker();
    }
  }, 60_000);

  test("a run that the end of its read did not end is ended by the background, in the same words", async () => {
    await stopWorker();
    try {
      for (const [status, error, expected] of [
        [
          "failed",
          { message: "Its worker stopped responding." },
          {
            code: "worker_lost",
            message:
              "The worker reading old-records.visit stopped responding, and a read is not resumed. Nothing was written: the table keeps the rows it had. Run it again.",
          },
        ],
        [
          "succeeded",
          null,
          {
            code: "not_landed",
            message:
              "The read ended without handing its rows to Volvel. Nothing was written: the table keeps the rows it had.",
          },
        ],
      ] as const) {
        const started = await alice.post(`${ws()}/models/run`, { model: "old_records_reader" });
        const id = started.body.pipelineRun.id as string;
        await runModelJobs(t.kernel);
        await settleModelJobs(t.kernel);
        const now = async () => (await alice.get(`${ws()}/pipeline-runs/${id}`)).body;
        // As a control plane that stops leaves it: the task's end is stored, and nothing after it.
        await t.db
          .updateTable("task")
          .set({
            status,
            error: error && JSON.stringify(error),
            started_at: new Date(Date.now() - 180_000),
            finished_at: new Date(Date.now() - 120_000),
          })
          .where("subject", "=", runOf(await now(), "old_records_reader").id)
          .execute();
        const background = startBackground(t.kernel, undefined, 50);
        try {
          for (let i = 0; i < 100 && !(await now()).pipelineRun.finishedAt; i += 1)
            await sleep(100);
        } finally {
          await background.stop();
        }
        const ended = await now();
        expect(ended.pipelineRun.status).toBe("failed");
        expect(runOf(ended, "old_records_reader").error).toEqual(expected);
      }
    } finally {
      startWorker();
    }
  }, 60_000);

  test("a canceled run takes back the read it asked of a worker", async () => {
    await stopWorker();
    try {
      const started = await alice.post(`${ws()}/models/run`, { model: "old_records_reader" });
      const id = started.body.pipelineRun.id as string;
      await runModelJobs(t.kernel);
      await settleModelJobs(t.kernel);
      expect((await alice.post(`${ws()}/pipeline-runs/${id}/cancel`, {})).status).toBeLessThan(300);
      const tasks = await t.db
        .selectFrom("task")
        .select(["status"])
        .where("kind", "=", "extract")
        .where(
          "subject",
          "in",
          (await alice.get(`${ws()}/pipeline-runs/${id}`)).body.modelRuns.map((one: Any) => one.id),
        )
        .execute();
      expect(tasks).toEqual([{ status: "failed" }]);
    } finally {
      startWorker();
    }
  }, 60_000);
});

// Measured for the pull request, not in CI:
// `VX_EXTRACT_MEASURE=1 npx vitest run src/extract-runs.test.ts -t "measures"`.
describe.skipIf(!process.env.VX_EXTRACT_MEASURE)("measured", () => {
  test("measures a million rows of 12 columns, in full and then by watermark", async () => {
    await sql`create table orders (order_no bigint primary key, customer text, region text, amount numeric(12,2), qty int, placed timestamp, shipped date, state text, tags text[], doc jsonb, ref uuid, updated_at timestamptz not null)`.execute(
      there(),
    );
    await sql`insert into orders select n, 'customer ' || (n % 5000), 'region ' || (n % 12), (n % 100000) / 100.0, n % 17, timestamp '2025-01-01' + make_interval(mins => n), date '2025-01-01' + (n % 365), 'open', array['a', 'b'], jsonb_build_object('n', n), gen_random_uuid(), timestamptz '2025-01-01 00:00:00+00' + make_interval(secs => n)
      from generate_series(1, 1000000) as n`.execute(there());
    await sql`create index on orders (updated_at)`.execute(there());
    await sql`analyze orders`.execute(there());
    const ORDERS = manifest("model", "orders_copy", {
      extract: { source: "old-records", table: "orders", rename: { updated_at: "changed_at" } },
      writeMode: "merge",
      mergeKey: ["order_no"],
      incremental: { by: "changed_at", lookback: "1 hour" },
    });
    try {
      await deploy([SOURCE, extract(), READER, ORDERS]);
      const timed = async (body: Record<string, unknown>) => {
        const started = Date.now();
        const detail = await ran(body);
        const one = runOf(detail, "orders_copy");
        expect(one.status, JSON.stringify(one.error)).toBe("succeeded");
        const landed = await t.db
          .selectFrom("landing_session")
          .select(["created_at", "ended_at", "rows"])
          .where("model_run_id", "=", one.id)
          .executeTakeFirstOrThrow();
        const ended = new Date(landed.ended_at as Date).getTime();
        return {
          rows: one.snapshot.rows,
          given: one.rows.given,
          inserted: one.rows.inserted,
          updated: one.rows.updated,
          window: one.window,
          // From the session's opening to the end of the write that took its rows.
          readLandWriteMs: ended - new Date(landed.created_at).getTime(),
          writeMs: new Date(one.finishedAt).getTime() - new Date(one.startedAt).getTime(),
          totalMs: Date.now() - started,
        };
      };
      const full = await timed({ model: "orders_copy" });
      await sql`update orders set amount = amount + 1, updated_at = timestamptz '2025-01-12 13:46:40+00' + make_interval(secs => order_no) where order_no > 990000`.execute(
        there(),
      );
      const incremental = await timed({ model: "orders_copy" });
      console.log(JSON.stringify({ full, incremental }, null, 2));
      expect(full.given).toBe(1_000_000);
    } finally {
      await deploy([SOURCE, extract(), READER]);
      await sql`drop table orders`.execute(there());
    }
  }, 600_000);
});
