import { Database, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { isTimeZone } from "./kernel/zones.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The day a time falls on is the reader's, whatever asks: a chart by day, the rows behind a bar, a
 * page's range of dates, a condition, a column's filter, a saved query's rows, a data source's
 * rows and a figure's trend all say the same of one time. A date has no zone and never moves.
 */

const PASSWORD = "a-good-long-password";

let t: TestApp;
let tenant: string;
let dev: string;
let alice: Client;
let externalDb: TestDatabase;
let external: Database;

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;
const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
function bundle(): Bundle {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.2.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      manifest("table", "visits", {
        columns: {
          at: { type: "timestamp", required: true },
          day: { type: "date", required: true },
          kind: { type: "enum", values: ["a", "b"] },
        },
      }),
      manifest("query", "reports/visits", {
        sql: "select at, day, at at time zone 'UTC' as wall from visits order by at",
      }),
      manifest("data_source", "erp", { connector: "postgres" }),
    ],
    code: "",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

const RANGE = [{ name: "when", type: "date_range" }];
const q = (value: unknown) => JSON.stringify(value);
const chart = { type: "core/chart", config: { mark: "bar" } };

/** Each board the tests read, by what is on it: a member keeps only so many. */
const boards = new Map<string, ReturnType<typeof makeBoard>>();
type Board = Parameters<typeof makeBoard>;
/** A dashboard of one widget over a source, and a way to read it as a zone's reader. */
function board(...on: Board) {
  const key = JSON.stringify(on);
  const made = boards.get(key) ?? makeBoard(...on);
  boards.set(key, made);
  return made;
}
async function makeBoard(
  source: object,
  more: object = {},
  over: object = {},
  filters: object[] = [],
) {
  const made = await alice.post(`${ws()}/dashboards`, { title: `Board ${boards.size}` });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const saved = await alice.put(`${ws()}/dashboards/${made.body.id}`, {
    body: {
      widgets: [
        ...(filters.length > 0
          ? [
              {
                id: "f",
                type: "core/filter",
                at: { x: 0, y: 9, w: 12, h: 2 },
                config: { filters },
              },
            ]
          : []),
        {
          id: "w",
          type: "core/table",
          at: { x: 0, y: 0, w: 12, h: 6 },
          data: { rows: { source, ...more } },
          ...over,
        },
      ],
    },
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  return async (query: Record<string, string> = {}): Promise<Any> => {
    const read = (await alice.get(
      `${ws()}/widget-data?${new URLSearchParams({ of: "dashboard", path: made.body.id, widget: "w", ...query })}`,
    )) as Any;
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    return Object.values(read.body.inputs)[0];
  };
}

/** The times of the test, every 20 minutes over the days around a change of the clocks. */
const around = (from: string, days: number) =>
  Array.from({ length: days * 72 }, (_, at) =>
    new Date(Date.parse(`${from}T00:00:00Z`) + at * 1_200_000).toISOString(),
  );
const times = [
  // Boise goes back on 1 November and Havana goes back over midnight the same day.
  ...around("2026-10-30", 5),
  // Boise and Havana go forward on 8 March, Havana at midnight.
  ...around("2026-03-06", 5),
];
const dayIn = (zone: string, at: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date(at));
// Chrome sends "Asia/Calcutta" from India, a name Debian's Postgres does not know.
const ZONES = ["UTC", "America/Boise", "America/Havana", "Asia/Tokyo", "Asia/Calcutta"];
/** How many of the times each day has, by the reader's own clock. */
const byDay = (zone: string) => {
  const days: Record<string, number> = {};
  const clock = new Intl.DateTimeFormat("en-CA", { timeZone: zone });
  for (const at of times) {
    const day = clock.format(new Date(at));
    days[day] = (days[day] ?? 0) + 1;
  }
  return days;
};

beforeAll(async () => {
  t = await startTestApp();
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "acme", name: "acme" })).body.id as string;
  await t.admin.post(`/tenants/${tenant}/access-grants`, {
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
  alice = await t.signIn("alice@acme.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;

  externalDb = await createTestDatabase();
  external = new Database({ connectionString: externalDb.connectionString });
  const there = external.router.platform();
  await sql`create table events (id serial primary key, at timestamptz not null, day date not null)`.execute(
    there,
  );
  await sql`insert into events (at, day) select x::timestamptz, left(x, 10)::date from unnest(${times}::text[]) x`.execute(
    there,
  );
  const parsed = new URL(externalDb.connectionString);
  const uploaded = await alice.post(`${ws()}/bundles`, bundle());
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  const deployed = await alice.post(`${ws()}/deployments`, { bundleId: uploaded.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  const bound = await alice.put(`${ws()}/data-source-bindings/erp`, {
    config: {
      host: parsed.hostname,
      port: Number(parsed.port),
      database: parsed.pathname.slice(1),
      user: decodeURIComponent(parsed.username),
    },
    password: decodeURIComponent(parsed.password),
  });
  expect(bound.status).toBe(204);
  const added = await alice.post(`${ws()}/rows/visits`, {
    rows: times.map((at) => ({ at, day: at.slice(0, 10), kind: "a" })),
  });
  expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
}, 90_000);

afterAll(async () => {
  await t.stop();
  await external.close();
  await externalDb.drop();
});

/** How many rows a read has when it is asked for one day, for each of the days. */
async function counts(days: string[], read: (day: string) => Promise<Any>) {
  const found: Record<string, number> = {};
  for (const day of days) {
    const rows = (await read(day)).rows.length;
    if (rows > 0) found[day] = rows;
  }
  return found;
}

const oneDay = (day: string) => q([{ column: "at", op: "between", value: [day, day] }]);

describe.each(ZONES)("a reader in %s", (zone) => {
  const expected = byDay(zone);
  const days = Object.keys(expected);

  test("a chart by day, the rows behind a bar and a stat's trend agree with their clock", async () => {
    const measures = [{ fn: "count", as: "n" }];
    const read = await board(
      { visual: { table: "visits", groupBy: [{ column: "at", bucket: "day" }], measures } },
      {},
      chart,
    );
    const drawn = (await read({ zone })).rows as { at_day: string; n: number }[];
    expect(Object.fromEntries(drawn.map((row) => [row.at_day, row.n]))).toEqual(expected);
    expect(
      await counts(days, (day) =>
        read({ zone, input: "rows", behind: q({ at_day: day }), size: "500" }),
      ),
    ).toEqual(expected);

    const stat = await board(
      {},
      {},
      {
        type: "core/stat",
        config: { trendBy: "at" },
        data: {
          value: {
            source: { visual: { table: "visits", measures } },
            filters: [{ filter: "when", column: "at" }],
          },
        },
      },
      RANGE,
    );
    const trend = (
      await stat({ zone, filters: q({ when: { from: "2026-10-31", to: "2026-11-02" } }) })
    ).trend as { at: string; value: number }[];
    expect(trend).toEqual(
      ["2026-10-31", "2026-11-01", "2026-11-02"].map((at) => ({ at, value: expected[at] })),
    );
  });

  test.each([
    ["a table", { visual: { table: "visits", columns: ["at"] } }],
    ["a saved query", { query: "reports/visits" }],
    ["a data source's table", { visual: { table: "erp/events", columns: ["at"] } }],
  ])("%s filtered by a column's day", async (_, source) => {
    const read = await board(source);
    expect(
      await counts(days, (day) => read({ zone, input: "rows", size: "500", filter: oneDay(day) })),
    ).toEqual(expected);
  });

  test.each(["visits", "erp/events"])("a page's range of dates over %s", async (table) => {
    const read = await board(
      { visual: { table, columns: ["at"] } },
      { filters: [{ filter: "when", column: "at" }] },
      {},
      RANGE,
    );
    const range = (day: string) => q({ when: { from: day, to: day } });
    expect(
      await counts(days, (day) => read({ zone, input: "rows", size: "500", filters: range(day) })),
    ).toEqual(expected);
  });

  test("a date has no zone: it is on its own day for everyone", async () => {
    const day = "2026-11-01";
    const filter = q([{ column: "day", op: "between", value: [day, day] }]);
    for (const source of [
      { visual: { table: "visits", columns: ["day"] } },
      { query: "reports/visits" },
      { visual: { table: "erp/events", columns: ["day"] } },
    ]) {
      const read = await board(source);
      expect((await read({ zone, input: "rows", size: "500", filter })).rows.length).toBe(72);
    }
    const drawn = await board(
      {
        visual: {
          table: "visits",
          groupBy: [{ column: "day", bucket: "day" }],
          measures: [{ fn: "count", as: "n" }],
        },
      },
      {},
      chart,
    );
    const rows = (await drawn({ zone })).rows as { day_day: string; n: number }[];
    expect(new Set(rows.map((row) => row.n))).toEqual(new Set([72]));
  });
});

test("every name of a time zone a browser may send is read, whatever the database calls it", async () => {
  // Chrome, Safari and Node send the names of `Intl` ("Asia/Calcutta"); Firefox sends IANA's own
  // ("Asia/Kolkata"), which are the ones Postgres lists.
  const listed = await sql<{
    name: string;
  }>`select name from pg_timezone_names where name ~ '^[A-Z][A-Za-z_]+/' and name !~ '^(Etc|posix|right)/'`.execute(
    t.db,
  );
  const names = new Set([
    ...Intl.supportedValuesOf("timeZone"),
    ...listed.rows.map((row) => row.name).filter(isTimeZone),
  ]);
  for (const name of ["Asia/Calcutta", "Asia/Kolkata", "Europe/Kiev", "Europe/Kyiv"])
    expect(names).toContain(name);
  const read = await board(
    {
      visual: {
        table: "visits",
        filters: [{ column: "at", op: "between", value: ["2026-10-31", "2026-11-02"] }],
        groupBy: [{ column: "at", bucket: "day" }],
        measures: [{ fn: "count", as: "n" }],
      },
    },
    {},
    chart,
  );
  const wrong: string[] = [];
  for (const zone of names) {
    const all = byDay(zone);
    const expected = ["2026-10-31", "2026-11-01", "2026-11-02"].map((at_day) => ({
      at_day,
      n: all[at_day],
    }));
    const found = await read({ zone }).then(
      (one) => one.rows,
      () => "refused",
    );
    if (JSON.stringify(found) !== JSON.stringify(expected)) wrong.push(zone);
  }
  expect(wrong).toEqual([]);
}, 90_000);

test("a time with no zone in a saved query's SQL is compared as it is written", async () => {
  const read = await board({ query: "reports/visits" });
  const filter = q([{ column: "wall", op: "between", value: ["2026-11-01", "2026-11-01"] }]);
  expect(
    (await read({ zone: "America/Boise", input: "rows", size: "500", filter })).rows.length,
  ).toBe(72);
});

test("the last day of all is a day a filter takes", async () => {
  const filter = q([{ column: "at", op: "lte", value: "9999-12-31" }]);
  for (const source of [{ visual: { table: "visits" } }, { query: "reports/visits" }]) {
    const read = await board(source);
    expect(
      (await read({ zone: "Asia/Tokyo", input: "rows", size: "1000", filter })).rows,
    ).toHaveLength(times.length);
  }
});

test("`last` on a data source's times is the reader's days", async () => {
  const read = await board({
    visual: {
      table: "erp/events",
      columns: ["at"],
      filters: [{ column: "at", op: "last", value: { count: 100, unit: "year" } }],
    },
  });
  const upToNow = (await read({ zone: "America/Boise", input: "rows", size: "1000" })).rows;
  expect(upToNow.length).toBe(
    times.filter(
      (at) => dayIn("America/Boise", at) <= dayIn("America/Boise", new Date().toISOString()),
    ).length,
  );
});

test("a choice's counts are of the rows the page's days leave", async () => {
  const made = await alice.post(`${ws()}/dashboards`, { title: "Choices" });
  const saved = await alice.put(`${ws()}/dashboards/${made.body.id}`, {
    body: {
      widgets: [
        {
          id: "f",
          type: "core/filter",
          at: { x: 0, y: 9, w: 12, h: 2 },
          config: {
            filters: [
              ...RANGE,
              { name: "kind", type: "choice", from: { table: "visits", column: "kind" } },
            ],
          },
        },
        {
          id: "w",
          type: "core/table",
          at: { x: 0, y: 0, w: 12, h: 6 },
          data: {
            rows: {
              source: { visual: { table: "visits" } },
              filters: [
                { filter: "when", column: "at" },
                { filter: "kind", column: "kind" },
              ],
            },
          },
        },
      ],
    },
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const options = await alice.get(
    `${ws()}/filter-options?${new URLSearchParams({ of: "dashboard", path: made.body.id, filter: "kind", zone: "America/Boise", filters: q({ when: { from: "2026-10-01", to: "2026-10-31" } }) })}`,
  );
  const expected = times.filter((at) => {
    const day = dayIn("America/Boise", at);
    return day >= "2026-10-01" && day <= "2026-10-31";
  });
  expect(options.body.counts).toEqual({ a: expected.length, b: 0 });
});
