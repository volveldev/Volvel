import { type CompiledQuery, openExternalPostgres } from "@volvel/db";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  aggregateRows,
  type ColumnMeta,
  countRows,
  deleteRow,
  deleteRows,
  findRows,
  getRow,
  insertRows,
  type RowTarget,
  updateRow,
} from "./kernel/data/rows.js";

// The SQL the row layer sends Postgres for a set of representative reads and writes (#589). Written
// before the row layer spoke through a dialect and kept after it: the snapshots are the proof that
// moving Postgres behind the dialect changed no statement. Whitespace is folded, so a statement is
// compared word for word, with its bound values.

vi.mock("@volvel/db", async (original) => ({
  ...(await original<typeof import("@volvel/db")>()),
  newId: () => "00000000-0000-7000-8000-00000000000a",
}));

// A pool to nowhere: nothing connects, because no statement reaches it.
const nowhere = openExternalPostgres({ host: "127.0.0.1", port: 1, database: "x", user: "x" });
afterAll(() => nowhere.destroy());

/** A database that writes down each statement it is sent and answers with one empty row. */
function recording() {
  const sent: { sql: string; parameters: readonly unknown[] }[] = [];
  const executor = nowhere.getExecutor();
  const db = {
    // As a workspace's connection is: a change to JSON opens no transaction of its own.
    isTransaction: true,
    getExecutor: () =>
      new Proxy(executor, {
        get(target, property, receiver) {
          if (property === "executeQuery")
            return async (compiled: CompiledQuery) => {
              sent.push({
                sql: compiled.sql.replace(/\s+/g, " ").trim(),
                parameters: compiled.parameters,
              });
              return { rows: [{}], numAffectedRows: 1n };
            };
          const value = Reflect.get(target, property, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
  };
  // biome-ignore lint/suspicious/noExplicitAny: stands in for a Kysely of any table
  return { db: db as any, sent };
}

const meta = (name: string, type: string, more: Partial<ColumnMeta> = {}): ColumnMeta => ({
  name,
  physicalName: name,
  type,
  required: false,
  hasDefault: false,
  writable: true,
  ...more,
});

const SYSTEM = [
  meta("id", "uuid", { required: true, hasDefault: true, writable: false }),
  meta("created_at", "timestamp", { required: true, hasDefault: true, writable: false }),
  meta("updated_at", "timestamp", { required: true, hasDefault: true, writable: false }),
];

const ID = "0190a6f0-0000-7000-8000-000000000001";
const OTHER = "0190a6f0-0000-7000-8000-000000000002";

/** A workspace's own table, with a column of each type. */
const orders: RowTarget = {
  name: "orders",
  schema: "ws_0190a6f0",
  table: "t_orders",
  key: "id",
  managed: true,
  policy: { type: "owner", column: "owner" },
  resourceId: null,
  display: "title",
  columns: [
    ...SYSTEM,
    meta("title", "text", { required: true }),
    meta("status", "enum", { values: ["open", "shut"], retired: ["old"] }),
    meta("tags", "enum_list", { values: ["a", "b"], retired: ["z"] }),
    meta("total", "number"),
    meta("qty", "integer", { required: true, hasDefault: true }),
    meta("due", "date"),
    meta("data", "json"),
    meta("paid", "boolean"),
    meta("customer", "reference", { references: "customers" }),
    meta("photo", "file"),
    meta("owner", "uuid"),
  ],
};

/** A source's table with no single key, and columns read through conversions. */
const events: RowTarget = {
  name: "events",
  schema: "public",
  table: "events",
  key: null,
  managed: false,
  policy: { type: "open" },
  resourceId: null,
  writes: { insert: true, update: false, delete: false },
  columns: [
    meta("name", "text", { required: true }),
    meta("at", "timestamp", { conversion: "zone" }),
    meta("payload", "json", { conversion: "json", writable: false }),
    meta("amount", "number", { conversion: "numeric", writable: false }),
    meta("kind", "text", { conversion: "text" }),
    meta("shape", "point", { writable: false }),
    meta("flag", "boolean"),
  ],
};

/** A source's table keyed by a whole number. */
const items: RowTarget = {
  name: "items",
  schema: "shop",
  table: "items",
  key: "item_id",
  managed: false,
  policy: { type: "open" },
  resourceId: null,
  writes: { insert: true, update: true, delete: true },
  columns: [
    meta("item_id", "integer", { required: true, hasDefault: true, writable: false }),
    meta("label", "text"),
    meta("price", "number"),
  ],
};

const pointed = {
  customer: { schema: "ws_0190a6f0", table: "t_customers", key: "code", display: "name" },
};

async function sentBy(run: (db: unknown) => Promise<unknown>) {
  const { db, sent } = recording();
  await run(db).catch((error: unknown) =>
    sent.push({ sql: `refused: ${String(error)}`, parameters: [] }),
  );
  return sent;
}

describe("the SQL the row layer sends Postgres", () => {
  const finds: [string, RowTarget, Parameters<typeof findRows>[2]][] = [
    ["a first page", orders, undefined],
    [
      "a page by count, sorted downwards",
      orders,
      { limit: 20, offset: 40, sort: ["-total", "title"] },
    ],
    [
      "a filter of and and or",
      orders,
      {
        filter: {
          and: [
            { column: "title", op: "contains", value: "50%_off\\" },
            {
              or: [
                { column: "qty", op: "gte", value: 3 },
                { column: "status", op: "in", value: ["open", "old"] },
              ],
            },
            { column: "paid", op: "eq", value: true },
            { column: "total", op: "ne", value: null },
          ],
        },
      },
    ],
    [
      "text it does not contain",
      orders,
      { filter: { column: "title", op: "not_contains", value: "x" } },
    ],
    [
      "empty, and not empty",
      orders,
      {
        filter: {
          or: [
            { column: "due", op: "is_null" },
            { column: "data", op: "is_null", value: false },
          ],
        },
      },
    ],
    ["a list that has a value", orders, { filter: { column: "tags", op: "has", value: "z" } }],
    [
      "times, to the millisecond",
      orders,
      {
        filter: {
          and: [
            { column: "created_at", op: "eq", value: "2026-03-01T10:00:00.123Z" },
            { column: "created_at", op: "ne", value: "2026-03-01T10:00:00Z" },
            { column: "updated_at", op: "gt", value: "2026-03-01T10:00:00Z" },
            { column: "updated_at", op: "gte", value: "2026-03-01T10:00:00Z" },
            { column: "updated_at", op: "lt", value: "2026-03-01T10:00:00Z" },
            { column: "updated_at", op: "lte", value: "2026-03-01T10:00:00Z" },
            {
              column: "created_at",
              op: "in",
              value: ["2026-03-01T10:00:00Z", "2026-03-02T10:00:00Z"],
            },
            { column: "due", op: "lt", value: "2026-04-01" },
          ],
        },
      },
    ],
    [
      "a reference by text in the rows it points to",
      orders,
      {
        filter: {
          or: [
            { column: "customer", op: "contains", value: "acme" },
            { column: "customer", op: "not_contains", value: "beta" },
          ],
        },
        pointed,
      },
    ],
    [
      "a reference by key, display or ID",
      orders,
      {
        filter: {
          and: [
            { column: "customer", op: "in", value: ["ACME", ID] },
            { column: "customer", op: "ne", value: "Beta Ltd" },
            { column: "customer", op: "eq", value: OTHER },
          ],
        },
        pointed,
      },
    ],
    [
      "the page after a time",
      orders,
      { sort: ["created_at"], after: ["2026-01-01 00:00:00.123456+00", ID] },
    ],
    ["the page after a row", orders, { after: [ID] }],
    ["the page after text, downwards", orders, { sort: ["-title"], after: ["Widget", ID] }],
    ["the page after an empty value", orders, { sort: ["status"], after: [null, ID] }],
    ["the page after a list", orders, { sort: ["tags"], after: [["a"], ID] }],
    [
      "a source's table with no key",
      events,
      { sort: ["-at"], filter: { column: "kind", op: "eq", value: "x" } },
    ],
    ["a source's table after a key past 2^53", items, { after: ["9007199254740993"], limit: 5 }],
  ];
  for (const [name, target, query] of finds) {
    it(`findRows: ${name}`, async () => {
      expect(await sentBy((db) => findRows(db as never, target, query))).toMatchSnapshot();
    });
  }

  const totals: [string, RowTarget, Parameters<typeof aggregateRows>[2]][] = [
    ["a count", orders, undefined],
    [
      "groups in buckets, every total, sorted",
      orders,
      {
        group: [
          { column: "created_at", bucket: "month" },
          { column: "due", bucket: "week" },
          { column: "status" },
        ],
        measures: [
          { fn: "count" },
          { fn: "sum", column: "total" },
          { fn: "avg", column: "qty" },
          { fn: "min", column: "due" },
          { fn: "max", column: "created_at" },
        ],
        filter: { column: "paid", op: "eq", value: true },
        sort: ["-count", "status"],
        limit: 10,
      },
    ],
    [
      "days and years, a column counted",
      orders,
      {
        group: [
          { column: "updated_at", bucket: "day" },
          { column: "due", bucket: "year" },
        ],
        measures: [{ fn: "count", column: "title" }],
      },
    ],
    [
      "a source's table",
      events,
      { group: [{ column: "at", bucket: "day" }], measures: [{ fn: "max", column: "amount" }] },
    ],
  ];
  for (const [name, target, query] of totals) {
    it(`aggregateRows: ${name}`, async () => {
      expect(await sentBy((db) => aggregateRows(db as never, target, query))).toMatchSnapshot();
    });
  }

  it("getRow and countRows", async () => {
    expect(
      await sentBy(async (db) => {
        await getRow(db as never, orders, ID);
        await getRow(db as never, items, "42");
        await countRows(db as never, orders);
        await countRows(db as never, events);
      }),
    ).toMatchSnapshot();
  });

  it("insertRows", async () => {
    expect(
      await sentBy(async (db) => {
        await insertRows(
          db as never,
          orders,
          [
            {
              title: "One",
              status: "open",
              tags: ["a", "b", "a"],
              data: { a: 1 },
              due: "2026-01-31",
            },
            { title: "Two", qty: null, total: 2.5, paid: false, customer: OTHER },
          ],
          { principalId: ID, all: false },
        );
        await insertRows(
          db as never,
          events,
          [{ name: "x", at: "2026-01-01T00:00:00Z", flag: true }],
          {
            principalId: null,
            all: true,
          },
        );
      }),
    ).toMatchSnapshot();
  });

  it("updateRow", async () => {
    expect(
      await sentBy(async (db) => {
        await updateRow(db as never, orders, ID, { title: "New", data: [1], tags: ["b"] });
        await updateRow(db as never, orders, ID, { status: "shut" });
        await updateRow(db as never, items, "7", { label: "Pen", price: 1.25 });
        await updateRow(db as never, items, "7", {});
      }),
    ).toMatchSnapshot();
  });

  it("deleteRow and deleteRows", async () => {
    expect(
      await sentBy(async (db) => {
        await deleteRow(db as never, orders, ID);
        await deleteRows(db as never, orders, [ID, "not-an-id", OTHER]);
        await deleteRows(db as never, items, ["3", "x", "9007199254740993"]);
        await deleteRows(db as never, orders, ["nothing"]);
      }),
    ).toMatchSnapshot();
  });
});
