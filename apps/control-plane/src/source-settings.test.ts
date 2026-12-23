import { Database, sql } from "@volvel/db";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { openSourceReader, type SourceReader } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

/**
 * A Postgres source whose database writes values its own way (#1022, #1023): the reader's session
 * says how, so the text is the one the landing casts. The settings are of a database made here.
 */
let made: TestDatabase;
let url: URL;
let db: Database;
const run = (text: string) => sql.raw(text).execute(db.router.platform());
/** Sets, or with no value takes back, a setting of the source's database. */
const setting = (name: string, value?: string) =>
  run(
    `alter database ${url.pathname.slice(1)} ${value === undefined ? `reset ${name}` : `set ${name} = ${value}`}`,
  );

const COLUMNS = ["day", "at", "span", "during", "r", "tenth", "d"];
const EXPECTED = [
  "2026-03-04",
  "2026-03-04 10:00:00+00",
  "1 year 2 mons 3 days 04:05:06",
  '["2026-03-04 10:00:00+00","2026-03-05 10:00:00+00")',
  "1.6777216e+07",
  "0.1",
  "0.30000000000000004",
];

beforeAll(async () => {
  made = await createTestDatabase();
  url = new URL(made.connectionString);
  db = new Database({ connectionString: made.connectionString });
  await run(`create table t (id int primary key, day date, at timestamptz, span interval,
    during tstzrange, r real, tenth real, d float8)`);
  await run(`insert into t values (1, '2026-03-04', '2026-03-04 10:00:00+00',
    '1 year 2 months 3 days 04:05:06', '[2026-03-04 10:00:00+00, 2026-03-05 10:00:00+00)',
    16777216, 0.1, 0.1::float8 + 0.2)`);
});
afterAll(async () => {
  await db?.close();
  await made?.drop();
});

const select = `select ${COLUMNS.map((column) => `"${column}"`).join(", ")} from t`;
const asked = COLUMNS.map((column) => ({
  name: column,
  ...(column === "span" || column === "during" ? { conversion: "text" as const } : {}),
}));
/** The three ways the reader reads values: an extract, its preview, and a statement of the control plane's. */
const WAYS: Record<string, (reader: SourceReader) => Promise<unknown>> = {
  "an extract": async (reader) => {
    for await (const [row] of reader.read("t", asked).chunks) return row;
  },
  "a preview": async (reader) => (await reader.sample("t", asked, 1))[0],
  "a statement": async (reader) =>
    (await reader.select({ sql: select, parameters: [], table: "t" }, { rows: 1, bytes: 10_000 }))
      .rows[0],
};

describe.each([
  ["datestyle", "'SQL, DMY'"],
  ["datestyle", "'German'"],
  ["intervalstyle", "'iso_8601'"],
  // The default of every Postgres before 12.
  ["extra_float_digits", "0"],
  ["timezone", "'Asia/Kolkata'"],
])("a source whose %s is %s", (of, value) => {
  beforeAll(async () => {
    await setting(of, value);
  });
  afterAll(async () => {
    await setting(of);
  });
  test.each(Object.keys(WAYS))("gives each value as the landing reads it, by %s", async (way) => {
    const reader = openSourceReader("s", {
      connector: "postgres",
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.slice(1),
      schema: "public",
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      ssl: false,
    });
    try {
      expect(await WAYS[way]?.(reader)).toEqual(EXPECTED);
    } finally {
      await reader.close();
    }
  });
});
