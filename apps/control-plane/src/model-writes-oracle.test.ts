import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { createModelRun, runModel } from "./kernel/data/model-run.js";
import { modelPartitions } from "./kernel/partitions.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Every way a model writes, against a plain recomputation of what its table holds. An input
 * changes at random, days to come and rows with no day among them, and after each round every
 * model runs: a replace, an append, merges, histories, windows by a day and by a number, and
 * partitions with and without `keep`. Its database is set to a time zone behind UTC. A seed that fails, fails again.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tenant: string;
let dev: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const EVENTS = manifest("table", "events", {
  columns: {
    ref: { type: "text" },
    amount: { type: "integer" },
    happened: { type: "timestamp" },
    changed: { type: "date" },
    day: { type: "date" },
    seq: { type: "integer" },
    note: { type: "text" },
  },
});

/** The models deployed so far: each deploy keeps them, and changes or adds the ones it is given. */
const models = new Map<string, BundleManifest>();

async function deployed(given: BundleManifest[]) {
  const before = new Map(models);
  for (const one of given) models.set(one.path, one);
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [EVENTS, ...models.values()],
    code: "",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  // What the one check refuses is refused as the bundle is stored; the rest as it is deployed.
  const answer =
    stored.status === 201
      ? await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id })
      : stored;
  // A refused deploy leaves the models as they were.
  if (answer.status !== 201) {
    models.clear();
    for (const [path, one] of before) models.set(path, one);
  }
  return answer;
}

async function deploy(given: BundleManifest[]) {
  const answer = await deployed(given);
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
}

async function run(path: string) {
  return runModel(t.kernel, await createModelRun(t.kernel, { workspaceId: dev, path }));
}

/** Rows of a table as a person reads them, ordered by a column. */
async function rowsOf(path: string, order: string): Promise<Any[]> {
  const page = await alice.get(`${ws()}/rows/${path}?limit=1000`);
  expect(page.status, JSON.stringify(page.body)).toBe(200);
  return (page.body.items as Any[]).sort((a, b) =>
    String(a[order]).localeCompare(String(b[order])),
  );
}

/** Runs the `models` step until nothing is queued or running, as the background loop would. */
async function drain() {
  for (let i = 0; i < 50; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const going = await t.db
      .selectFrom("model_run")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("status", "in", ["waiting", "queued", "running"])
      .executeTakeFirst();
    if (!going) return;
  }
  throw new Error("the model runs did not end");
}

async function insert(rows: Record<string, unknown>[]) {
  const made = await alice.post(`${ws()}/rows/events`, { rows });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
}

beforeAll(async () => {
  t = await startTestApp({
    // A day is a day in UTC, whatever zone the server is set to (#1066).
    prepare: async (database) => {
      const db = database.router.platform();
      await sql`do $$ begin
        execute format('alter database %I set timezone to %L', current_database(), 'America/Los_Angeles');
      end $$`.execute(db);
      // This connection was made before that, and keeps the zone it had: the next is a new one. The
      // pool gives out the one that was ended until it hears of its end, so that is waited for.
      const connection = async () =>
        (await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(db)).rows[0]?.pid;
      const old = await connection();
      await sql`select pg_terminate_backend(pg_backend_pid())`.execute(db).catch(() => undefined);
      await vi.waitFor(async () => expect(await connection()).not.toBe(old), { timeout: 10_000 });
    },
  });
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
  const admin = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: admin.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  await deploy([]);
});

afterAll(async () => {
  await t?.stop();
});

const physicalOf = async (path: string) =>
  (
    await t.db
      .selectFrom("data_table")
      .select("physical_name")
      .where("workspace_id", "=", dev)
      .where("name", "=", path)
      .where("status", "=", "active")
      .executeTakeFirstOrThrow()
  ).physical_name;

/** A full refresh, as a person asks for one. */
async function refreshed(path: string) {
  const asked = await alice.post(`${ws()}/models/run`, { model: path, full: true });
  expect(asked.status, JSON.stringify(asked.body)).toBe(201);
  await drain();
  return t.db
    .selectFrom("model_run")
    .selectAll()
    .where("pipeline_run_id", "=", asked.body.pipelineRun.id)
    .executeTakeFirstOrThrow();
}

const later = (from: string, days: number) =>
  new Date(Date.parse(`${from}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const TODAY = new Date().toISOString().slice(0, 10);
const day = (n: number) => later(TODAY, n);
const monday = (of: string) => later(of, -((new Date(`${of}T00:00:00Z`).getUTCDay() + 6) % 7));

/** A small generator with a seed. */
const generator = (seed: number) => {
  let at = seed * 7919;
  return () => {
    at = (at * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return at / 4_294_967_296;
  };
};

interface Row {
  ref: string;
  amount: number | null;
  day: string | null;
  seq: number;
  /** When it was last changed. */
  happened?: string;
  /** The same as a day, a later one for each change. */
  changed?: string;
}
const line = (row: Row) => JSON.stringify([row.ref, row.amount, row.day, row.seq]);
const read = (row: Any): Row => ({
  ref: row.ref,
  amount: row.amount === null ? null : Number(row.amount),
  day: row.day,
  seq: Number(row.seq),
});
/** The highest of the values there are. */
const highest = <T extends string | number>(values: (T | null)[]) => {
  let top: T | undefined;
  for (const one of values) if (one !== null && (top === undefined || one > top)) top = one;
  return top;
};

const byDay = (lookback: number, partition?: string, keep?: string) => ({
  incremental: { by: "day", lookback: `${lookback} day${lookback === 1 ? "" : "s"}` },
  ...(partition ? { partition } : {}),
  ...(keep ? { keep } : {}),
});
const merge = { writeMode: "merge", mergeKey: ["ref"] };
/** The models that keep one row for each the input gives, and where the window of each starts. */
const MODELS: Record<
  string,
  { body: Record<string, unknown>; from?: (top: string) => string; seq?: true; kept?: string }
> = {
  replace: { body: {} },
  append: { body: { writeMode: "append" } },
  merge: { body: merge },
  "window-merge": { body: { ...merge, ...byDay(2) }, from: (top) => later(top, -2) },
  "window-replace": { body: byDay(2), from: (top) => later(top, -2) },
  "week-replace": { body: byDay(1, "week"), from: (top) => monday(later(top, -1)) },
  "week-merge": { body: { ...merge, ...byDay(1, "week") }, from: (top) => monday(later(top, -1)) },
  "day-keep": {
    body: byDay(1, "day", "5 days"),
    from: (top) => [later(top, -1), day(-5)].sort()[1] as string,
    kept: day(-5),
  },
  "number-merge": { body: { ...merge, incremental: { by: "seq", lookback: 3 } }, seq: true },
  "number-replace": { body: { incremental: { by: "seq", lookback: 3 } }, seq: true },
};
const HISTORIES: Record<string, Record<string, unknown>> = {
  "history-close": { history: { track: ["amount", "day"] } },
  "history-keep": { history: { gone: "keep" } },
  // Dated by the row, so a key that comes back is dated before its last version was closed.
  "history-dated": { history: { at: "happened", track: ["amount", "day"] } },
  // By a day, years before any run: each change after a key came back is dated before its start.
  "history-day": { history: { at: "changed", track: ["amount", "day"] } },
};

describe("each write mode against a plain recomputation", () => {
  test.each([1, 2, 3, 5])(
    "seed %i",
    async (seed) => {
      const random = generator(seed);
      const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)] as T;
      const amount = () => (random() < 0.2 ? null : Math.floor(random() * 5));
      const note = `seed-${seed}`;
      const input = sql.table(`${workspaceSchema(dev)}.${await physicalOf("events")}`);
      const path = (name: string) => `s${seed}/${name}`;
      await deploy(
        [
          ...Object.entries(MODELS).map(([name, { body }]) => [name, body] as const),
          ...Object.entries(HISTORIES).map(
            ([name, body]) => [name, { writeMode: "history", mergeKey: ["ref"], ...body }] as const,
          ),
        ].map(([name, body]) =>
          manifest("model", path(name), {
            sql: `select ref, amount, day, seq, happened, changed from events where note = '${note}'`,
            ...body,
          }),
        ),
      );

      const source = new Map<string, Row>();
      const expected = new Map<string, Row[]>();
      let seq = 0;
      let made = 0;
      const gone = new Map<string, Row>();
      const put = async (row: Row) => {
        source.set(row.ref, row);
        gone.delete(row.ref);
        await sql`insert into ${input} (id, ref, amount, day, seq, happened, changed, note)
        values (gen_random_uuid(), ${row.ref}, ${row.amount}, ${row.day}, ${row.seq}, ${row.happened}, ${row.changed}, ${note})`.execute(
          t.db,
        );
      };
      const drop = async (ref: string) => {
        gone.set(ref, source.get(ref) as Row);
        source.delete(ref);
        await sql`delete from ${input} where note = ${note} and ref = ${ref}`.execute(t.db);
      };

      for (let round = 0; round < 7; round += 1) {
        for (let left = Math.floor(random() * 7); left > 0; left -= 1) {
          const what = random();
          seq += 1;
          const happened = new Date().toISOString();
          const changed = new Date(Date.UTC(2020, 0, 1 + seq)).toISOString().slice(0, 10);
          if (gone.size > 0 && random() < 0.3) {
            // A key that went comes back as it was, with its old date.
            await put({ ...(gone.get(pick([...gone.keys()])) as Row), seq });
          } else if (what < 0.6 || source.size === 0) {
            made += 1;
            // From eleven days ago to three days from now.
            const on = random() < 0.1 ? null : day(Math.floor(random() * 15) - 11);
            await put({ ref: `k${made}`, amount: amount(), day: on, seq, happened, changed });
          } else {
            const one = source.get(pick([...source.keys()])) as Row;
            await drop(one.ref);
            if (what < 0.85) await put({ ...one, amount: amount(), seq, happened, changed });
          }
        }

        const rows = [...source.values()];
        const whole = random() < 0.15;
        for (const [name, how] of Object.entries(MODELS)) {
          const at = `${name}, seed ${seed}, round ${round}`;
          const before = expected.get(name) ?? [];
          const windowed = how.from !== undefined || how.seq === true;
          // Where the window starts, and which rows it holds: every row for a first run.
          const top = how.seq ? undefined : highest(before.map((row) => row.day));
          const from = whole || top === undefined ? undefined : how.from?.(top);
          const last = highest(before.map((row) => row.seq));
          const inWindow = (row: Row) =>
            how.seq
              ? whole || last === undefined || row.seq >= last - 3
              : from === undefined
                ? !windowed || row.day === null || row.day <= TODAY
                : row.day !== null && row.day >= from && row.day <= TODAY;
          const given = rows.filter(inWindow);
          const isMerge = how.body.writeMode === "merge" && !(whole && windowed);
          const refs = new Set(given.map((row) => row.ref));
          const stay = isMerge
            ? before.filter((row) => !refs.has(row.ref))
            : name === "append"
              ? before
              : from !== undefined || (how.seq && !whole && last !== undefined)
                ? before.filter((row) => !inWindow(row))
                : [];
          const after = [...stay, ...given].filter(
            (row) => !how.kept || row.day === null || row.day >= how.kept,
          );
          expected.set(name, after);

          const done = await (whole && windowed ? refreshed : run)(path(name));
          expect(done.status, `${at}: ${JSON.stringify(done.error)}`).toBe("succeeded");
          const held = (await rowsOf(path(name), "ref")).map(read);
          expect(held.map(line).sort(), at).toEqual(after.map(line).sort());
          if (how.body.partition) {
            const cells = await modelPartitions(
              t.kernel,
              { id: dev, tenantId: tenant },
              path(name),
              { from: day(-20), to: day(8) },
            );
            for (const cell of cells.partitions) {
              const count = after.filter(
                (row) => row.day !== null && row.day >= cell.starts && row.day <= cell.last,
              ).length;
              expect(cell.rows ?? 0, `${at}, partition ${cell.starts}, ${cell.state}`).toBe(count);
            }
          }
        }

        for (const name of Object.keys(HISTORIES)) {
          const at = `${name}, seed ${seed}, round ${round}`;
          const before = (await rowsOf(path(name), "ref")).length;
          const done = await run(path(name));
          expect(done.status, `${at}: ${JSON.stringify(done.error)}`).toBe("succeeded");
          const versions = await rowsOf(path(name), "ref");
          expect(versions.length - before, at).toBe(Number(done.rows_inserted));
          const current = versions.filter((one) => one.is_current).map(read);
          const known = new Set(rows.map((row) => row.ref));
          expect(
            current
              .filter((row) => name !== "history-keep" || known.has(row.ref))
              .map(line)
              .sort(),
            at,
          ).toEqual(rows.map(line).sort());
          // One version of a key is true at a time.
          const times = new Map<string, Any[]>();
          for (const one of versions) times.set(one.ref, [...(times.get(one.ref) ?? []), one]);
          for (const [ref, list] of times) {
            list.sort((a, b) => a.valid_from.localeCompare(b.valid_from));
            for (const [n, one] of list.slice(1).entries()) {
              expect(
                list[n].valid_to > list[n].valid_from && list[n].valid_to <= one.valid_from,
                `${at}, ${ref}`,
              ).toBe(true);
            }
          }
        }
      }
    },
    120_000,
  );
});

test("a time in the first hours of a UTC day is of that day, on a server set to another zone (#1066)", async () => {
  await insert([{ ref: "early", happened: `${day(-3)}T03:00:00.000Z`, note: "zone" }]);
  await deploy([
    manifest("model", "zone/days", {
      sql: "select ref, happened from events where note = 'zone'",
      incremental: { by: "happened", lookback: "1 day" },
      partition: "day",
    }),
  ]);
  const days = async () => {
    const found = await modelPartitions(t.kernel, { id: dev, tenantId: tenant }, "zone/days", {
      from: day(-5),
      to: day(-1),
    });
    return found.partitions.filter((one) => (one.rows ?? 0) > 0).map((one) => one.starts);
  };
  expect((await run("zone/days")).status).toBe("succeeded");
  expect(await days()).toEqual([day(-3)]);
  // With no record of the run, the grid counts the table's rows itself.
  await t.db.deleteFrom("model_partition").where("workspace_id", "=", dev).execute();
  expect(await days()).toEqual([day(-3)]);
});

test("a merge whose every column is its key says it updated nothing (#1072)", async () => {
  await insert([
    { ref: "one", note: "keys" },
    { ref: "two", note: "keys" },
  ]);
  await deploy([
    manifest("model", "keys/only", {
      sql: "select ref from events where note = 'keys'",
      writeMode: "merge",
      mergeKey: ["ref"],
    }),
  ]);
  expect(await run("keys/only")).toMatchObject({ rows_inserted: "2", rows_updated: "0" });
  expect(await run("keys/only")).toMatchObject({ rows_inserted: "0", rows_updated: "0" });
});
