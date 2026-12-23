import { gunzipSync } from "node:zlib";
import { type Kysely, openExternalMysql, openExternalPostgres, relayedDb, sql } from "@volvel/db";
import { openExternalSqlServer } from "@volvel/db/external-sqlserver";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import {
  createTestMssql,
  createTestMysql,
  sourceEngineMissing,
  type TestSourceDatabase,
} from "@volvel/db/testing-sources";
import {
  conversionSql,
  float32Text,
  type SourceTypeAnswer,
  sourceColumnType,
  sourceTypeLine,
} from "@volvel/manifest";
import { fc, runs } from "@volvel/manifest/testing";
import {
  type LandingTransport,
  openSourceReader,
  runExtract,
  type ServedSource,
  type SourceTable,
} from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SQL_TYPE } from "./kernel/data/apply.js";
import { type FindQuery, findRows, type RowTarget } from "./kernel/data/rows.js";
import { describedRowTarget, rowsOfAnswer } from "./kernel/data/source-script-reads.js";
import { sourceTables } from "./kernel/data/sources.js";
import { mysqlSourceTables } from "./kernel/data/sources-mysql.js";
import { sqlserverTables } from "./kernel/data/sources-sqlserver.js";

/**
 * The three kinds of data source against each other (#661; decision 0023 §7): the same table, with
 * the same values, in Postgres, MySQL and SQL Server is described, copied and shown as the same
 * rows. For the types they share, the other engines say what a value becomes, not a list. What may
 * differ is read from the type map's own notes. The job "Unit tests against MySQL and SQL Server"
 * runs it; it is skipped where either is not running.
 *
 * A new source connector joins `ENGINES`. A new type in a map joins `TYPES`, and `KINDS` when each
 * engine has one like it.
 */
const ENGINES = ["postgres", "mysql", "sqlserver"] as const;
type Engine = (typeof ENGINES)[number];
type PerEngine<T> = Record<Engine, T>;
const missing = (await sourceEngineMissing("mysql")) ?? (await sourceEngineMissing("mssql"));

// ----- The databases -----

// biome-ignore lint/suspicious/noExplicitAny: an external database has no schema known in advance
type AnyDb = Kysely<any>;
interface Open {
  served: ServedSource;
  pool: AnyDb;
  schema: string;
  run(statement: string): Promise<unknown>;
  tables(): Promise<RowTarget[]>;
}
let open: PerEngine<Open>;
let postgres: TestDatabase | undefined;
let mysql: TestSourceDatabase | undefined;
let sqlserver: TestSourceDatabase | undefined;

beforeAll(async () => {
  if (missing) return;
  const pg = await createTestDatabase();
  postgres = pg;
  const my = await createTestMysql();
  mysql = my;
  const ms = await createTestMssql();
  sqlserver = ms;
  const url = new URL(pg.connectionString);
  const toPostgres = {
    host: url.hostname,
    port: Number(url.port),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ssl: false,
  };
  const toMysql = {
    host: my.host,
    port: my.port,
    database: my.database,
    user: my.readUser,
    password: my.readPassword,
    // The test servers sign their own certificates.
    tls: "encrypt" as const,
  };
  const toSqlServer = {
    host: ms.host,
    port: ms.port,
    database: ms.database,
    tls: "encrypt" as const,
    signIn: { kind: "sql-login" as const, user: ms.readUser, password: ms.readPassword },
  };
  // Settings of the source's own, which must change nothing that is read: a zone, and the way that
  // days, spans and numbers are written. MySQL's are the whole server's, which other tests use.
  const own = openExternalPostgres(toPostgres);
  for (const setting of [
    "timezone = 'Asia/Kolkata'",
    "datestyle = 'German'",
    "intervalstyle = 'iso_8601'",
    "extra_float_digits = 0",
  ])
    await sql.raw(`alter database ${toPostgres.database} set ${setting}`).execute(own);
  await own.destroy();
  await ms.query(`alter login [${ms.readUser}] with default_language = [Français]`);
  const pools = {
    postgres: openExternalPostgres({ ...toPostgres, real: float32Text }),
    mysql: openExternalMysql(toMysql),
    sqlserver: openExternalSqlServer(toSqlServer),
  };
  open = {
    postgres: {
      served: { connector: "postgres", schema: "public", ...toPostgres },
      pool: pools.postgres,
      schema: "public",
      run: (statement) => sql.raw(statement).execute(pools.postgres),
      tables: () => sourceTables(pools.postgres, "public"),
    },
    mysql: {
      served: { connector: "mysql", ...toMysql },
      pool: pools.mysql,
      schema: my.database,
      run: (statement) => my.query(statement),
      tables: () => mysqlSourceTables(pools.mysql, my.database),
    },
    sqlserver: {
      served: { connector: "sqlserver", schema: "dbo", ...toSqlServer },
      pool: pools.sqlserver,
      schema: "dbo",
      run: (statement) => ms.query(statement),
      tables: () => sqlserverTables(pools.sqlserver, "dbo"),
    },
  };
}, 120_000);

afterAll(async () => {
  await Promise.all(Object.values(open ?? {}).map((one) => one.pool.destroy()));
  await postgres?.drop();
  await mysql?.drop();
  await sqlserver?.drop();
}, 60_000);

// ----- Values, as each engine writes them -----

const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;
const FLOATS = /^(float|real|double)/;
/** Bytes are given as their hex. */
const BYTES = /binary|blob|image|bytea/;
/**
 * A number that the engine reads as a double, not first as a decimal. With 17 digits: of the fewest
 * that say a double, SQL Server reads one in a thousand as the double beside it.
 */
const float = (value: string) => Number(value).toExponential(16).replace("e+", "e");

/** A value as a literal of a column's type. */
const LITERAL: PerEngine<(type: string, value: string) => string> = {
  postgres: (type, value) => quoted(BYTES.test(type) ? `\\x${value}` : value),
  mysql: (type, value) => {
    if (BYTES.test(type)) return `x'${value}'`;
    if (/^bit\b/.test(type)) return `b'${Number(value).toString(2)}'`;
    if (FLOATS.test(type)) return float(value);
    if (type === "point") return `st_geomfromtext('${value}')`;
    return quoted(value.replaceAll("\\", "\\\\"));
  },
  sqlserver: (type, value) => {
    if (BYTES.test(type)) return `0x${value}`;
    if (FLOATS.test(type)) return float(value);
    // With the `T`, it is read the same whatever the language of the session.
    const text = /^(small)?datetime/.test(type) ? value.replace(" ", "T") : value;
    return `cast(N${quoted(text)} as ${type.replace(/ null$/, "")})`;
  },
};

// ----- The types the engines share -----

/** A type of each engine for the same values, which the maps give the same column type. */
interface Kind {
  types: PerEngine<string>;
  values: fc.Arbitrary<string>;
  /** The zone its times are read in (`extract.zones`). */
  zone?: string;
}

const oneOf = (edges: string[], ...others: fc.Arbitrary<string>[]) =>
  fc.oneof(fc.constantFrom(...edges), ...others);
const whole = (min: bigint, max: bigint) =>
  oneOf([min, min + 1n, max - 1n, max].map(String), fc.bigInt({ min, max }).map(String));
/** A number of `digits` digits, `scale` of them after the point. */
const decimal = (digits: number, scale: number) => {
  const max = 10n ** BigInt(digits) - 1n;
  const units = fc.oneof(fc.constantFrom(-max, -1n, 0n, 1n, max), fc.bigInt({ min: -max, max }));
  return units.map((one) => {
    const text = String(one < 0n ? -one : one).padStart(scale + 1, "0");
    return `${one < 0n ? "-" : ""}${text.slice(0, -scale)}.${text.slice(-scale)}`;
  });
};
/** Not 0, and nearer to it than `least`: SQL Server holds none, and MySQL writes them its own way. */
const tooSmall = (value: number, least: number) => value !== 0 && Math.abs(value) < least;
const numbers = (values: fc.Arbitrary<number>, least: number) =>
  values
    .filter((value) => !tooSmall(value, least))
    // One 0: `-0` is the same number, and MySQL does not keep its sign.
    .map((value) => String(value === 0 ? 0 : value).replace("e+", "e"));
const day = (from: string, to: string) =>
  fc
    .date({
      min: new Date(`${from}T00:00:00Z`),
      max: new Date(`${to}T00:00:00Z`),
      noInvalidDate: true,
    })
    .map((date) => date.toISOString().slice(0, 10));
const pad = (value: number, width = 2) => String(value).padStart(width, "0");
const clock = fc
  .tuple(fc.nat(23), fc.nat(59), fc.nat(59), fc.nat(999_999))
  .map(([h, m, s, us]) => `${pad(h)}:${pad(m)}:${pad(s)}.${pad(us, 6)}`);
const time = (days: fc.Arbitrary<string>) => fc.tuple(days, clock).map((both) => both.join(" "));
const HARD_WORDS = [
  ...["", " ", "a ", " a", "ñ 🐶", "日本語", "O'Hara", 'say "hi"', "a\\b\\n", "a\r\nb", "\t"],
  ...["NULL", "\\N", "a,b"],
];
/** Text of every sort, but for the character 0, which Postgres holds in no text. */
const words = (maxLength: number) =>
  oneOf(
    HARD_WORDS,
    fc.string({ unit: "binary", maxLength }).filter((text) => !text.includes("\0")),
  )
    // SQL Server counts a character past U+FFFF as two.
    .filter((text) => text.length <= maxLength);

/** Zones whose clocks change by an hour and by half an hour, on those days, and one that has none. */
const ZONES: Record<string, string[]> = {
  "Europe/Madrid": ["2026-03-29", "2026-10-25"],
  "America/New_York": ["2026-03-08", "2026-11-01"],
  "Australia/Lord_Howe": ["2026-04-05", "2026-10-04"],
  "Asia/Kolkata": ["2026-06-01"],
};
const WALL = { postgres: "timestamp(6)", mysql: "datetime(6)", sqlserver: "datetime2(6)" };

const KINDS: Record<string, Kind> = {
  small: {
    types: { postgres: "smallint", mysql: "smallint", sqlserver: "smallint" },
    values: whole(-(2n ** 15n), 2n ** 15n - 1n),
  },
  tiny: {
    types: { postgres: "smallint", mysql: "tinyint unsigned", sqlserver: "tinyint" },
    values: whole(0n, 255n),
  },
  int: {
    types: { postgres: "integer", mysql: "int", sqlserver: "int" },
    values: whole(-(2n ** 31n), 2n ** 31n - 1n),
  },
  big: {
    types: { postgres: "bigint", mysql: "bigint", sqlserver: "bigint" },
    values: whole(-(2n ** 63n), 2n ** 63n - 1n),
  },
  flag: {
    types: { postgres: "boolean", mysql: "tinyint(1)", sqlserver: "bit" },
    values: fc.constantFrom("0", "1"),
  },
  bit: {
    types: { postgres: "boolean", mysql: "bit(1)", sqlserver: "bit" },
    values: fc.constantFrom("0", "1"),
  },
  double: {
    types: { postgres: "double precision", mysql: "double", sqlserver: "float" },
    values: oneOf(
      ["0", "0.1", "0.30000000000000004", "2.2250738585072014e-308", "1.7976931348623157e308"],
      numbers(fc.double({ noNaN: true, noDefaultInfinity: true }), 2.2250738585072014e-308),
      // The digits a person writes, which few doubles have.
      numbers(fc.double({ noNaN: true, min: -1e20, max: 1e20 }).map(Math.fround), 1e-30),
    ),
  },
  real: {
    types: { postgres: "real", mysql: "float", sqlserver: "real" },
    values: oneOf(
      ["0", "0.1", "16777216", "3.4028234e38", "1.17549435e-38"],
      numbers(
        fc.float({ noNaN: true, min: Math.fround(-3.4e38), max: Math.fround(3.4e38) }),
        1.17549435e-38,
      ),
    ),
  },
  decimal: {
    types: { postgres: "numeric(38,10)", mysql: "decimal(38,10)", sqlserver: "decimal(38,10)" },
    values: decimal(38, 10),
  },
  price: {
    types: { postgres: "numeric(19,4)", mysql: "decimal(19,4)", sqlserver: "money" },
    values: decimal(18, 4),
  },
  text: {
    types: { postgres: "text", mysql: "longtext", sqlserver: "nvarchar(max)" },
    values: fc.oneof(words(60), fc.constantFrom("ñ".repeat(9_000), "🐶ñ".repeat(30_000))),
  },
  varchar: {
    types: { postgres: "varchar(40)", mysql: "varchar(40)", sqlserver: "nvarchar(40)" },
    values: words(40),
  },
  latin: {
    types: {
      postgres: "varchar(40)",
      mysql: "varchar(40) character set latin1",
      sqlserver: "varchar(40)",
    },
    values: fc.string({ unit: fc.constantFrom(..."aZ9 ñéÜ€'\"\\,"), maxLength: 40 }),
  },
  char: {
    types: { postgres: "char(8)", mysql: "char(8)", sqlserver: "nchar(8)" },
    // SQL Server counts a character past U+FFFF as two, so it adds fewer spaces after one.
    values: words(8).filter((text) => !/[\ud800-\udfff]/.test(text)),
  },
  date: {
    types: { postgres: "date", mysql: "date", sqlserver: "date" },
    values: oneOf(["1000-01-01", "2000-02-29", "9999-12-31"], day("1000-01-01", "9999-12-31")),
  },
  wall: {
    types: WALL,
    values: oneOf(
      ["1000-01-01 00:00:00.000000", "9999-12-31 23:59:59.999999"],
      time(day("1000-01-01", "9999-12-31")),
    ),
  },
  datetime: {
    types: { postgres: "timestamp(3)", mysql: "datetime(3)", sqlserver: "datetime" },
    // SQL Server shows the thousandths of a `datetime` as one that ends in 0, 3 or 7.
    values: fc
      .tuple(day("1753-01-01", "9999-12-31"), clock, fc.constantFrom("0", "3", "7"))
      .map(([on, at, last]) => `${on} ${at.slice(0, 11)}${last}`),
  },
  moment: {
    types: {
      postgres: "timestamptz(6)",
      mysql: "timestamp(6) null",
      sqlserver: "datetimeoffset(6)",
    },
    values: oneOf(
      ["1970-01-01 00:00:01.000000+00:00", "2038-01-19 03:14:07.999999+00:00"],
      fc
        .tuple(time(day("1970-01-02", "2038-01-17")), fc.constantFrom("+00:00", "+05:30", "-09:00"))
        .map((both) => both.join("")),
    ),
  },
  ...Object.fromEntries(
    Object.entries(ZONES).map(([zone, days]): [string, Kind] => [
      `wall in ${zone}`,
      // From 1971: Postgres and Node do not know the same changes of clocks before 1970.
      {
        types: WALL,
        zone,
        values: time(fc.oneof(fc.constantFrom(...days), day("1971-01-01", "2037-12-31"))),
      },
    ]),
  ),
};

const WAYS = ["copied", "on its page", "read by a worker"] as const;
type Way = (typeof WAYS)[number];

/**
 * What the property found and is not fixed yet, by its issue: where an engine's value differs from
 * Postgres's, and a value that shows it. The property leaves out those cells alone, and a test
 * that is skipped until the issue is closed tries `value`. To fix one: take its line out, which
 * does both.
 */
interface Known {
  issue: number;
  kind: string;
  engine: Engine;
  ways: readonly Way[];
  value: string;
  shows: (value: string) => boolean;
}
const SHOWN = ["on its page", "read by a worker"] as const;
/** A 32-bit float whose fewest digits are more than MySQL writes, or are not a double's. */
const notShort = (value: string) =>
  Number(Number(value).toPrecision(6)) !== Math.fround(Number(value));
const KNOWN: Known[] = [
  // MySQL writes six digits of a `float`, and SQL Server's `real` is copied as a double.
  { issue: 1020, kind: "real", engine: "mysql", ways: WAYS, value: "16777216", shows: notShort },
  {
    issue: 1020,
    kind: "real",
    engine: "sqlserver",
    ways: ["copied"],
    value: "0.1",
    shows: notShort,
  },
  // Fixed with #1021: digits taken off here alone make Next repeat rows.
  { issue: 1021, kind: "real", engine: "sqlserver", ways: SHOWN, value: "0.1", shows: notShort },
  {
    issue: 1282,
    kind: "char",
    engine: "mysql",
    ways: WAYS,
    value: "ab",
    shows: (value) => value.length < 8 || value.endsWith(" "),
  },
  {
    issue: 1284,
    kind: "datetime",
    engine: "sqlserver",
    ways: WAYS,
    value: "2026-01-31 10:00:00.007",
    shows: (value) => !value.endsWith("0"),
  },
];

// ----- A table, made in each engine and read in every way -----

interface Column {
  kind: string;
  values: (string | null)[];
}
type Cells = (string | null)[][];
/** What an engine's table was read as: how its columns are described, and its rows by each way. */
interface Read {
  answers: SourceTypeAnswer[];
  ways: Record<Way, Cells>;
}

/** A landing that keeps what lands: every field of its CSV is quoted, and a null is an empty one. */
function keeping(columns: { name: string; type: string }[], rows: Cells): LandingTransport {
  return {
    open: async () => ({
      session: "s",
      columns,
      limits: { rows: 1e6, megabytes: 100, chunkRows: 1e4, chunkBytes: 4e6, inFlight: 1 },
    }),
    chunk: async (_session, _sequence, body) => {
      const lines: Cells = [[]];
      const csv = gunzipSync(body).toString("utf8");
      for (const [, text, end] of csv.matchAll(/(?:"((?:[^"]|"")*)")?([,\n])/g)) {
        lines.at(-1)?.push(text === undefined ? null : text.replaceAll('""', '"'));
        if (end === "\n") lines.push([]);
      }
      // Its header, and what follows its last line, are no rows.
      rows.push(...lines.slice(1, -1));
      return { taken: true };
    },
    commit: async () => {},
    abort: async () => {},
  };
}

/** Copies a table by the worker's extract, and gives its rows as a table of the platform holds them. */
async function copied(
  engine: Engine,
  table: SourceTable,
  zones: (string | undefined)[] = [],
): Promise<Cells> {
  const columns = table.columns.flatMap((column, at) => {
    const { type, conversion } = sourceColumnType(column, engine);
    if (type === null) return [];
    const read = conversion === "zone" ? { zone: zones[at] ?? "UTC" } : conversion;
    return [{ name: column.name, type: SQL_TYPE[type], ...(read ? { conversion: read } : {}) }];
  });
  const rows: Cells = [];
  await runExtract(
    {
      source: "s",
      model: "m",
      table: table.name,
      columns: columns.map(({ type: _, ...column }) => ({ ...column, as: column.name })),
    },
    open[engine].served,
    keeping(columns, rows),
  );
  const cells = columns.map(({ type }, at) => sql`(r->>${sql.lit(at)})::${sql.raw(type)}::text`);
  const held = await sql<{ cells: (string | null)[] }>`
    select array[${sql.join(cells)}] as cells
    from jsonb_array_elements(${JSON.stringify(rows)}::jsonb) as r order by (r->>0)::bigint
  `.execute(open.postgres.pool);
  return held.rows.map((row) => row.cells.slice(1));
}

/** The rows of a table's page, each value as JSON. */
async function shown(db: AnyDb, target: RowTarget): Promise<Cells> {
  const { items } = await findRows(db, target, { limit: 200, sort: ["id"] });
  return items.map((row) =>
    target.columns
      .filter((column) => column.name !== "id")
      .map((column) => (row[column.name] === null ? null : JSON.stringify(row[column.name]))),
  );
}

const pageOf = async (engine: Engine, name: string) => {
  const target = (await open[engine].tables()).find((one) => one.name === name);
  if (!target) throw new Error(`${engine} does not list ${name}.`);
  return shown(open[engine].pool, target);
};

type Reader = ReturnType<typeof openSourceReader>;
let made = 0;

/** Makes a table of a key `id` and the columns `c0`, `c1`, …, and drops it after `work`. */
async function withTable<T>(
  engine: Engine,
  columns: { type: string; values: (string | null)[] }[],
  work: (table: SourceTable, reader: Reader) => Promise<T>,
  before = "",
): Promise<T> {
  const { run, served } = open[engine];
  made += 1;
  const name = `t_${made}`;
  const reader = openSourceReader("s", served);
  const declared = columns.map(({ type }, at) => `, c${at} ${type}`).join("");
  await run(`create table ${name} (id int primary key${declared})`);
  try {
    // SQL Server gives a rowversion itself.
    const filled = columns.flatMap((column, at) =>
      column.type === "rowversion" ? [] : [{ ...column, name: `c${at}` }],
    );
    const rows = (columns[0]?.values ?? []).map((_, row) => {
      const cells = filled.map(({ type, values }) => {
        const value = values[row] ?? null;
        return value === null ? "null" : LITERAL[engine](type, value);
      });
      return `(${[row, ...cells].join(", ")})`;
    });
    const names = ["id", ...filled.map((column) => column.name)].join(", ");
    if (rows.length > 0)
      await run(`${before}insert into ${name} (${names}) values ${rows.join(", ")}`);
    const [table] = await reader.describe([name]);
    if (!table) throw new Error(`${engine} does not describe ${name}.`);
    return await work(table, reader);
  } finally {
    await reader.close();
    await run(`drop table ${name}`);
  }
}

async function read(engine: Engine, columns: Column[]): Promise<Read> {
  const kinds = columns.map((column) => KINDS[column.kind] as Kind);
  const typed = columns.map(({ values }, at) => ({
    type: (kinds[at] as Kind).types[engine],
    values,
  }));
  return withTable(engine, typed, async (table, reader) => {
    const described = describedRowTarget(table, engine, open[engine].schema);
    const through = relayedDb(engine, async ({ sql: statement, parameters }) =>
      rowsOfAnswer(
        await reader.select(
          { sql: statement, parameters: [...parameters], table: table.name },
          { rows: 201, bytes: 4_000_000 },
        ),
        described,
      ),
    );
    return {
      answers: table.columns.slice(1).map((column) => sourceColumnType(column, engine)),
      ways: {
        copied: await copied(engine, table, [undefined, ...kinds.map((kind) => kind.zone)]),
        "on its page": await pageOf(engine, table.name),
        "read by a worker": await shown(through, described),
      },
    };
  });
}

// ----- What may differ, by the notes of the map -----

/** A value as far as the notes of its column say that it is kept. */
function kept(value: string | null, notes: SourceTypeAnswer["note"][]): unknown {
  // A type that no column holds is kept as its engine's own text.
  if (value !== null && notes.includes("as-text")) return "its own text";
  if (value !== null && notes.includes("numeric"))
    return Number(Number(value.replaceAll('"', "")).toPrecision(15));
  return value;
}

/** A worker cuts a longer text of a page (decision 0024 §3), and the page of a direct read does not. */
const CUT_BY_A_WORKER = 16 * 1024;

/** Each way in which the engines do not agree on a table, in words, but for those `KNOWN`. */
async function differences(columns: Column[], known = KNOWN): Promise<string[]> {
  const reads = new Map(
    await Promise.all(
      ENGINES.map(async (engine) => [engine, await read(engine, columns)] as const),
    ),
  );
  const same = reads.get("postgres") as Read;
  const found: string[] = [];
  for (const [at, column] of columns.entries()) {
    const { types } = KINDS[column.kind] as Kind;
    const notes = [...reads.values()].map((one) => one.answers[at]?.note);
    for (const [engine, one] of reads) {
      const type = `${engine} ${types[engine]}`;
      if (one.answers[at]?.type !== same.answers[at]?.type)
        found.push(
          `${type} becomes ${one.answers[at]?.type}, and postgres ${types.postgres} ${same.answers[at]?.type}`,
        );
      for (const [row, value] of column.values.entries()) {
        const [direct, through] = SHOWN.map((way) => one.ways[way][row]?.[at] ?? null);
        if (direct !== through && (value?.length ?? 0) < CUT_BY_A_WORKER)
          found.push(
            `${type} ${JSON.stringify(value)} is ${direct} on its page, and ${through} read by a worker`,
          );
      }
      for (const way of WAYS)
        for (const [row, value] of column.values.entries()) {
          const here = one.ways[way][row]?.[at] ?? null;
          const there = same.ways[way][row]?.[at] ?? null;
          if (kept(here, notes) === kept(there, notes)) continue;
          const isKnown = known.some(
            (issue) =>
              issue.kind === column.kind &&
              issue.engine === engine &&
              issue.ways.includes(way) &&
              issue.shows(String(value)),
          );
          if (!isKnown)
            found.push(
              `${type} ${JSON.stringify(value)}, ${way}, is ${here}, and postgres ${types.postgres} gives ${there}`,
            );
        }
    }
  }
  return found;
}

/** The sorts of column by which Next does not visit each row once yet, by issue. */
const KNOWN_NEXT: { issue: number; engines: readonly Engine[]; kinds: string[] }[] = [
  { issue: 1021, engines: ["mysql"], kinds: ["real"] },
  { issue: 1294, engines: ["sqlserver"], kinds: ["double", "real"] },
  { issue: 1295, engines: ["sqlserver"], kinds: ["datetime"] },
  { issue: 1302, engines: ["sqlserver"], kinds: ["latin"] },
];

/** Codes that two collations of one server put in two orders: by one, a hyphen hardly counts. */
const CODES = "AB-10 AB10 AB-11 AB11 AC A-C CO-OP COOP K-9 K9 O'HARA OHARA".split(" ");

/** The keys of a table's rows, in the order that Next visits them. */
async function visited(
  engine: Engine,
  target: RowTarget,
  sort: string | undefined,
  rows: number,
  limit = 3,
) {
  const ids: unknown[] = [];
  let query: FindQuery = { ...(sort && { sort: [sort] }), limit };
  // One more page than there are rows: a page that starts where it did would never end.
  for (let pages = 0; pages <= rows; pages += 1) {
    const page = await findRows(open[engine].pool, target, query);
    ids.push(...page.items.map((row) => row.id));
    if (!page.nextAfter) return ids;
    query = { ...query, after: page.nextAfter };
  }
  return ids;
}

const anyTable = fc
  .record({
    kinds: fc.uniqueArray(fc.constantFrom(...Object.keys(KINDS)), { minLength: 6, maxLength: 14 }),
    rows: fc.nat(12),
  })
  .chain(({ kinds, rows }) =>
    fc.tuple(
      ...kinds.map((kind) =>
        fc
          .array(fc.option((KINDS[kind] as Kind).values, { freq: 8 }), {
            minLength: rows,
            maxLength: rows,
          })
          .map((values): Column => ({ kind, values })),
      ),
    ),
  );

describe.skipIf(missing)("the same table in Postgres, MySQL and SQL Server", () => {
  test("is described, copied and shown as the same rows", async () => {
    await fc.assert(
      fc.asyncProperty(anyTable, async (columns) => {
        expect(await differences(columns)).toEqual([]);
      }),
      // What differs is said by its engine, type and value, so a smaller table would say no more.
      { ...runs(20), endOnFailure: true },
    );
  }, 1_200_000);

  test("has the same notes in the deploy review, where the maps give the same note", async () => {
    const columns = Object.keys(KINDS).map((kind) => ({ type: kind, values: [] }));
    const lines = await Promise.all(
      ENGINES.map((engine) =>
        withTable(
          engine,
          columns.map(({ type, values }) => ({
            type: (KINDS[type] as Kind).types[engine],
            values,
          })),
          async (table) =>
            table.columns.slice(1).map((column) => {
              const answer = sourceColumnType(column, engine);
              return { note: answer.note, line: sourceTypeLine("c", column, answer) };
            }),
        ),
      ),
    );
    for (const [at, { type }] of columns.entries()) {
      const [first, ...others] = lines.map((one) => one[at]);
      // MySQL's says more: what its zero date is read as.
      for (const other of others)
        if (other?.note === first?.note)
          expect(other?.line ?? "", type).toContain(first?.line ?? "");
    }
  }, 60_000);

  for (const engine of ENGINES) {
    const rows = 12;
    const next = async (kinds: string[]) => {
      const columns = kinds.map((kind) => ({
        type: (KINDS[kind] as Kind).types[engine],
        values: fc.sample(
          // MySQL sorts by no text as long as the longest here (#1304).
          fc.option(
            (KINDS[kind] as Kind).values.filter((value) => value.length < 50_000),
            { freq: 8 },
          ),
          rows,
        ),
      }));
      await withTable(engine, columns, async (table) => {
        const target = (await open[engine].tables()).find((one) => one.name === table.name);
        const all = Array.from({ length: rows }, (_, id) => id);
        for (const [at, kind] of kinds.entries())
          for (const sort of [`c${at}`, `-c${at}`]) {
            const ids = await visited(engine, target as RowTarget, sort, rows);
            const said = `${engine}: ${kind}, sorted by ${sort}: ${JSON.stringify(columns[at]?.values)}`;
            expect(
              [...ids].sort((a, b) => Number(a) - Number(b)),
              said,
            ).toEqual(all);
          }
      });
    };
    const known = KNOWN_NEXT.filter((one) => one.engines.includes(engine));
    const kinds = Object.keys(KINDS).filter(
      (kind) => !known.some((one) => one.kinds.includes(kind)),
    );
    test(`${engine}: Next visits every row once, sorted by any column`, () => next(kinds), 60_000);
    // No sort is chosen here: the key alone says where the next page starts.
    const byCode = async () => {
      made += 1;
      const name = `t_${made}`;
      const type = (KINDS.latin as Kind).types[engine];
      await open[engine].run(`create table ${name} (id ${type} not null primary key)`);
      try {
        const values = CODES.map((code) => `(${LITERAL[engine](type, code)})`).join(", ");
        await open[engine].run(`insert into ${name} values ${values}`);
        const target = (await open[engine].tables()).find((one) => one.name === name);
        for (const limit of [1, 2, 3]) {
          const ids = await visited(engine, target as RowTarget, undefined, CODES.length, limit);
          expect([...ids].sort(), `${limit} a page`).toEqual([...CODES].sort());
        }
      } finally {
        await open[engine].run(`drop table ${name}`);
      }
    };
    if (engine === "sqlserver")
      test.skip(`${engine}: Next visits every row once by a key of text (#1302)`, byCode);
    else test(`${engine}: Next visits every row once by a key of text`, byCode);
    for (const { issue, kinds: failing } of known)
      test.skip(`${engine}: Next by ${failing.join(", ")} (#${issue})`, () => next(failing));
  }

  for (const { issue, kind, engine, value } of KNOWN)
    test.skip(`${engine}: ${kind} ${JSON.stringify(value)} (#${issue})`, async () => {
      expect(await differences([{ kind, values: [value] }], [])).toEqual([]);
    });
});

// ----- Every type of each map -----

/**
 * Every type of each engine's map: how a table declares it, a value of it, and that value in a
 * table of the platform. A type that is left out has none, and its page shows its bytes.
 */
const TYPES: PerEngine<Record<string, [declared: string, value: string, becomes?: string]>> = {
  postgres: {
    int2: ["int2", "-7", "-7"],
    int4: ["int4", "-7", "-7"],
    int8: ["int8", "9007199254740993", "9007199254740993"],
    float4: ["float4", "0.1", "0.1"],
    float8: ["float8", "0.1", "0.1"],
    numeric: ["numeric(9,2)", "1.50", "1.5"],
    text: ["text", "ñ 🐶", "ñ 🐶"],
    varchar: ["varchar(9)", "ñ", "ñ"],
    bpchar: ["char(2)", "ñu", "ñu"],
    name: ["name", "ñ", "ñ"],
    bool: ["bool", "true", "true"],
    timestamptz: ["timestamptz", "2026-01-31 10:00:00+02", "2026-01-31 08:00:00+00"],
    timestamp: ["timestamp", "2026-01-31 10:00:00", "2026-01-31 10:00:00+00"],
    date: ["date", "2026-01-31", "2026-01-31"],
    json: ["json", '{"a":[1]}', '{"a": [1]}'],
    jsonb: ["jsonb", '{"a":[1]}', '{"a": [1]}'],
    uuid: ["uuid", "A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11", "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"],
    money: ["money", "-1234.5", "-1234.5"],
    bytea: ["bytea", "ab"],
    _text: ["text[]", '{a,"b c",NULL}', '["a", "b c", null]'],
    interval: ["interval", "1 day 02:00", "1 day 02:00:00"],
    time: ["time", "10:20:30.5", "10:20:30.5"],
    inet: ["inet", "10.0.0.1", "10.0.0.1/32"],
    int4range: ["int4range", "[1,3)", "[1,3)"],
    point: ["point", "(1,2)", "(1,2)"],
    xml: ["xml", "<a>1</a>", "<a>1</a>"],
  },
  mysql: {
    tinyint: ["tinyint", "-7", "-7"],
    "tinyint(1)": ["tinyint(1)", "1", "true"],
    smallint: ["smallint", "-7", "-7"],
    mediumint: ["mediumint", "-7", "-7"],
    int: ["int unsigned", "4294967295", "4294967295"],
    bigint: ["bigint", "9007199254740993", "9007199254740993"],
    "bigint unsigned": ["bigint unsigned", "9223372036854775807", "9223372036854775807"],
    year: ["year", "2026", "2026"],
    float: ["float", "0.1", "0.1"],
    double: ["double", "0.1", "0.1"],
    decimal: ["decimal(9,2)", "1.50", "1.5"],
    "bit(1)": ["bit(1)", "1", "true"],
    "bit(12)": ["bit(12)", "4095", "4095"],
    char: ["char(2)", "ñu", "ñu"],
    varchar: ["varchar(9)", "ñ", "ñ"],
    tinytext: ["tinytext", "ñ", "ñ"],
    text: ["text", "ñ", "ñ"],
    mediumtext: ["mediumtext", "ñ", "ñ"],
    longtext: ["longtext", "ñ", "ñ"],
    enum: ["enum('ñ','b')", "ñ", "ñ"],
    set: ["set('ñ','b')", "ñ,b", "ñ,b"],
    json: ["json", '{"a":[1]}', '{"a": [1]}'],
    date: ["date", "2026-01-31", "2026-01-31"],
    datetime: ["datetime(6)", "2026-01-31 10:00:00.5", "2026-01-31 10:00:00.5+00"],
    timestamp: ["timestamp null", "2026-01-31 10:00:00", "2026-01-31 10:00:00+00"],
    time: ["time", "-30:00:00", "-30:00:00"],
    point: ["point", "POINT(1 2)", "POINT(1 2)"],
    binary: ["binary(1)", "ab"],
    varbinary: ["varbinary(1)", "ab"],
    tinyblob: ["tinyblob", "ab"],
    blob: ["blob", "ab"],
    mediumblob: ["mediumblob", "ab"],
    longblob: ["longblob", "ab"],
  },
  sqlserver: {
    bit: ["bit", "1", "true"],
    tinyint: ["tinyint", "255", "255"],
    smallint: ["smallint", "-7", "-7"],
    int: ["int", "-7", "-7"],
    bigint: ["bigint", "9007199254740993", "9007199254740993"],
    decimal: ["decimal(9,2)", "1.50", "1.5"],
    numeric: ["numeric(9,2)", "1.50", "1.5"],
    money: ["money", "-1234.5678", "-1234.5678"],
    smallmoney: ["smallmoney", "-1234.5678", "-1234.5678"],
    float: ["float", "0.1", "0.1"],
    real: ["real", "0.5", "0.5"],
    char: ["char(2)", "ñu", "ñu"],
    varchar: ["varchar(9)", "ñ", "ñ"],
    nchar: ["nchar(2)", "ñu", "ñu"],
    nvarchar: ["nvarchar(9)", "ñ 🐶", "ñ 🐶"],
    text: ["text", "ñ", "ñ"],
    ntext: ["ntext", "ñ 🐶", "ñ 🐶"],
    sysname: ["sysname null", "ñ", "ñ"],
    date: ["date", "2026-01-31", "2026-01-31"],
    datetime: ["datetime", "2026-01-31 10:00:00.120", "2026-01-31 10:00:00.12+00"],
    datetime2: ["datetime2(7)", "2026-01-31 10:00:00.1234567", "2026-01-31 10:00:00.123456+00"],
    smalldatetime: ["smalldatetime", "2026-01-31 10:00:00", "2026-01-31 10:00:00+00"],
    datetimeoffset: [
      "datetimeoffset(7)",
      "2026-01-31 10:00:00.1234567+02:00",
      "2026-01-31 08:00:00.123456+00",
    ],
    time: ["time(3)", "10:20:30.5", "10:20:30.500"],
    uniqueidentifier: [
      "uniqueidentifier",
      "A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11",
      "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
    ],
    xml: ["xml", "<a>1</a>", "<a>1</a>"],
    sql_variant: ["sql_variant", "12", "12"],
    hierarchyid: ["hierarchyid", "/1/", "/1/"],
    geography: ["geography", "POINT (1 2)", "POINT (1 2)"],
    geometry: ["geometry", "POINT (1 2)", "POINT (1 2)"],
    // SQL Server counts it by itself: only that it is a number is known.
    timestamp: ["rowversion", "", "a number"],
    binary: ["binary(1)", "ab"],
    varbinary: ["varbinary(1)", "ab"],
    image: ["image", "ab"],
  },
};

describe.skipIf(missing)("every type of an engine's map", () => {
  const typed = (engine: Engine) =>
    Object.values(TYPES[engine]).map(([type, value]) => ({ type, values: [value] }));

  test.each(ENGINES)(
    "%s: a value of each is copied, but for a type that is left out",
    async (engine) => {
      await withTable(engine, typed(engine), async (table) => {
        const taken = Object.entries(TYPES[engine]).filter(([, [, , becomes]]) => becomes);
        const [row] = await copied(engine, table);
        const is = taken.map(([type, [declared]], at) => [
          type,
          declared === "rowversion" && /^[1-9]\d*$/.test(row?.[at] ?? "") ? "a number" : row?.[at],
        ]);
        expect(is).toEqual(taken.map(([type, [, , becomes]]) => [type, becomes]));
      });
    },
    60_000,
  );

  test.each(ENGINES)(
    "%s: the bytes of a type that is left out are shown as Postgres shows them",
    async (engine) => {
      const bytes = typed(engine).filter(({ type }) => BYTES.test(type));
      await withTable(engine, bytes, async (table) => {
        const answers = table.columns.slice(1).map((column) => sourceColumnType(column, engine));
        expect(answers.map(({ type }) => type)).toEqual(bytes.map(() => null));
        expect(await pageOf(engine, table.name)).toEqual([
          bytes.map(({ values: [value] }) => JSON.stringify(`\\x${value}`)),
        ]);
      });
    },
    60_000,
  );

  test("a conversion a refusal suggests for a SQL model gives what an extract gives", async () => {
    await withTable("postgres", typed("postgres"), async (table) => {
      const [row] = await copied("postgres", table);
      const columns = table.columns
        .slice(1)
        .map((column) => ({ name: column.name, answer: sourceColumnType(column) }))
        .filter(({ answer }) => answer.type !== null);
      const converted = columns.flatMap(({ answer }, at) => (answer.conversion ? [at] : []));
      const cells = columns.map(({ name, answer: { type, conversion } }) => {
        return sql.raw(
          `(${conversion ? conversionSql(name, conversion) : name})::${SQL_TYPE[type as "text"]}::text`,
        );
      });
      const { rows } = await sql<{ cells: string[] }>`
        select array[${sql.join(cells)}] as cells from ${sql.table(table.name)}
      `.execute(open.postgres.pool);
      expect(converted.map((at) => rows[0]?.cells[at])).toEqual(converted.map((at) => row?.[at]));
    });
  }, 60_000);

  test("a type the engine has, and that no test here tries, is said to be kept as its text", async () => {
    const { rows: postgresTypes } = await sql<{ type: string; category: string }>`
      select typname as type, typcategory as category from pg_catalog.pg_type
      where typnamespace = 'pg_catalog'::regnamespace and typtype in ('b', 'r', 'm')
        and typcategory <> 'A'
    `.execute(open.postgres.pool);
    const { rows: sqlserverTypes } = await sql<{ type: string }>`
      select name as type from sys.types where is_user_defined = 0
    `.execute(open.sqlserver.pool);
    const untried = [
      ...postgresTypes.map((column) => ["postgres", column] as const),
      ...sqlserverTypes.map((column) => ["sqlserver", column] as const),
      // MySQL lists its types nowhere.
      ...["postgres", "mysql", "sqlserver"].map((one) => [one as Engine, { type: "new" }] as const),
    ].filter(([engine, { type }]) => !(type in TYPES[engine]));
    for (const [engine, column] of untried) {
      const said = sourceTypeLine(
        "c",
        column,
        sourceColumnType(column as { type: string }, engine),
      );
      expect(said, `${engine} ${column.type} is in its map: try it in TYPES`).toBe(
        `\`c\` is ${column.type}, which a table's column cannot hold: it is kept as its text.`,
      );
    }
  });

  test("a MySQL value that only MySQL holds is read as its column's note says", async () => {
    const columns = Object.values(TYPES.mysql).map(([type]) => ({ type, values: [null] }));
    const says = await withTable("mysql", columns, async (table) =>
      table.columns
        .slice(1)
        .map((column) => sourceTypeLine("c", column, sourceColumnType(column, "mysql")) ?? ""),
    );
    const said = (words: string) => {
      const found = columns.filter((_, at) => says[at]?.toLowerCase().includes(words));
      expect(found, words).not.toEqual([]);
      return found.map(({ type }) => type);
    };
    const zero = said("a zero date (0000-00-00) is read as empty");
    await withTable(
      "mysql",
      zero.map((type) => ({ type, values: ["0000-00-00"] })),
      async (table) => {
        const empty = [zero.map(() => null)];
        expect(await copied("mysql", table)).toEqual(empty);
        expect(await pageOf("mysql", table.name)).toEqual(empty);
      },
      "set session sql_mode = ''; ",
    );
    for (const type of said("a value above 9223372036854775807 is refused"))
      await withTable("mysql", [{ type, values: ["9223372036854775808"] }], async (table) => {
        await expect(copied("mysql", table)).rejects.toThrow("out of range for type bigint");
      });
  }, 60_000);
});
