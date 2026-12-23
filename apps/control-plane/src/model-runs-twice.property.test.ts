import { sql } from "@volvel/db";
import { isCommit, loseAnswers } from "@volvel/db/testing";
import { fc, PROPERTY_TIMEOUT, runs } from "@volvel/manifest/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { runModel } from "./kernel/data/model-run.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, place, until } from "./testing-flows.js";

/**
 * A model run that is tried again adds its rows once (#659): for generated rows, in each write mode,
 * with its job delivered more than once at the same moment, and with a connection that ends at any
 * place of the write. What a run says of itself is what it did: a person runs again what failed.
 */
let t: TestApp;
let p: Awaited<ReturnType<typeof place>>;

const MODES = ["replace", "append", "merge", "history"] as const;
type Mode = (typeof MODES)[number];
interface Row {
  code: number;
  name: string;
}
interface Version extends Row {
  current: boolean;
}

beforeAll(async () => {
  t = await startTestApp({ maxConnections: 12 });
  p = await place(t, [
    manifest("table", "people", { columns: { code: { type: "integer" }, name: { type: "text" } } }),
    ...MODES.map((mode) =>
      manifest("model", `kept/${mode}`, {
        sql: "select code, name from people",
        writeMode: mode,
        ...(mode === "merge" || mode === "history" ? { mergeKey: ["code"] } : {}),
      }),
    ),
  ]);
}, 60_000);
afterAll(async () => {
  if (t) await settleModelJobs(t.kernel);
  await t?.stop();
});

const data = async () => (await t.kernel.data.forTenant(p.tenant)).owner;
async function tableOf(path: string) {
  const { physical_name: name } = await (await data())
    .selectFrom("data_table")
    .select("physical_name")
    .where("workspace_id", "=", p.workspace)
    .where("name", "=", path)
    .where("status", "=", "active")
    .executeTakeFirstOrThrow();
  return sql.id(workspaceSchema(p.workspace), name);
}
/** Puts the source's rows in, straight in the database, as an app's writes would. */
async function source(rows: Row[]) {
  const table = await tableOf("people");
  await (await data()).transaction().execute(async (trx) => {
    await sql`delete from ${table}`.execute(trx);
    for (const { code, name } of rows) {
      await sql`insert into ${table} (id, code, name) values (gen_random_uuid(), ${code}, ${name})`.execute(
        trx,
      );
    }
  });
}
async function versionsOf(mode: Mode): Promise<Version[]> {
  const current = mode === "history" ? sql`is_current` : sql`true`;
  const { rows } = await sql<Version>`
    select code::int as code, name, ${current} as current from ${await tableOf(`kept/${mode}`)}
  `.execute(await data());
  return sorted(rows);
}
const sorted = (rows: Version[]) =>
  rows
    .map(({ code, name, current }) => ({ code, name, current }))
    .sort(
      (a, b) =>
        a.code - b.code || a.name.localeCompare(b.name) || Number(a.current) - Number(b.current),
    );

/** What one run that reads `rows` leaves of a table that held `before`. */
function after(mode: Mode, before: Version[], rows: Row[]): Version[] {
  const given = rows.map((row) => ({ ...row, current: true }));
  if (mode === "replace") return sorted(given);
  if (mode === "append") return sorted([...before, ...given]);
  const same = (a: Row, b: Row) => a.code === b.code && a.name === b.name;
  if (mode === "merge") {
    const codes = new Set(rows.map((row) => row.code));
    return sorted([...before.filter((row) => !codes.has(row.code)), ...given]);
  }
  // A history closes what changed or is gone, and opens what is new.
  const now = before.filter((row) => row.current);
  return sorted([
    ...before.map((row) => ({
      ...row,
      current: row.current && given.some((one) => same(one, row)),
    })),
    ...given.filter((one) => !now.some((row) => same(one, row))),
  ]);
}

const mode = fc.constantFrom(...MODES);
const someRows = fc.uniqueArray(
  fc.record({ code: fc.integer({ min: 0, max: 5 }), name: fc.constantFrom("Ada", "Ben", "Cy") }),
  { selector: (row) => row.code, maxLength: 6 },
);

/** Starts a model's run, and gives it once it is queued. */
async function queued(path: string): Promise<string> {
  const started = await t.admin.post(`${p.ws}/models/run`, { model: path });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const { id } = await t.db
    .selectFrom("model_run")
    .select("id")
    .where("pipeline_run_id", "=", started.body.pipelineRun.id)
    .executeTakeFirstOrThrow();
  return id;
}
const ended = (id: string) =>
  until(async () => {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const run = await t.db
      .selectFrom("model_run")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    return run.finished_at ? run : undefined;
  });

test(
  "a job that is delivered again, at the same moment or later, writes once",
  async () => {
    await fc.assert(
      fc.asyncProperty(
        mode,
        someRows,
        fc.integer({ min: 1, max: 4 }),
        fc.nat(2),
        async (how, rows, copies, later) => {
          await source(rows);
          const before = await versionsOf(how);
          const id = await queued(`kept/${how}`);
          await Promise.all(Array.from({ length: copies }, () => runModel(t.kernel, id)));
          for (let at = 0; at < later; at += 1) await runModel(t.kernel, id);
          const run = await ended(id);
          expect(run, JSON.stringify(run.error)).toMatchObject({ status: "succeeded" });
          expect(await versionsOf(how)).toEqual(after(how, before, rows));
        },
      ),
      runs(30),
    );
  },
  PROPERTY_TIMEOUT,
);

/** The statements of a write's transaction, as `write` in `kernel/data/model-run.ts` sends them. */
const OF_THE_WRITE =
  /'app\.claim'|pg_try_advisory_xact_lock\(hashtextextended|^delete from "ws_|^explain \(analyze|^insert into public\.data_model_write/;

/**
 * Runs `act`, with a connection that ends as a run writes: at the nth statement of the write, or
 * at its commit. Postgres has done the statement, and only its answer is lost.
 */
async function cutAt(place: number | "commit" | undefined, act: () => Promise<unknown>) {
  let seen = 0;
  let named = false;
  let cut = false;
  const restore = loseAnswers((statement) => {
    if (cut || place === undefined) return false;
    if (place === "commit") {
      // The write names its run beside the rows, and commits.
      if (/^insert into public\.data_model_write/.test(statement)) named = true;
      else cut = named && isCommit(statement);
      return cut;
    }
    if (seen === 0 && !statement.includes("pg_backend_pid()")) return false;
    if (OF_THE_WRITE.test(statement)) seen += 1;
    cut = seen === place;
    return cut;
  });
  await act().finally(restore);
  // The property says something only while the cuts happen.
  expect(cut, `cut at ${place}`).toBe(place !== undefined);
}

/** A run is cut, and what failed is run again until it succeeds, as a person does. */
async function untilSucceeded(how: Mode, cuts: (number | "commit")[], rows: Row[]) {
  await source(rows);
  const before = await versionsOf(how);
  const left = [...cuts];
  let id = await queued(`kept/${how}`);
  for (;;) {
    const now = left.shift();
    const run = await cutAt(now, () => ended(id)).then(() => ended(id));
    if (run.status === "succeeded") break;
    expect(await versionsOf(how), `it says ${JSON.stringify(run.error)}`).toEqual(before);
    const again = await t.admin.post(`${p.ws}/pipeline-runs/${run.pipeline_run_id}/retry`, {});
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    const next = await t.db
      .selectFrom("model_run")
      .select("id")
      .where("pipeline_run_id", "=", again.body.pipelineRun.id)
      .executeTakeFirstOrThrow();
    id = next.id;
  }
  expect(await versionsOf(how)).toEqual(after(how, before, rows));
}

test(
  "a run whose connection ended before its commit wrote nothing, and tried again writes once",
  async () => {
    const cuts = fc.array(fc.integer({ min: 1, max: 5 }), { minLength: 1, maxLength: 3 });
    await fc.assert(fc.asyncProperty(mode, cuts, someRows, untilSucceeded), runs(20));
  },
  PROPERTY_TIMEOUT,
);

test.skip("a run whose commit went through, and only its answer was lost, is not run again (#1140)", async () => {
  for (const how of MODES) await untilSucceeded(how, ["commit"], [{ code: 1, name: "Ada" }]);
});
