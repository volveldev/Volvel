import { type Kysely, openExternalPostgres, relayedDb, sql } from "@volvel/db";
import { openExternalSqlServer } from "@volvel/db/external-sqlserver";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import {
  createTestMssql,
  sourceEngineMissing,
  type TestMssqlDatabase,
} from "@volvel/db/testing-sources";
import { openSourceReader } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { sqlserverDialect } from "./kernel/data/dialects/sqlserver.js";
import { SQL_COLLATIONS } from "./kernel/data/dialects/sqlserver-collations.js";
import {
  aggregateRows,
  countRows,
  findRows,
  getRow,
  insertRows,
  type RowTarget,
} from "./kernel/data/rows.js";
import { describedTable } from "./kernel/data/source-descriptions.js";
import { describedRowTarget, rowsOfAnswer } from "./kernel/data/source-script-reads.js";
import { sourceTables } from "./kernel/data/sources.js";
import { sqlserverIsolation, sqlserverTables } from "./kernel/data/sources-sqlserver.js";

/**
 * The row layer's SQL Server dialect (decision 0023 §8, #591), held to Postgres's answers: the same
 * rows in a Postgres source and in a SQL Server source, and every read the row layer makes of a
 * source (a page, a filter, a search, a sort, a cursor, totals by day, week, month and year) asked
 * of both. SQL Server is read-only: a write is refused before any SQL.
 */
const missing = await sourceEngineMissing("mssql");

// biome-ignore lint/suspicious/noExplicitAny: a source has no schema known in advance
type AnyDb = Kysely<any>;

let mssql: TestMssqlDatabase;
let pgDb: TestDatabase;
let onMssql: AnyDb;
let onPg: AnyDb;
let msTable: RowTarget;
let pgTable: RowTarget;

const ROWS = Array.from({ length: 240 }, (_, n) => {
  const at = new Date(Date.UTC(2026, 0, 1) + n * 7 * 3_600_000 + n * 1234);
  const names = ["Ñandú", "nandu", "Café 100%", "a_b", "[x]", "plain", null];
  return {
    id: n + 1,
    name: names[n % names.length] ?? null,
    amount: n % 9 === 0 ? null : ((n * 37) % 1000) / 4,
    tries: n % 5,
    flag: n % 3 === 0,
    at: at.toISOString().replace("Z", ""),
    day: at.toISOString().slice(0, 10),
  };
});

const literal = (value: unknown) =>
  value === null
    ? "null"
    : typeof value === "number"
      ? String(value)
      : `'${String(value).replaceAll("'", "''")}'`;

beforeAll(async () => {
  if (missing) return;
  mssql = await createTestMssql();
  pgDb = await createTestDatabase();
  await mssql.query(
    "create table visit (id int primary key, name nvarchar(50), amount decimal(12, 2), tries int, flag bit, at datetime2(6), day date)",
  );
  const msValues = ROWS.map(
    (row) =>
      `(${row.id}, ${row.name === null ? "null" : `N${literal(row.name)}`}, ${literal(row.amount)}, ${row.tries}, ${row.flag ? 1 : 0}, ${literal(row.at)}, ${literal(row.day)})`,
  );
  for (let at = 0; at < msValues.length; at += 100)
    await mssql.query(`insert into visit values ${msValues.slice(at, at + 100).join(", ")}`);
  onPg = openExternalPostgres(
    (() => {
      const url = new URL(pgDb.connectionString);
      return {
        host: url.hostname,
        port: Number(url.port),
        database: url.pathname.slice(1),
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
      };
    })(),
  );
  // A SQL Server time without a zone is read as UTC: Postgres's timestamptz in UTC is its equal.
  await sql`create table visit (id int primary key, name text, amount numeric(12, 2), tries int, flag boolean, at timestamptz, day date)`.execute(
    onPg,
  );
  await sql
    .raw(
      `insert into visit values ${ROWS.map((row) => `(${row.id}, ${literal(row.name)}, ${literal(row.amount)}, ${row.tries}, ${row.flag}, ${literal(`${row.at}Z`)}, ${literal(row.day)})`).join(", ")}`,
    )
    .execute(onPg);
  onMssql = openExternalSqlServer({
    host: mssql.host,
    port: mssql.port,
    database: mssql.database,
    signIn: { kind: "sql-login", user: mssql.readUser, password: mssql.readPassword },
    tls: "encrypt",
  });
  msTable = (await sqlserverTables(onMssql, "dbo")).find(
    (one) => one.name === "visit",
  ) as RowTarget;
  pgTable = (await sourceTables(onPg, "public")).find((one) => one.name === "visit") as RowTarget;
}, 120_000);

afterAll(async () => {
  await onMssql?.destroy();
  await onPg?.destroy();
  await mssql?.drop();
  await pgDb?.drop();
}, 60_000);

describe.skipIf(missing)("the row layer on a SQL Server source", () => {
  test("its tables are read from the catalog, read-only, through the SQL Server type map", () => {
    expect(msTable).toMatchObject({
      name: "visit",
      schema: "dbo",
      key: "id",
      connector: "sqlserver",
      writes: { insert: false, update: false, delete: false },
      readOnly: "Volvel reads SQL Server sources and does not write to them.",
    });
    expect(msTable.columns.map((one) => [one.name, one.type, one.sourceType])).toEqual([
      ["id", "integer", "int"],
      ["name", "text", "nvarchar"],
      ["amount", "number", "decimal"],
      ["tries", "integer", "int"],
      ["flag", "boolean", "bit"],
      ["at", "timestamp", "datetime2"],
      ["day", "date", "date"],
    ]);
    // Postgres's types for the same columns.
    expect(msTable.columns.map((one) => one.type)).toEqual(pgTable.columns.map((one) => one.type));
  });

  test.each([
    ["a page", {}],
    ["a deeper page", { offset: 50, limit: 25 }],
    ["a sort with empty values last", { sort: ["-amount"], limit: 60 }],
    ["a sort upwards", { sort: ["tries"], limit: 100 }],
    ["a sort by the key itself", { sort: ["-id"], limit: 30 }],
    [
      "a search, case-blind and accent-keeping, its % _ [ taken literally",
      { filter: { column: "name", op: "contains", value: "n" } },
    ],
    ["a search for %", { filter: { column: "name", op: "contains", value: "0%" } }],
    ["a search for _", { filter: { column: "name", op: "contains", value: "_" } }],
    ["a search for [", { filter: { column: "name", op: "contains", value: "[x" } }],
    [
      "the rows lacking a text",
      { filter: { column: "name", op: "not_contains", value: "n" }, limit: 300 },
    ],
    [
      "a time compared to the millisecond",
      { filter: { column: "at", op: "gte", value: "2026-01-05T04:00:01.234Z" }, limit: 300 },
    ],
    [
      "a time equal to its millisecond",
      { filter: { column: "at", op: "eq", value: ROWS[10]?.at.slice(0, 23).concat("Z") } },
    ],
    ["a list of values", { filter: { column: "tries", op: "in", value: [1, 3] }, limit: 300 }],
    ["a boolean", { filter: { column: "flag", op: "eq", value: true }, limit: 300 }],
    ["an empty value", { filter: { column: "amount", op: "is_null" }, limit: 300 }],
    [
      "a date range",
      {
        filter: {
          and: [
            { column: "day", op: "gte", value: "2026-02-01" },
            { column: "day", op: "lt", value: "2026-03-01" },
          ],
        },
        limit: 300,
      },
    ],
  ])("%s gives Postgres's rows", async (_, query) => {
    const ms = await findRows(onMssql, msTable, query as never);
    const pg = await findRows(onPg, pgTable, query as never);
    expect(ms).toEqual(pg);
  });

  test("a page after a row, by key and by a time, gives Postgres's rows", async () => {
    for (const sort of [[], ["at"], ["-at"]]) {
      let ms = await findRows(onMssql, msTable, { sort, limit: 40 });
      let pg = await findRows(onPg, pgTable, { sort, limit: 40 });
      for (let page = 0; page < 3; page++) {
        expect(ms.items).toEqual(pg.items);
        expect(ms.nextAfter?.length).toBe(pg.nextAfter?.length);
        ms = await findRows(onMssql, msTable, {
          sort,
          limit: 40,
          after: ms.nextAfter as unknown[],
        });
        pg = await findRows(onPg, pgTable, { sort, limit: 40, after: pg.nextAfter as unknown[] });
      }
    }
  });

  test.each([
    ["the rows counted", {}],
    [
      "by day",
      {
        group: [{ column: "at", bucket: "day" }],
        measures: [{ fn: "count" }, { fn: "sum", column: "amount" }],
      },
    ],
    [
      "by week, from Monday",
      { group: [{ column: "at", bucket: "week" }], measures: [{ fn: "avg", column: "tries" }] },
    ],
    [
      "by month",
      {
        group: [{ column: "day", bucket: "month" }],
        measures: [
          { fn: "max", column: "at" },
          { fn: "min", column: "day" },
        ],
      },
    ],
    [
      "by year",
      { group: [{ column: "at", bucket: "year" }], measures: [{ fn: "sum", column: "tries" }] },
    ],
    [
      "by a value, the biggest first",
      { group: [{ column: "tries" }], measures: [{ fn: "count" }], sort: ["-count"] },
    ],
    ["filtered", { group: [{ column: "flag" }], filter: { column: "tries", op: "gt", value: 2 } }],
  ])("totals %s are Postgres's", async (_, query) => {
    const ms = await aggregateRows(onMssql, msTable, query as never);
    const pg = await aggregateRows(onPg, pgTable, query as never);
    expect(ms).toEqual(pg);
  });

  test("text is sorted and grouped by each database's own collation: the same rows and totals", async () => {
    // Where `[x]` and `Ñandú` sort among the rest is the collation's: the rows are the same ones.
    const byId = (rows: { id?: unknown }[]) =>
      [...rows].sort((a, b) => Number(a.id) - Number(b.id));
    const ms = await findRows(onMssql, msTable, { sort: ["name"], limit: 300 });
    const pg = await findRows(onPg, pgTable, { sort: ["name"], limit: 300 });
    expect(byId(ms.items)).toEqual(byId(pg.items));
    // Empty values last, as Postgres puts them.
    expect(ms.items.slice(-34).every((row) => row.name === null)).toBe(true);
    const query = {
      group: [{ column: "name" }],
      measures: [{ fn: "count" as const, column: "amount" }],
    };
    const byName = (items: { by: Record<string, unknown> }[]) =>
      [...items].sort((a, b) => String(a.by.name).localeCompare(String(b.by.name)));
    const totals = await aggregateRows(onMssql, msTable, query);
    expect(byName(totals.items)).toEqual(byName((await aggregateRows(onPg, pgTable, query)).items));
    expect(totals.items.at(-1)?.by.name).toBeNull();
  });

  test("a row by its key, and the count", async () => {
    expect(await getRow(onMssql, msTable, "17")).toEqual(await getRow(onPg, pgTable, "17"));
    expect(await countRows(onMssql, msTable)).toBe(240);
  });

  test("a write is refused before any SQL, in the words its page says", async () => {
    await expect(
      insertRows(onMssql, msTable, [{ id: 999, name: "x" }], { principalId: null, all: true }),
    ).rejects.toMatchObject({
      statusCode: 409,
      problemCode: "source_read_only",
      message: "Volvel reads SQL Server sources and does not write to them.",
    });
    expect(await countRows(onMssql, msTable)).toBe(240);
  });

  test("how a copy of it is one moment, as the database allows", async () => {
    expect(await sqlserverIsolation(onMssql)).toEqual({
      isolation: "snapshot",
      database: mssql.database,
    });
  });

  test("a statement the control plane compiled gives, through a worker, the rows a direct read gives", async () => {
    // As a script reads a source only workers reach (decision 0024 §9): the same row layer compiles
    // the statement, and the worker's reader runs it and answers its values as text.
    const reader = openSourceReader("ledger", {
      connector: "sqlserver",
      host: mssql.host,
      port: mssql.port,
      database: mssql.database,
      schema: "dbo",
      // The test server signs its own certificate.
      tls: "encrypt",
      signIn: { kind: "sql-login", user: mssql.readUser, password: mssql.readPassword },
    });
    try {
      const [described] = await reader.describe(["visit"]);
      if (!described) throw new Error("not described");
      const target = describedRowTarget(described, "sqlserver", "dbo");
      const through = relayedDb("sqlserver", async (statement) =>
        rowsOfAnswer(
          await reader.select(
            { ...statement, parameters: [...statement.parameters], table: "visit" },
            { rows: 201, bytes: 240 * 1024 },
          ),
          target,
        ),
      );
      for (const query of [
        { limit: 200 },
        { sort: ["-amount"], limit: 60 },
        { filter: { column: "flag", op: "eq", value: true }, limit: 200 },
        { filter: { column: "at", op: "gte", value: "2026-01-05T04:00:01.234Z" }, limit: 200 },
        { filter: { column: "name", op: "contains", value: "n" } },
        { filter: { column: "day", op: "lt", value: "2026-02-01" }, sort: ["at"] },
      ]) {
        const viaWorker = await findRows(through, target, query as never);
        expect(viaWorker.items.length).toBeGreaterThan(0);
        expect(viaWorker).toEqual(await findRows(onMssql, msTable, query as never));
      }
      let viaWorker = await findRows(through, target, { sort: ["at"], limit: 40 });
      let direct = await findRows(onMssql, msTable, { sort: ["at"], limit: 40 });
      expect(viaWorker).toEqual(direct);
      viaWorker = await findRows(through, target, {
        sort: ["at"],
        limit: 40,
        after: viaWorker.nextAfter as unknown[],
      });
      direct = await findRows(onMssql, msTable, {
        sort: ["at"],
        limit: 40,
        after: direct.nextAfter as unknown[],
      });
      expect(viaWorker).toEqual(direct);
      expect(await getRow(through, target, "17")).toEqual(await getRow(onMssql, msTable, "17"));
      // Only a read is run, and what a statement did is rolled back.
      await expect(
        reader.select(
          { sql: "delete from visit", parameters: [], table: "visit" },
          { rows: 1, bytes: 1024 },
        ),
      ).rejects.toThrow('The data source "ledger" only lets its user read.');
      await expect(
        reader.select(
          { sql: "select 1 as one; delete from visit", parameters: [], table: "visit" },
          { rows: 1, bytes: 1024 },
        ),
      ).rejects.toThrow();
      expect(await countRows(onMssql, msTable)).toBe(240);
      // A page of more than its limits says there is more.
      const many = await reader.select(
        { sql: "select id from visit order by id", parameters: [], table: "visit" },
        { rows: 201, bytes: 240 * 1024 },
      );
      expect(many).toMatchObject({ columns: ["id"], more: true });
      expect(many.rows).toHaveLength(201);
    } finally {
      await reader.close();
    }
  });

  /**
   * A `char` or a `varchar` whose collation is named `SQL_…`, SQL Server's default, is ordered by
   * other rules than an `nvarchar`, which a value of a statement is (#1302). A page starts after a
   * value, so the value has to be compared as the column is ordered.
   */
  describe("the next page of a SQL Server table by its text (#1302)", () => {
    const WORDS = [
      ..."CO-OP COOP CO\u00a0OP CON A-B AB AA AC K-9 K1 K9 Z É-1 E1".split(" "),
      "A'C",
      "CO OP",
      "a b-c",
      "a bc",
    ];
    // Four texts by a varchar's rules, and two by an nvarchar's: only the first can be keys.
    const PAIRS = [...WORDS, "ß", "ss", "æ", "ae"];
    const DEFAULT = "SQL_Latin1_General_CP1_CI_AS";
    const KINDS: [name: string, type: string, collation: string, words: string[]][] = [
      ["a varchar", "varchar(20)", DEFAULT, PAIRS],
      ["a char", "char(8)", DEFAULT, PAIRS],
      ["a varchar(max)", "varchar(max)", DEFAULT, PAIRS],
      ["an nvarchar", "nvarchar(20)", DEFAULT, [...WORDS, "日本", "ко-оп"]],
      [
        "another SQL_ collation",
        "varchar(20)",
        "SQL_Latin1_General_CP1251_CS_AS",
        ["ко-оп", "кооп", "конь", "я", "a-b", "ab"],
      ],
      ["a Windows collation", "varchar(20)", "Latin1_General_CI_AS", WORDS],
      [
        "Cyrillic",
        "varchar(20)",
        "Cyrillic_General_CI_AS",
        ["ко-оп", "кооп", "конь", "я", "a-b", "ab"],
      ],
      ["Japanese", "varchar(20)", "Japanese_CI_AS", ["日本", "カ-ナ", "カナ", "a-b", "ab"]],
      [
        "UTF-8",
        "varchar(40)",
        "Latin1_General_100_CI_AS_SC_UTF8",
        [...WORDS, "日本", "😀", "ко-оп"],
      ],
      ["binary order", "varchar(20)", "Latin1_General_BIN2", WORDS],
    ];
    const quoted = (word: string) => `N'${word.replaceAll("'", "''")}'`;

    async function every(db: AnyDb, table: RowTarget, limit: number, query: object = {}) {
      const seen: unknown[] = [];
      let page = await findRows(db, table, { ...query, limit });
      for (let turn = 0; turn < 60; turn += 1) {
        seen.push(...page.items.map((row) => row.n));
        if (page.nextAfter)
          page = await findRows(db, table, { ...query, limit, after: page.nextAfter });
        else if (page.nextOffset !== null)
          page = await findRows(db, table, { ...query, limit, offset: page.nextOffset });
        else break;
      }
      return seen;
    }

    test.each(KINDS)(
      "%s: each row comes once, as a key, sorted, and by a filter written by hand",
      async (_name, type, collation, words) => {
        const name = `t_${KINDS.findIndex((one) => one[0] === _name)}`;
        const asKey = type.includes("max")
          ? ""
          : `create table ${name}_key (code ${type} collate ${collation} primary key, n int);`;
        await mssql.query(
          `create table ${name} (n int primary key, code ${type} collate ${collation}); ${asKey}`,
        );
        for (const [at, word] of words.entries()) {
          const value = `${quoted(word)} collate ${collation}`;
          await mssql.query(
            `insert into ${name} values (${at}, ${value}); ${asKey ? `insert into ${name}_key values (${value}, ${at})` : ""}`,
          );
        }
        const tables = await sqlserverTables(onMssql, "dbo");
        const table = tables.find((one) => one.name === name) as RowTarget;
        const keyed = tables.find((one) => one.name === `${name}_key`);
        const all = words.map((_, at) => at);
        for (const sort of [["code"], ["-code"]]) {
          const whole = (await findRows(onMssql, table, { sort, limit: 200 })).items.map(
            (row) => row.n,
          );
          expect([...whole].sort((a, b) => Number(a) - Number(b))).toEqual(all);
          for (const limit of [1, 2, 3])
            expect(await every(onMssql, table, limit, { sort })).toEqual(whole);
          // A script that pages by hand: the rows past the last value it was given.
          const byHand: unknown[] = [];
          let last: unknown;
          for (let turn = 0; turn <= words.length; turn += 1) {
            const op = sort[0] === "code" ? "gt" : "lt";
            const filter =
              last === undefined ? {} : { filter: { column: "code", op, value: last } };
            const { items } = await findRows(onMssql, table, { sort, limit: 1, ...filter });
            if (!items[0]) break;
            byHand.push(items[0].n);
            last = items[0].code;
          }
          // Two texts that the column's rules hold equal are one step.
          const apart = await sql<{
            n: number;
          }>`select count(distinct code) as n from ${sql.id(name)}`.execute(onMssql);
          expect(byHand).toHaveLength(Number(apart.rows[0]?.n));
        }
        if (!keyed) return;
        const whole = (await findRows(onMssql, keyed, { limit: 200 })).items.map((row) => row.n);
        for (const limit of [1, 2, 5]) expect(await every(onMssql, keyed, limit)).toEqual(whole);
        for (const { code, n } of (await findRows(onMssql, keyed, { limit: 200 })).items)
          expect((await getRow(onMssql, keyed, String(code))).n).toBe(n);
        // A character that the column cannot hold is no row's key, whatever it would be written as.
        if (type === "varchar(20)" && collation === DEFAULT) {
          await mssql.query(`insert into ${name}_key values ('?', 99)`);
          await expect(getRow(onMssql, keyed, "日")).rejects.toThrow();
          expect((await getRow(onMssql, keyed, "?")).n).toBe(99);
        }
      },
      60_000,
    );

    test("through a worker, and by a count of rows when an older worker described the table", async () => {
      await mssql.query(
        `create table by_worker (code varchar(20) primary key, n int); insert into by_worker values ${WORDS.map((word, at) => `(${quoted(word)}, ${at})`).join(", ")}`,
      );
      const reader = openSourceReader("ledger", {
        connector: "sqlserver",
        host: mssql.host,
        port: mssql.port,
        database: mssql.database,
        schema: "dbo",
        tls: "encrypt",
        signIn: { kind: "sql-login", user: mssql.readUser, password: mssql.readPassword },
      });
      try {
        const [given] = await reader.describe(["by_worker"]);
        // As the instance keeps what a worker sent.
        const described = describedTable(JSON.parse(JSON.stringify(given)));
        if (!described) throw new Error("not described");
        const older = {
          ...described,
          columns: described.columns.map(({ collation: _, ...column }) => column),
        };
        for (const [table, byCursor] of [
          [described, true],
          [older, false],
        ] as const) {
          const target = describedRowTarget(table, "sqlserver", "dbo");
          const through = relayedDb("sqlserver", async (statement) =>
            rowsOfAnswer(
              await reader.select(
                { ...statement, parameters: [...statement.parameters], table: "by_worker" },
                { rows: 201, bytes: 240 * 1024 },
              ),
              target,
            ),
          );
          const first = await findRows(through, target, { limit: 2 });
          expect(first.nextAfter !== null).toBe(byCursor);
          const whole = (await findRows(through, target, { limit: 200 })).items.map((row) => row.n);
          expect(whole).toHaveLength(WORDS.length);
          for (const query of [{}, { sort: ["code"] }, { sort: ["-code"] }])
            expect((await every(through, target, 1, query)).sort()).toEqual([...whole].sort());
        }
      } finally {
        await reader.close();
      }
    }, 60_000);

    test("a column of an alias type is on the page and described, for a login that may only read (#1303)", async () => {
      await mssql.query("create type part_code from varchar(20) not null");
      await mssql.query("create type price from decimal(9, 2)");
      await mssql.query(
        "create table aliased (code part_code primary key, cost price, n int); insert into aliased values ('AB-10', 1.25, 1)",
      );
      const table = (await sqlserverTables(onMssql, "dbo")).find(
        (one) => one.name === "aliased",
      ) as RowTarget;
      expect(table.key).toBe("code");
      expect(table.columns.map((one) => [one.name, one.sourceType, one.type])).toEqual([
        ["code", "varchar", "text"],
        ["cost", "decimal", "number"],
        ["n", "int", "integer"],
      ]);
      expect((await findRows(onMssql, table, {})).items).toEqual([
        { code: "AB-10", cost: 1.25, n: 1 },
      ]);
      const reader = openSourceReader("ledger", {
        connector: "sqlserver",
        host: mssql.host,
        port: mssql.port,
        database: mssql.database,
        schema: "dbo",
        tls: "encrypt",
        signIn: { kind: "sql-login", user: mssql.readUser, password: mssql.readPassword },
      });
      try {
        const [described] = await reader.describe(["aliased"]);
        expect(described).toMatchObject({
          key: "code",
          columns: [
            { name: "code", type: "varchar", maxLength: 20 },
            { name: "cost", type: "decimal", precision: 9, scale: 2 },
            { name: "n", type: "int" },
          ],
        });
      } finally {
        await reader.close();
      }
    });

    test("the collations a statement may name are the server's own list", async () => {
      const { rows } = await sql<{ name: string }>`
      select name from sys.fn_helpcollations() where name like 'SQL[_]%'`.execute(onMssql);
      expect(Object.keys(SQL_COLLATIONS).sort()).toEqual(rows.map((row) => row.name).sort());
      const column = { name: "c", physicalName: "c", type: "text", sourceType: "varchar" } as never;
      for (const collation of ["SQL_x collate y); --", "constructor", "SQL_Later_CP1_CI_AS"])
        expect(
          sqlserverDialect.typed?.({ ...(column as object), collation } as never, "a"),
        ).toBeUndefined();
    });
  });
});
