import { type Kysely, openExternalMysql, openExternalPostgres, sql } from "@volvel/db";
import { openExternalSqlServer } from "@volvel/db/external-sqlserver";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import {
  createTestMssql,
  createTestMysql,
  sourceEngineMissing,
  type TestMssqlDatabase,
  type TestSourceDatabase,
} from "@volvel/db/testing-sources";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { deleteRows, findRows, type RowTarget } from "./kernel/data/rows.js";
import { sourceTables } from "./kernel/data/sources.js";
import { mysqlSourceTables } from "./kernel/data/sources-mysql.js";
import { sqlserverTables } from "./kernel/data/sources-sqlserver.js";

/**
 * Next in a table sorted by any column goes on after the last row, whatever that row holds there: a
 * number a double cannot hold is given as text, and so are `infinity` and a day before our era, and
 * the cursor carries what was given. Asked of each engine, with the cursor as JSON, as the API
 * carries it.
 */

// biome-ignore lint/suspicious/noExplicitAny: a source has no schema known in advance
type AnyDb = Kysely<any>;
interface Source {
  db: AnyDb;
  target: RowTarget;
}

const noMysql = await sourceEngineMissing("mysql");
const noMssql = await sourceEngineMissing("mssql");

let pg: TestDatabase;
let mysql: TestSourceDatabase | undefined;
let mssql: TestMssqlDatabase | undefined;
const sources: Record<string, Source> = {};

const IDS = [1, 2, 3, 4, 5, 6];
// The last digits tell the rows apart, past what a double holds; two rows are the same, for the key.
const rows = IDS.map((id) => {
  const step = Math.min(id, 5);
  return `(${id}, ${id}, ${1152921504606846976n + BigInt(step)}, 22925735115.860651188${step})`;
}).join(", ");
const named = (all: RowTarget[]) => all.find((one) => one.name === "paged") as RowTarget;

beforeAll(async () => {
  pg = await createTestDatabase();
  const url = new URL(pg.connectionString);
  const onPg = openExternalPostgres({
    host: url.hostname,
    port: Number(url.port),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  });
  // An enum sorts as it was declared, not by its letters.
  await sql`create type stage as enum ('wait', 'open', 'held', 'done')`.execute(onPg);
  await sql`create table paged (
    id int primary key, small int, big bigint, amount numeric(38, 10),
    ratio double precision, until timestamptz, last_day date, stage stage
  )`.execute(onPg);
  await sql.raw(`insert into paged (id, small, big, amount) values ${rows}`).execute(onPg);
  await sql`update paged set
    ratio = (array[-1.5, 0.1234567890123456, 2.5e300, 'Infinity', 'Infinity', 'NaN']::float8[])[id],
    until = (array['-infinity', '0044-03-15 12:00:00+00 BC', '2026-01-01T00:00:00.123456Z',
      '12026-01-01', 'infinity', 'infinity']::timestamptz[])[id],
    last_day = (array['-infinity', '0044-03-15 BC', '2026-01-01', '12026-01-01', 'infinity',
      'infinity']::date[])[id],
    stage = (array['wait', 'open', 'open', 'held', 'done', 'done']::stage[])[id]`.execute(onPg);
  sources.postgres = { db: onPg, target: named(await sourceTables(onPg, "public")) };

  const made = "id int primary key, small int, big bigint, amount decimal(38, 10)";
  if (!noMysql) {
    mysql = await createTestMysql();
    await mysql.query(`create table paged (${made})`);
    await mysql.query(`insert into paged values ${rows}`);
    // These two sort by a value's place in the list, and compare by its letters.
    await mysql.query(
      "alter table paged add stage enum('wait', 'open', 'held', 'done'), add days set('sun', 'mon', 'fri')",
    );
    await mysql.query(
      "update paged set stage = elt(id, 'wait', 'open', 'open', 'held', 'done', null), days = elt(id, 'sun', 'mon', 'sun,mon', 'fri', 'mon,fri', null)",
    );
    const db = openExternalMysql({
      host: mysql.host,
      port: mysql.port,
      database: mysql.database,
      user: mysql.readUser,
      password: mysql.readPassword,
      tls: "encrypt",
    });
    sources.mysql = { db, target: named(await mysqlSourceTables(db, mysql.database)) };
  }
  if (!noMssql) {
    mssql = await createTestMssql();
    await mssql.query(`create table paged (${made}); insert into paged values ${rows}`);
    const db = openExternalSqlServer({
      host: mssql.host,
      port: mssql.port,
      database: mssql.database,
      signIn: { kind: "sql-login", user: mssql.readUser, password: mssql.readPassword },
      tls: "encrypt",
    });
    sources.sqlserver = { db, target: named(await sqlserverTables(db, "dbo")) };
  }
}, 120_000);

afterAll(async () => {
  for (const one of Object.values(sources)) await one.db.destroy();
  await pg?.drop();
  await mysql?.drop();
  await mssql?.drop();
}, 60_000);

/** Every ID met by following Next, two rows a page. */
async function paged(engine: string, sort: string): Promise<unknown[]> {
  const { db, target } = sources[engine] as Source;
  const ids: unknown[] = [];
  let after: unknown[] | undefined;
  for (let page = 0; page < 5; page += 1) {
    const found = await findRows(db as never, target, {
      sort: [sort],
      limit: 2,
      ...(after ? { after } : {}),
    });
    ids.push(...found.items.map((row) => row.id));
    if (!found.nextAfter) return ids;
    after = JSON.parse(JSON.stringify(found.nextAfter));
  }
  return [...ids, "and on"];
}

describe.each([
  ["postgres", false],
  ["mysql", noMysql],
  ["sqlserver", noMssql],
] as const)("Next in a sorted table: %s", (engine, missing) => {
  test.skipIf(missing).each(["small", "big", "amount"])("by %s, up and down", async (column) => {
    expect(await paged(engine, column)).toEqual(IDS);
    // The two that are the same keep the order of their keys.
    const down = column === "small" ? [6, 5, 4, 3, 2, 1] : [5, 6, 4, 3, 2, 1];
    expect(await paged(engine, `-${column}`)).toEqual(down);
  });
});

test.each(["ratio", "until", "last_day", "stage"])(
  "Next in Postgres past infinity, a far day, one before our era and an enum: by %s",
  async (column) => {
    expect(await paged("postgres", column)).toEqual(IDS);
  },
);

test.skipIf(noMysql).each(["stage", "days"])(
  "Next in MySQL by a list's place: %s",
  async (column) => {
    expect(await paged("mysql", column)).toEqual(IDS);
    expect(await paged("mysql", `-${column}`)).toEqual(
      column === "stage" ? [5, 4, 2, 3, 1, 6] : [5, 4, 3, 2, 1, 6],
    );
  },
);

test("a cursor that holds no value of the column is refused", async () => {
  const { db, target } = sources.postgres as Source;
  for (const [sort, value] of [
    ["big", "1; drop table paged"],
    ["amount", "lots"],
    ["until", "tomorrow"],
    ["last_day", "today"],
  ] as const) {
    await expect(
      findRows(db as never, target, { sort: [sort], after: [value, 1] }),
    ).rejects.toThrow("The cursor is not valid.");
  }
});

test("a row deleted by its key written another way is said to be deleted", async () => {
  const { db, target } = sources.postgres as Source;
  await sql`create table keyed (id uuid primary key)`.execute(db);
  await sql`insert into keyed values ('0f6b6d2e-4a8e-4d0c-9a51-0c5e8f1d2a3b')`.execute(db);
  const keyed = (await sourceTables(db as never, "public")).find((one) => one.name === "keyed");
  expect(
    await deleteRows(db as never, keyed as RowTarget, ["0F6B6D2E-4A8E-4D0C-9A51-0C5E8F1D2A3B"]),
  ).toEqual({ deleted: ["0f6b6d2e-4a8e-4d0c-9a51-0c5e8f1d2a3b"], missing: [] });
  expect(await deleteRows(db as never, target, ["006", "7"])).toEqual({
    deleted: ["6"],
    missing: ["7"],
  });
});
