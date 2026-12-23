import { Database, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type Boards, manifest, startBoards } from "./testing-board.js";

/**
 * What a widget reads is all of it, or says that it is not: the groups of a summary, the names of
 * the rows a reference points to, and the rows a column's filter asks for, however it is typed.
 */

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

let on: Boards;
let externalDb: TestDatabase;
let external: Database;

const DAYS = 400;
const day = (n: number) => new Date(Date.UTC(2023, 0, 1 + n)).toISOString().slice(0, 10);
const chart = { type: "core/chart", config: { mark: "bar" } };
const byDayAndWard = (more: object = {}) => ({
  visual: {
    table: "stays",
    groupBy: [{ column: "day", bucket: "day" }, { column: "ward" }],
    measures: [{ fn: "sum", column: "nights", as: "n" }],
    ...more,
  },
});

async function add(table: string, rows: object[]): Promise<string[]> {
  const ids: string[] = [];
  for (let at = 0; at < rows.length; at += 1000) {
    const added = (await on.alice.post(`${on.ws}/rows/${table}`, {
      rows: rows.slice(at, at + 1000),
    })) as Any;
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    ids.push(...(added.body.items ?? added.body).map((row: { id: string }) => row.id));
  }
  return ids;
}

beforeAll(async () => {
  on = await startBoards([
    manifest("table", "owners", { columns: { name: { type: "text", required: true } } }),
    manifest("table", "stays", {
      columns: {
        owner: { type: "reference", references: "owners" },
        day: { type: "date" },
        ward: { type: "text" },
        nights: { type: "integer" },
      },
    }),
    manifest("table", "ticks", { columns: { n: { type: "integer" } } }),
    manifest("table", "calls", {
      columns: {
        owner: { type: "reference", references: "owners" },
        made: { type: "date" },
        due: { type: "date" },
      },
    }),
    manifest("query", "reports/stays", { sql: "select nights, day from stays" }),
    manifest("data_source", "erp", { connector: "postgres" }),
  ]);
  const owners = await add(
    "owners",
    Array.from({ length: 300 }, (_, n) => ({ name: `Owner ${n}` })),
  );
  // Three wards a day; the first 300 stays are each of another owner.
  await add(
    "stays",
    Array.from({ length: DAYS * 3 }, (_, n) => ({
      day: day(Math.floor(n / 3)),
      ward: "abc"[n % 3],
      nights: (n % 3) + 1,
      ...(owners[n] ? { owner: owners[n] } : {}),
    })),
  );
  externalDb = await createTestDatabase();
  external = new Database({ connectionString: externalDb.connectionString });
  const there = external.router.platform();
  await sql`create table stays (id serial primary key, nights int, day date)`.execute(there);
  await sql`insert into stays (nights, day) select 1 + n % 3, date '2023-01-01' + n / 3 from generate_series(0, 1199) n`.execute(
    there,
  );
  const parsed = new URL(externalDb.connectionString);
  const bound = await on.alice.put(`${on.ws}/data-source-bindings/erp`, {
    config: {
      host: parsed.hostname,
      port: Number(parsed.port),
      database: parsed.pathname.slice(1),
      user: decodeURIComponent(parsed.username),
    },
    password: decodeURIComponent(parsed.password),
  });
  expect(bound.status).toBe(204);
}, 90_000);

afterAll(async () => {
  await on?.t.stop();
  await external?.close();
  await externalDb?.drop();
});

test("a summary of more than 1,000 groups has them all, and says nothing of a cut", async () => {
  const summary = await (await on.board(byDayAndWard(), {}, chart))();
  expect(summary.rows).toHaveLength(DAYS * 3);
  expect(summary.rows.at(-1).day_day).toBe(day(DAYS - 1));
  expect(summary).not.toHaveProperty("cut");
});

test("a summary with a limit of its own is what was asked for, not a cut one", async () => {
  const summary = await (await on.board(byDayAndWard({ limit: 5 }), {}, chart))();
  expect(summary.rows).toHaveLength(5);
  expect(summary).not.toHaveProperty("cut");
});

test("a summary of more groups than a read gives says it is cut", async () => {
  await add(
    "ticks",
    Array.from({ length: 10_001 }, (_, n) => ({ n })),
  );
  const read = await on.board({ sql: "select 'n' || n as name, 1 as one from ticks" }, {}, chart);
  const summary = await read();
  expect(summary.rows).toHaveLength(10_000);
  expect(summary.cut).toBe(true);
});

test("the period before is read whole or said to be cut, with the names only it has, and its undated rows", async () => {
  const [now, before] = (await add("owners", [{ name: "Now" }, { name: "Before" }])) as [
    string,
    string,
  ];
  // Each call is due on a day of its own, so it is a group of its own, and one more has no day.
  const calls = (made: string, owner: string, count: number) =>
    Array.from({ length: count + 1 }, (_, n) => ({
      owner,
      made,
      ...(n === count ? {} : { due: day(n) }),
    }));
  await add("calls", [
    ...calls("2026-03-01", before, 1200),
    ...calls("2026-03-02", now, 1),
    ...calls("2026-03-11", before, 10_001),
    ...calls("2026-03-12", now, 1),
  ]);
  const read = await on.board(
    {
      visual: {
        table: "calls",
        groupBy: [{ column: "due", bucket: "day" }, { column: "owner" }],
        measures: [{ fn: "count", as: "calls" }],
      },
    },
    { filters: [{ filter: "when", column: "made" }] },
    { type: "core/chart", config: { mark: "line", compare: true, compareTo: "when" } },
    [{ name: "when", label: "When", type: "date_range" }],
  );
  const against = async (day: string) => {
    const when = { from: day, to: day };
    const summary = await read({ filters: JSON.stringify({ when }) });
    expect(summary.compared).toEqual(when);
    expect(summary.rows).toHaveLength(2);
    expect(summary.names.owner).toEqual({ [now]: "Now", [before]: "Before" });
    return summary;
  };
  const undated = (rows: Any[]) => rows.filter((row) => row.due_day === null).length;

  const whole = await against("2026-03-02");
  expect(undated(whole.rows)).toBe(1);
  expect(whole.previous).toHaveLength(1201);
  expect(undated(whole.previous)).toBe(1);
  expect(whole).not.toHaveProperty("cut");

  const long = await against("2026-03-12");
  expect(long.previous).toHaveLength(10_000);
  expect(long.cut).toBe(true);
});

test("a page of 1,000 rows has the name of every row its references point to", async () => {
  const read = await on.board({
    visual: {
      table: "stays",
      columns: ["owner"],
      filters: [{ column: "owner", op: "not_null" }],
    },
  });
  const page = await read({ input: "rows", size: "1000" });
  expect(page.rows).toHaveLength(300);
  for (const row of page.rows) expect(page.names.owner[row.owner]).toMatch(/^Owner \d+$/);
});

test.each([
  ["a table", { visual: { table: "stays", columns: ["nights", "day"] } }],
  ["a saved query", { query: "reports/stays" }],
  ["a data source's table", { visual: { table: "erp/stays", columns: ["nights", "day"] } }],
])("%s takes every column filter a person can type", async (_, source) => {
  const read = await on.board(source);
  const nights = async (op: string, value: unknown, column = "nights") => {
    const filter = JSON.stringify([{ column, op, value }]);
    const { rows } = await read({ input: "rows", size: "1000", filter });
    return [...new Set(rows.map((row: Any) => row.nights))].sort();
  };
  // A fraction against whole numbers: from 1.5 is from 2, up to 2.5 is up to 2.
  expect(await nights("gte", 1.5)).toEqual([2, 3]);
  expect(await nights("lte", 2.5)).toEqual([1, 2]);
  expect(await nights("gte", -0.5)).toEqual([1, 2, 3]);
  expect(await nights("between", [1.5, 2.5])).toEqual([2]);
  expect(await nights("between", [1.2, 1.8])).toEqual([]);
  // A range that ends before it begins, as one half typed does, has no rows.
  expect(await nights("between", [50, 1])).toEqual([]);
  expect(await nights("between", ["2023-05-02", "2023-05-01"], "day")).toEqual([]);
  expect(await nights("between", ["2023-05-01", "2023-05-01"], "day")).toEqual([1, 2, 3]);
});

test("a number past what a whole-number column holds is compared, not refused", async () => {
  const read = await on.board({ visual: { table: "stays", columns: ["nights"] } });
  const count = async (op: string) =>
    (
      await read({
        input: "rows",
        size: "10",
        filter: JSON.stringify([{ column: "nights", op, value: 1e30 }]),
      })
    ).rows.length;
  expect(await count("gte")).toBe(0);
  expect(await count("lte")).toBe(10);
});

test("rows deleted by IDs in capitals are gone, and said to be", async () => {
  const [one, two] = (await add("owners", [{ name: "x" }, { name: "y" }])) as [string, string];
  const both = await on.alice.post(`${on.ws}/row-deletions/owners`, { ids: [one.toUpperCase()] });
  expect(both.body).toEqual({ deleted: [one], missing: [] });
  // One row by its own address: it was put back, and answered as not there.
  const single = await on.alice.delete(`${on.ws}/row/${two.toUpperCase()}/owners`);
  expect(single.status).toBeLessThan(300);
  expect((await on.alice.get(`${on.ws}/row/${two}/owners`)).status).toBe(404);
});
