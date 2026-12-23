import { openExternalMysql, relayedDb } from "@volvel/db";
import { createTestMysql } from "@volvel/db/testing-sources";
import { expect, test } from "vitest";
import { findRows, type RowTarget } from "./kernel/data/rows.js";
import { mysqlSourceTables } from "./kernel/data/sources-mysql.js";

/** The rows of a source's table of one column, when the database writes its values as these texts. */
async function shown(type: "number" | "integer", texts: string[]): Promise<unknown[]> {
  const column = { required: false, hasDefault: false, writable: false };
  const target: RowTarget = {
    name: "readings",
    schema: "public",
    table: "readings",
    key: "id",
    columns: [
      { ...column, name: "id", physicalName: "id", type: "integer" },
      { ...column, name: "value", physicalName: "value", type },
    ],
    managed: false,
    policy: { type: "open" },
    resourceId: null,
    writes: { insert: false, update: false, delete: false },
    connector: "postgres",
  };
  const db = relayedDb("postgres", async () =>
    texts.map((value, at) => ({ id: String(at + 1), value })),
  );
  const { items } = await findRows(db, target, { limit: 100 });
  return items.map((row) => row.value);
}

test("a double is a number, however its database writes it (#1283)", async () => {
  // Postgres's text, MySQL's, and the zeros MySQL writes for a small one.
  expect(
    await shown("number", [
      "1.2345678901234568e+17",
      "1.2345678901234568e17",
      // JavaScript says this one with 15 digits, and Postgres with 17.
      "-5.7639488468497203e+17",
      "-1.7976931348623157e308",
      "2.2250738585072014e-308",
      "0.00000012345678901234566",
      "0.30000000000000004",
      "0",
      "-0.0",
    ]),
  ).toEqual([
    123456789012345680, 123456789012345680, -576394884684972000, -1.7976931348623157e308,
    2.2250738585072014e-308, 1.2345678901234566e-7, 0.30000000000000004, 0, -0,
  ]);
});

test("a number that a double cannot hold is still the text of its database", async () => {
  const past = [
    "9007199254740993",
    "9999999999999999999999999999.9999999999",
    "22925735115.8606511886",
    "0.12345678901234567890",
    "1e400",
    "NaN",
    "Infinity",
  ];
  expect(await shown("number", past)).toEqual(past);
  expect(await shown("integer", ["9007199254740993", "9007199254740991"])).toEqual([
    "9007199254740993",
    9007199254740991,
  ]);
});

test("the bytes of a MySQL source are shown as Postgres shows its own (#1285)", async (context) => {
  const db = await createTestMysql(context);
  const pool = openExternalMysql({
    host: db.host,
    port: db.port,
    database: db.database,
    user: db.readUser,
    password: db.readPassword,
    tls: "encrypt",
  });
  try {
    await db.query("create table files (id int primary key, body blob, sum binary(2))");
    await db.query("insert into files values (1, x'00ABFF', x'0A0B'), (2, x'', null)");
    const [files] = await mysqlSourceTables(pool, db.database);
    const { items } = await findRows(pool, files as RowTarget, { sort: ["id"] });
    expect(items).toEqual([
      { id: 1, body: "\\x00abff", sum: "\\x0a0b" },
      { id: 2, body: "\\x", sum: null },
    ]);
  } finally {
    await pool.destroy();
    await db.drop();
  }
});
