import { openExternalMysql } from "@volvel/db";
import {
  createTestMysql,
  sourceEngineMissing,
  type TestSourceDatabase,
} from "@volvel/db/testing-sources";
import { openSourceReader } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { aggregateRows, findRows, type RowTarget } from "./kernel/data/rows.js";
import { describedRowTarget } from "./kernel/data/source-script-reads.js";
import { mysqlSourceTables } from "./kernel/data/sources-mysql.js";

/** MySQL writes a `float` with six digits, and it holds up to nine (#1020). */
const HELD = ["16777216", "1234567", "0.1", "-0.30000004", "3.4e38", "1e-20", "0", null];
/** A `double` that is the same digits must not be shortened to a float's. */
const DOUBLE = 0.10000000149011612;

const missing = await sourceEngineMissing("mysql");

let db: TestSourceDatabase;
let pool: ReturnType<typeof openExternalMysql>;
let target: RowTarget;
const settings = () => ({
  host: db.host,
  port: db.port,
  database: db.database,
  user: db.readUser,
  password: db.readPassword,
  tls: "encrypt" as const,
});

beforeAll(async () => {
  if (missing) return;
  db = await createTestMysql();
  await db.query("create table reading (id int primary key, r float, d double)");
  await db.query(
    `insert into reading values ${HELD.map((value, at) => `(${at + 1}, ${value}, ${DOUBLE})`).join(", ")}`,
  );
  pool = openExternalMysql(settings());
  [target] = (await mysqlSourceTables(pool, db.database)) as [RowTarget];
}, 60_000);
afterAll(async () => {
  await pool?.destroy();
  await db?.drop();
});

const numbers = HELD.map((value) => (value === null ? null : Number(value)));

describe.skipIf(missing)("a MySQL float is read with every digit it holds", () => {
  test("in an extract and in the sample of its preview", async () => {
    const reader = openSourceReader("s", { connector: "mysql", ...settings() });
    const columns = [{ name: "id" }, { name: "r" }, { name: "d" }];
    try {
      const read = [];
      for await (const chunk of reader.read("reading", columns).chunks) read.push(...chunk);
      for (const rows of [read, await reader.sample("reading", columns, 100)]) {
        rows.sort((a, b) => Number(a[0]) - Number(b[0]));
        expect(rows.map((row) => (row[1] == null ? null : Number(row[1])))).toEqual(numbers);
        expect(rows.map((row) => Number(row[2]))).toEqual(HELD.map(() => DOUBLE));
      }
      // The fewest digits that say it, as Postgres writes its own.
      expect(read[2]?.[1]).toBe("0.1");
    } finally {
      await reader.close();
    }
  });

  test("on the source's page", async () => {
    const { items } = await findRows(pool, target, { limit: 100, sort: ["id"] });
    expect(items.map((row) => row.r)).toEqual(numbers);
    expect(items.map((row) => row.d)).toEqual(HELD.map(() => DOUBLE));
  });

  test("for a script, of a source only workers reach", async () => {
    const reader = openSourceReader("s", { connector: "mysql", ...settings() });
    try {
      const [table] = await reader.describe();
      if (!table) throw new Error("The table is not described.");
      const described = describedRowTarget(table, "mysql", db.database);
      const { items } = await findRows(pool, described, { limit: 100, sort: ["id"] });
      expect(items.map((row) => row.r)).toEqual(numbers);
    } finally {
      await reader.close();
    }
  });

  test("in a total, and as what a total is grouped by", async () => {
    const totals = await aggregateRows(pool, target, {
      measures: [
        { fn: "max", column: "r" },
        { fn: "min", column: "r" },
      ],
      filter: { column: "id", op: "in", value: [1, 2] },
    });
    expect(totals.items[0]?.values).toEqual({ "max:r": 16777216, "min:r": 1234567 });
    const groups = await aggregateRows(pool, target, { group: [{ column: "r" }], limit: 100 });
    expect(new Set(groups.items.map((group) => group.by.r))).toEqual(new Set(numbers));
  });
});
