/**
 * Reading a tenant's data source on its worker (decision 0018 §3). An `extract` or
 * `describe-source` task is given the one source it names (`GET /worker/tasks/:id/source`), and
 * reads it here, in the task's own process: the password stays in this process's memory for the
 * task's life, and is never written down.
 *
 * Every value is read as Postgres's own text, never as a JavaScript `Date` or number: the platform
 * casts the text into the derived table's column in its write, so nothing moves with the worker's
 * time zone and no digit of a `bigint` or `numeric` is lost. A read is one snapshot: one
 * `repeatable read, read only` transaction and one cursor.
 *
 * 0.12's SQL Server and MySQL readers take the same `SourceReader` interface, each in a module of
 * its own (`source-mysql.ts`), which loads its driver only when it opens a connection.
 *
 * Every task that reads a source starts a process that loads this module, so what it imports is
 * paid on every read (#611): `@volvel/manifest`'s subpaths, never its index (it takes over 400 ms
 * to load), and a connector's driver only where a task opens that connector, never another's
 * (`tedious` alone loads in 169 ms). `load.test.ts` holds both.
 */
import {
  type AddressCheck,
  AddressGuard,
  checkedSocket,
  isLoopbackAddress,
  NotTcpHost,
  parseAddressAllow,
} from "@volvel/manifest/addresses";
import { isSourceHost, sourceConnectorTitle } from "@volvel/manifest/source-connectors";
import {
  float32Text,
  type PostgresType,
  type SourceColumnType,
  type SourceConversion,
  type SourceTypeAnswer,
  sourceColumnType,
} from "@volvel/manifest/source-types";
import {
  type SourceProblem,
  sourceAddressRefused,
  sourceChanged,
  sourceHostNotTcp,
  sourceProblem,
} from "@volvel/manifest/source-words";
import pg from "pg";
import { SELECT_VALUE_MOST } from "./read-source.js";
import { openMysqlReader } from "./source-mysql.js";

/** A bound PostgreSQL source, as the control plane serves it. */
export interface ServedPostgres {
  connector: "postgres";
  host: string;
  port: number;
  database: string;
  user: string;
  /** The schema whose tables are read. */
  schema: string;
  /** Connect over TLS, and check the server's certificate. */
  ssl: boolean;
  password?: string;
}

/** A bound MySQL source. Its database is also the schema whose tables are read. */
export interface ServedMysql {
  connector: "mysql";
  host: string;
  port: number;
  database: string;
  user: string;
  /** Always encrypted: `verify` checks the server's certificate, `encrypt` does not. */
  tls: "verify" | "encrypt";
  password?: string;
}

/** A bound SQL Server source, signing in as decision 0025 says. */
export interface ServedSqlServer {
  connector: "sqlserver";
  host: string;
  port: number;
  database: string;
  schema: string;
  tls: "verify" | "encrypt";
  signIn: ServedSqlServerSignIn;
}

/**
 * How a worker signs in to a SQL Server (decision 0025 §5): a SQL login and its password; a
 * Microsoft Entra token the control plane asked for; or the worker host's own Azure identity.
 */
export type ServedSqlServerSignIn =
  | { kind: "sql-login"; user: string; password?: string }
  | {
      kind: "entra-token";
      token: string;
      expiresAt: string;
      /** Asked for by the worker of its host's Azure identity, not served by the control plane. */
      of?: "azure-identity";
    }
  | { kind: "azure-identity"; clientId?: string };

/**
 * A bound source, as the control plane serves it to a task that reads it: one shape per kind of
 * database (decision 0023 §1).
 */
export type ServedSource = ServedPostgres | ServedMysql | ServedSqlServer;

/**
 * What a managed worker may reach of a private address, as the one that started it says
 * (`VOLVEL_SOURCE_ALLOW`, `VOLVEL_SOURCE_ALLOW_SETTING`): the worker host's `WORKER_SOURCE_ALLOW`,
 * or the control plane's `EGRESS_ALLOW` for a worker beside it. A standalone worker has none, and
 * reaches what its own network reaches.
 */
export interface SourceAllowance {
  /** The list, as the setting is written: networks and names, with commas. */
  allow: string;
  /** The setting's name, for the words that say who may change it. */
  setting: string;
}

/**
 * A column of a source's table, as the one type map reads it (decision 0018 §6): Postgres's
 * catalog fields, or SQL Server's (decision 0023 §7).
 */
export interface SourceColumn {
  name: string;
  /** Postgres's name for its type (`typname`); a domain's is its base type's. MySQL's `data_type`, SQL Server's `type_name`. */
  type: string;
  /** `b` base, `e` enum, `r` range, `c` composite, `p` pseudo, `m` multirange, of the base type. */
  typtype?: string;
  /** Postgres's category of the base type: `A` for an array, `N` numeric, `S` string, and so on. */
  category?: string;
  /** The engine, for a source that is not Postgres: its columns are read by its half of the map. */
  connector?: "mysql" | "sqlserver";
  /** MySQL's `column_type` (`tinyint(1)`, `bigint unsigned`) and character set. */
  columnType?: string;
  charset?: string;
  /** The domain's own name, for a column whose type is a domain. */
  domain?: string;
  /** The type as written, `varchar(40)`, `numeric(9,2)` (decision 0026 §4). */
  shown?: string;
  /** SQL Server: its length, in characters for a text type, `-1` for `(max)`. */
  maxLength?: number;
  /** SQL Server: its precision and scale (a time's scale is its digits of a second). */
  precision?: number;
  scale?: number;
  nullable: boolean;
  /** MySQL: the engine sets it whenever the row changes (`ON UPDATE CURRENT_TIMESTAMP`). */
  onUpdate?: boolean;
}

/** A table (or view) of the source's schema. */
export interface SourceTable {
  name: string;
  columns: SourceColumn[];
  /** Its primary key, when that is one column. */
  key: string | null;
  /** A MySQL table's storage engine, when it keeps no snapshot (`MyISAM`). */
  engine?: string;
  /** The connector it was read from, when not Postgres (decision 0026's history keeps it). */
  connector?: "mysql" | "sqlserver";
  /**
   * About how many rows it holds, as the engine's catalog says (#672), never counted: null when
   * the catalog has no figure (a Postgres table never analyzed, a view).
   */
  rows?: number | null;
}

/**
 * A column to read, and how its text is made, when the one type map says it needs a conversion.
 * The reader writes the SQL: a conversion is one of these, never an expression.
 */
export interface ReadColumn {
  name: string;
  conversion?: "text" | "numeric" | "json" | { zone: string };
}

/** Read only the rows past this value of a column that grows (decision 0019). */
export interface Watermark {
  column: string;
  /** The highest value the last extract read, as text, or null for the first. */
  after: string | null;
  /**
   * Read the rows at `after` too: an extract's window starts at its table's highest value less
   * the lookback, and includes it (decision 0019 §2).
   */
  included?: boolean;
  /** Read only the rows before this value, excluded: a backfill's slice ends at its last day's end (decision 0019 §6). */
  before?: string;
  /**
   * For a time without a time zone read in a zone: `after` and the high mark are moments
   * (`timestamptz`), and the column's own values are compared as the moment they are in it.
   */
  zone?: string;
}

/** A row, as text in the order of the columns asked for. `null` is SQL's null. */
export type SourceRow = (string | null)[];

export interface ReadOptions {
  /** Only the rows past a watermark. */
  past?: Watermark;
  /**
   * The columns as the last deploy read them: checked in the snapshot before any row is read, and
   * a column gone or changed (`columnChanged`) ends the read with words that say to deploy again.
   */
  expect?: ExpectedColumn[];
  /** Rows a fetch. Default 5,000. */
  fetchRows?: number;
}

/** A column an extract copies, as the deploy that built its table read it (#606). */
export interface ExpectedColumn {
  name: string;
  /** Its type as the source named it then. Compared alone when `column` is not given (0.11). */
  type: string;
  /** The column type the one type map gave it. */
  column?: SourceColumnType;
  /** And the conversion it gave, or none. */
  conversion?: SourceConversion | null;
}

/**
 * Whether a column is gone or changed since the deploy read it, in the platform's terms: the
 * column type and conversion the one type map gives (`int4` to `int8` and `varchar` to `text`
 * are the same; `numeric` to `varchar`, or `timestamp` to `timestamptz`, are not). Each reader
 * passes its connector's map (#590, #591 for MySQL and SQL Server).
 */
export function columnChanged<T extends PostgresType>(
  expected: ExpectedColumn,
  now: T | undefined,
  map: (column: T) => SourceTypeAnswer = sourceColumnType as (column: T) => SourceTypeAnswer,
): boolean {
  if (!now) return true;
  if (expected.column === undefined) return now.type !== expected.type;
  const answer = map(now);
  return (
    answer.type !== expected.column || (answer.conversion ?? null) !== (expected.conversion ?? null)
  );
}

/** What a read found, once its rows have all been taken. */
export interface ReadSummary {
  rows: number;
  /** The source's clock at the snapshot. */
  at: string;
  /** For a read past a watermark: the highest value in the snapshot, as text, or null if none. */
  highMark: string | null;
  /**
   * The table as the snapshot's check read it, for the source's schema history (decision 0026
   * §3): null when the table was not there. Absent when nothing was checked.
   */
  described?: SourceTable | null;
  /**
   * How much the read is one moment, where it may be less than a snapshot: `none` for a MySQL
   * table that keeps none (MyISAM); SQL Server's `snapshot`, `read committed snapshot` or `read
   * committed` (decision 0023 §5). Absent for a snapshot.
   */
  isolation?: string;
}

export interface SourceRead {
  /** The rows, a fetch at a time, all of one moment. Breaking off ends the read. */
  chunks: AsyncIterable<SourceRow[]>;
  /** What the read found. Throws before its chunks are all taken. */
  summary(): ReadSummary;
}

/** A table of the schema by name, with the size of its description: a whole schema's read is planned from it. */
export interface ListedTable {
  name: string;
  /** About how many bytes its description is, as JSON: its columns' names and types, and its own. */
  size: number;
}

export interface SourceReader {
  /** The tables named, or all of the schema: their columns, source types, and key. */
  describe(tables?: string[]): Promise<SourceTable[]>;
  /**
   * The schema's tables by name, in the order of their names, from the first past `after`, at most
   * `most` of them (#607): a whole schema is described in parts, which a task's result can hold.
   */
  list(options: { after?: string; most: number }): Promise<ListedTable[]>;
  /** A few rows, for the editor's preview. */
  sample(table: string, columns: ReadColumn[], rows: number): Promise<SourceRow[]>;
  /** Every row (or every row past the watermark) of one moment, in chunks. */
  read(table: string, columns: ReadColumn[], options?: ReadOptions): SourceRead;
  /**
   * One statement the control plane compiled (decision 0024 §3), run in a read-only transaction
   * that is rolled back after, cut off after `SELECT_MS`: its rows as text, within `limits`.
   */
  select(statement: SelectStatement, limits: SelectLimits): Promise<SelectAnswer>;
  /** Closes the connection. A reader is not used again. */
  close(): Promise<void>;
}

/** A statement the control plane compiled in the source's dialect, and the table it reads. */
export interface SelectStatement {
  sql: string;
  parameters: unknown[];
  /** The table it reads, named in the words when it is gone. */
  table: string;
}

/** The most an answer holds: rows, bytes of them as JSON, and characters of one value. */
export interface SelectLimits {
  rows: number;
  bytes: number;
  /** A value longer than this is cut to it, and the cut said in `cut` (decision 0024 §3). */
  value?: number;
}

/**
 * A column's type as the engine's protocol named it: Postgres's OID; MySQL's type and length;
 * SQL Server's TDS type name and length.
 */
export interface SelectType {
  type: number | string;
  length?: number;
}

/** A statement's rows, as text in the order of `columns`, and whether more were cut off by the limits. */
export interface SelectAnswer {
  columns: string[];
  rows: SourceRow[];
  more: boolean;
  /** Each column's type, so that its text is read back as the engine's own driver reads it (#594). */
  types?: SelectType[];
  /** Each value cut at `limits.value`: its row, its column, and how long it was. */
  cut?: [number, number, number][];
}

/** A statement a person or a script waits on is cut off after this (decision 0024 §3). */
export const SELECT_MS = 15_000;

/**
 * The rows that fit `limits`: it stops before the row that would pass either, and says there
 * were more. A value past `limits.value` characters is cut to them, and said in `cut`. Every
 * connector's `select` answers through it.
 */
export function fitted(
  columns: string[],
  rows: SourceRow[],
  limits: SelectLimits,
  types?: SelectType[],
): SelectAnswer {
  const longest = limits.value ?? SELECT_VALUE_MOST;
  // The answer's own JSON, its column names, types and brackets, counts against its bytes too.
  let bytes = Buffer.byteLength(JSON.stringify({ columns, types, rows: [], more: false }));
  const kept: SourceRow[] = [];
  const cut: [number, number, number][] = [];
  const answer = (more: boolean): SelectAnswer => ({
    columns,
    rows: kept,
    more,
    ...(types ? { types } : {}),
    ...(cut.length > 0 ? { cut } : {}),
  });
  for (const row of rows) {
    const cuts: [number, number, number][] = [];
    const shown = row.map((value, column) => {
      if (typeof value !== "string" || value.length <= longest) return value;
      cuts.push([kept.length, column, value.length]);
      return value.slice(0, longest);
    });
    const size = Buffer.byteLength(JSON.stringify(shown)) + 1 + cuts.length * 32;
    if (kept.length >= limits.rows || bytes + size > limits.bytes) return answer(true);
    bytes += size;
    kept.push(shown as SourceRow);
    cut.push(...cuts);
  }
  return answer(false);
}

/** A fault reading a source, in the words `sourceProblem` gives it, with its code. */
export class SourceError extends Error {
  readonly code: SourceProblem["code"];
  /** The table as the check read it, when the check found it changed (decision 0026 §3). */
  described?: SourceTable | null;
  constructor(problem: SourceProblem, described?: SourceTable | null) {
    super(problem.message);
    this.name = "SourceError";
    this.code = problem.code;
    if (described !== undefined) this.described = described;
  }
}

/** Rows a fetch: under decision 0016's 10,000-row chunk, so one fetch is one chunk. */
export const FETCH_ROWS = 5_000;
/** A statement on the source, and a transaction idle on it, are cut off after this. */
export const SOURCE_STATEMENT_MS = 5 * 60_000;
/** A source that does not answer a connection in this long is given up on. */
export const CONNECT_MS = 10_000;
/**
 * A source that the network drops in silence is known to be gone 10 seconds after a connection
 * was quiet for this long. Otherwise a read of it waits without end. A slow statement is not ended by it.
 */
export const KEEP_ALIVE_MS = 30_000;

/** A name as Postgres reads it, whatever it holds. */
const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;
/** A string as a Postgres literal. */
const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

/**
 * A column's SELECT expression: its text, through its conversion. `known` gives the source's own
 * name of a time zone.
 */
function selected(column: ReadColumn, known: (zone: string) => string): string {
  const name = ident(column.name);
  const { conversion } = column;
  if (!conversion) return name;
  if (conversion === "text") return `${name}::text`;
  if (conversion === "numeric") return `${name}::numeric`;
  if (conversion === "json") return `to_jsonb(${name})`;
  // A timestamp without a time zone is a moment in the zone the extract names (UTC by default).
  return `${name} at time zone ${literal(known(conversion.zone))}`;
}

/** The name Node gives a time zone, the same for each of its names. */
function nodeZone(name: string): string | undefined {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/**
 * The name `db` knows a time zone by. A server's list of zones is its own: Debian's Postgres does
 * not know `Asia/Calcutta`, the name Node and a browser give, only `Asia/Kolkata`. The source is
 * asked for the zone, then for its own name of the same zone, so no list of names is kept here.
 */
async function sourceZone(db: pg.Client, zone: string): Promise<string | undefined> {
  try {
    await db.query(`select now() at time zone ${literal(zone)}`);
    return zone;
  } catch (error) {
    if ((error as { code?: string }).code !== "22023") throw error;
  }
  const asked = nodeZone(zone);
  if (!asked) return undefined;
  const names = await db.query<{ name: string }>(
    "select name from pg_timezone_names order by name",
  );
  return names.rows.find(({ name }) => nodeZone(name) === asked)?.name;
}

/**
 * How far from a bound's own wall time the wall times on its two sides can mix, on a day the
 * clocks change: Samoa's moved by a whole day.
 */
const NEAR = "interval '26 hours'";

/** Refuses an address the worker may not reach, with the words that say who may allow it. */
export class AddressRefused extends Error {
  constructor(readonly host: string) {
    super(`${host} is a private address this worker may not reach.`);
  }
}

/** Postgres's OID of a `real`. */
const FLOAT4 = 700;
/**
 * Every type as Postgres's text: no value becomes a `Date` or a number on the way. A `real` keeps
 * its shortest text, as Postgres writes it from 12 on: an older one, asked for every digit
 * (`TEXT_SETTINGS`), writes 0.1 as `0.100000001`.
 */
const asText = {
  getTypeParser: (type: number) => (type === FLOAT4 ? float32Text : (value: string) => value),
};

/**
 * How Postgres writes a value's text, set in each transaction that reads values, whatever the
 * server, the database or the user is set to: the landing reads `ISO, YMD` in UTC (#1022), and
 * `extra_float_digits` gives every digit of a float, which a Postgres before 12 rounds (#1023).
 * `pg_dump` sets the same. In the transaction, so it also holds behind a pooler that gives each
 * transaction another connection to the server.
 */
const TEXT_SETTINGS =
  "set local timezone = 'UTC'; set local datestyle = 'ISO, YMD'; set local intervalstyle = 'postgres'; set local extra_float_digits = 3";

/**
 * What `allowance` lets a reader reach: the check of every address a connection uses (a name's,
 * once resolved, and an address as written), given to `checkedConnect` and its kin, which every
 * connector's reader connects through. And, whatever the allowance, the refusal of a host that
 * is not a host name or an address: a path would be read as a Unix socket on this machine.
 */
export function sourceGuard(
  host: string,
  allowance: SourceAllowance | undefined,
): { check?: AddressCheck; refuseHost: () => void } {
  const refuseHost = () => {
    if (!isSourceHost(host)) throw new NotTcpHost(host);
  };
  if (!allowance) return { refuseHost };
  const parsed = parseAddressAllow(allowance.allow, allowance.setting);
  // A list that cannot be read lets nothing private through, rather than everything.
  const guard = new AddressGuard(typeof parsed === "string" ? undefined : parsed);
  // On the worker host, loopback is never opened, whatever the list says.
  const strict = allowance.setting !== "EGRESS_ALLOW";
  const check: AddressCheck = (name, address) =>
    (strict && isLoopbackAddress(address)) || !guard.allows(name, address)
      ? new AddressRefused(name)
      : undefined;
  return { check, refuseHost };
}

/** A fault reading the source at `at`, in `sourceProblem`'s words, for every connector's reader. */
export function sourceWords(
  path: string,
  at: { host: string; port: number },
  allowance: SourceAllowance | undefined,
): (error: unknown) => Error {
  return (error) => {
    if (error instanceof SourceError) return error;
    const cause = (error as { cause?: unknown }).cause;
    if (error instanceof AddressRefused || cause instanceof AddressRefused) {
      return new SourceError(
        sourceAddressRefused(path, at.host, allowance?.setting ?? "WORKER_SOURCE_ALLOW"),
      );
    }
    if (error instanceof NotTcpHost || cause instanceof NotTcpHost) {
      return new SourceError(sourceHostNotTcp(path, at.host));
    }
    const problem = sourceProblem(path, error, at);
    return problem ? new SourceError(problem) : (error as Error);
  };
}

/**
 * Opens a reader of a source, of the connector it is. It connects at its first use. `path` names
 * the source in what it says when something fails.
 */
export function openSourceReader(
  path: string,
  served: ServedSource,
  options: { allowance?: SourceAllowance | undefined } = {},
): SourceReader {
  if (served.connector === "mysql") return openMysqlReader(path, served, options);
  // SQL Server's reader, and its driver, are loaded only by a task that reads one.
  if (served.connector === "sqlserver") return lazyReader(path, served, options);
  // A kind of database a later release reads: this worker says so, naming it.
  if (served.connector !== "postgres") {
    const title = sourceConnectorTitle((served as { connector: unknown }).connector);
    throw new SourceError({
      status: 502,
      code: "source_refused",
      message: `This worker does not read ${title} data sources, so it cannot read "${path}". Run a worker of a release that reads ${title}.`,
    });
  }
  const source = served;
  const { check, refuseHost } = sourceGuard(source.host, options.allowance);
  const words = sourceWords(path, source, options.allowance);

  let client: pg.Client | undefined;
  let opening: Promise<pg.Client> | undefined;
  let busy = false;
  const open = (): Promise<pg.Client> => {
    opening ??= (async () => {
      refuseHost();
      const made = new pg.Client({
        host: source.host,
        port: source.port,
        database: source.database,
        user: source.user,
        ...(source.password !== undefined ? { password: source.password } : {}),
        ssl: source.ssl ? { rejectUnauthorized: true } : false,
        connectionTimeoutMillis: CONNECT_MS,
        keepAlive: true,
        keepAliveInitialDelayMillis: KEEP_ALIVE_MS,
        application_name: "volvel-extract",
        types: asText,
        // Only ever TCP, every address checked: `pg` reads a host that starts with `/` as a
        // Unix socket, which the socket refuses.
        stream: checkedSocket(check),
      });
      // A source that closes the connection must not take the task's process down.
      made.on("error", () => {});
      await made.connect();
      // Set once connected, not as startup options, which some poolers in front of Postgres refuse.
      await made.query(
        `select set_config('default_transaction_read_only', 'on', false),
          set_config('statement_timeout', '${SOURCE_STATEMENT_MS}', false),
          set_config('idle_in_transaction_session_timeout', '${SOURCE_STATEMENT_MS}', false)`,
      );
      client = made;
      return made;
    })().catch((error: unknown) => {
      opening = undefined;
      throw words(error);
    });
    return opening;
  };
  /** One statement at a time: a read holds the connection until its chunks are taken. */
  const hold = async <T>(work: (db: pg.Client) => Promise<T>): Promise<T> => {
    if (busy) throw new Error("The source's connection is in use by a read that has not ended.");
    busy = true;
    try {
      return await work(await open());
    } catch (error) {
      throw words(error);
    } finally {
      busy = false;
    }
  };
  const schema = source.schema;

  /** The source's names of the zones asked of it. */
  const zones = new Map<string, string>();
  const known = (zone: string) => zones.get(zone) ?? zone;
  /** Learns the source's names of the zones a read is given, before its transaction. */
  const learnZones = async (db: pg.Client, columns: ReadColumn[], bound?: string) => {
    const asked = columns.map(({ conversion }) =>
      typeof conversion === "object" ? conversion.zone : undefined,
    );
    for (const zone of new Set([...asked, bound])) {
      if (!zone || zones.has(zone)) continue;
      const name = await sourceZone(db, zone);
      if (!name)
        throw new SourceError({
          status: 502,
          code: "source_refused",
          message: `The database of the data source "${path}" does not know the time zone "${zone}". Under \`extract.zones\`, name a time zone that it knows.`,
        });
      zones.set(zone, name);
    }
  };
  const listed = (columns: ReadColumn[]) => columns.map((one) => selected(one, known)).join(", ");

  const describeIn = async (db: pg.Client, tables?: string[]): Promise<SourceTable[]> => {
    const columns = await db.query<{
      table: string;
      name: string;
      type: string;
      typtype: string;
      category: string;
      domain: string | null;
      shown: string;
      nullable: string;
    }>(
      `select c.relname as "table", a.attname as name,
         coalesce(bt.typname, t.typname) as type,
         format_type(a.atttypid, a.atttypmod) as shown,
         coalesce(bt.typtype, t.typtype) as typtype,
         coalesce(bt.typcategory, t.typcategory) as category,
         case when t.typtype = 'd' then t.typname end as domain,
         (not a.attnotnull)::text as nullable
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       join pg_type t on t.oid = a.atttypid
       left join pg_type bt on t.typtype = 'd' and bt.oid = t.typbasetype
       where n.nspname = $1 and c.relkind in ('r', 'p', 'v', 'm', 'f')
         and ($2::text[] is null or c.relname = any($2::text[]))
       order by c.relname, a.attnum`,
      [schema, tables ?? null],
    );
    const keys = await db.query<{ table: string; key: string }>(
      `select c.relname as "table", min(a.attname) as key
       from pg_index i
       join pg_class c on c.oid = i.indrelid
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
       where i.indisprimary and n.nspname = $1
         and ($2::text[] is null or c.relname = any($2::text[]))
       group by c.relname
       having count(*) = 1`,
      [schema, tables ?? null],
    );
    // About how many rows each holds, from the catalog (#672): -1 is "never analyzed", as is a
    // 0 no analysis has given (before Postgres 14). A view has no figure.
    const counts = await db.query<{ table: string; rows: string | null }>(
      `select c.relname as "table",
         case when c.relkind not in ('r', 'p', 'm') or c.reltuples < 0 then null
           when c.reltuples = 0 and coalesce(s.last_analyze, s.last_autoanalyze) is null then null
           else c.reltuples::float8 end as rows
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       left join pg_stat_all_tables s on s.relid = c.oid
       where n.nspname = $1 and c.relkind in ('r', 'p', 'v', 'm', 'f')
         and ($2::text[] is null or c.relname = any($2::text[]))`,
      [schema, tables ?? null],
    );
    // Its values come as text, as every value this reader reads does.
    const rowsOf = new Map(
      counts.rows.map((row) => [row.table, row.rows === null ? null : Number(row.rows)]),
    );
    const found = new Map<string, SourceTable>();
    for (const row of columns.rows) {
      let table = found.get(row.table);
      if (!table) {
        table = {
          name: row.table,
          columns: [],
          key: keys.rows.find((key) => key.table === row.table)?.key ?? null,
          rows: rowsOf.get(row.table) ?? null,
        };
        found.set(row.table, table);
      }
      table.columns.push({
        name: row.name,
        type: row.type,
        typtype: row.typtype,
        category: row.category,
        ...(row.domain ? { domain: row.domain } : {}),
        shown: row.shown,
        nullable: row.nullable === "true",
      });
    }
    return [...found.values()];
  };

  const from = (table: string) => `${ident(schema)}.${ident(table)}`;

  return {
    describe: (tables) => hold((db) => describeIn(db, tables)),

    list: ({ after, most }) =>
      hold(async (db) => {
        // A name compares as a Postgres `name` does, byte by byte, so the next part starts where this one ends.
        // A column's JSON is about 64 bytes, its names apart; a table's, 40 and its name twice.
        const found = await db.query<{ name: string; size: string }>(
          `select c.relname as name,
             (40 + 2 * octet_length(c.relname) + coalesce((
               select sum(76 + octet_length(a.attname) + octet_length(coalesce(bt.typname, t.typname))
                 + octet_length(format_type(a.atttypid, a.atttypmod))
                 + case when t.typtype = 'd' then 12 + octet_length(t.typname) else 0 end)
               from pg_attribute a
               join pg_type t on t.oid = a.atttypid
               left join pg_type bt on t.typtype = 'd' and bt.oid = t.typbasetype
               where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped), 0))::text as size
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = $1 and c.relkind in ('r', 'p', 'v', 'm', 'f')
             and ($2::name is null or c.relname > $2::name)
           order by c.relname
           limit $3`,
          [schema, after ?? null, Math.max(1, Math.floor(most))],
        );
        return found.rows.map((row) => ({ name: row.name, size: Number(row.size) }));
      }),

    sample: (table, columns, rows) =>
      hold(async (db) => {
        await learnZones(db, columns);
        await db.query(`begin isolation level repeatable read read only; ${TEXT_SETTINGS}`);
        try {
          const found = await db.query({
            text: `select ${listed(columns)} from ${from(table)} limit ${Math.max(0, Math.floor(rows))}`,
            rowMode: "array",
          });
          return found.rows as SourceRow[];
        } catch (error) {
          throw changedOr(error, path, table);
        } finally {
          await db.query("rollback").catch(() => {});
        }
      }),

    read(table, columns, readOptions = {}) {
      let summary: ReadSummary | undefined;
      const fetchRows = readOptions.fetchRows ?? FETCH_ROWS;
      async function* chunks(): AsyncGenerator<SourceRow[]> {
        if (busy)
          throw new Error("The source's connection is in use by a read that has not ended.");
        busy = true;
        let db: pg.Client | undefined;
        let ended = false;
        try {
          db = await open();
          await learnZones(db, columns, readOptions.past?.zone);
          await db.query(`begin isolation level repeatable read read only; ${TEXT_SETTINGS}`);
          // The first statement takes the snapshot: the columns are checked in it.
          const at = (await db.query<{ at: string }>("select now()::text as at")).rows[0]?.at ?? "";
          let described: SourceTable | null | undefined;
          if (readOptions.expect) {
            const [now] = await describeIn(db, [table]);
            described = now ?? null;
            const gone = readOptions.expect.some((column) =>
              columnChanged(
                column,
                now?.columns.find((one) => one.name === column.name),
              ),
            );
            if (!now || gone) throw new SourceError(sourceChanged(path, table), described);
          }
          const past = readOptions.past;
          let highMark: string | null = null;
          if (past) {
            // In the snapshot, so the high mark is the highest value the rows read can hold.
            const top = past.zone
              ? `max(${ident(past.column)}) at time zone ${literal(known(past.zone))}`
              : `max(${ident(past.column)})`;
            highMark =
              (
                await db.query<{ high: string | null }>(
                  `select (${top})::text as high from ${from(table)}`,
                )
              ).rows[0]?.high ?? null;
          }
          const params: string[] = [];
          const where: string[] = [];
          const keep = (column: string, zone: string | undefined, side: string, value: string) => {
            const at = `$${params.push(value)}`;
            if (!zone) {
              where.push(`${column} ${side} ${at}`);
              return;
            }
            // A row is kept by the moment its wall time is read as, by the expression that gives
            // the platform that moment: on a day the clocks change, a later moment can have an
            // earlier wall time (#1019). The bare column is compared too, a little wider, so an
            // index on it still serves the read.
            const moment = `at time zone ${literal(known(zone))}`;
            const wall = `(${at}::timestamptz ${moment})`;
            where.push(
              side === "<" ? `${column} < ${wall} + ${NEAR}` : `${column} > ${wall} - ${NEAR}`,
              `(${column} ${moment}) ${side} ${at}::timestamptz`,
            );
          };
          if (past?.after != null)
            keep(ident(past.column), past.zone, past.included ? ">=" : ">", past.after);
          if (past?.before != null) keep(ident(past.column), past.zone, "<", past.before);
          await db.query(
            `declare vx_read no scroll cursor for select ${listed(columns)} from ${from(table)}${where.length > 0 ? ` where ${where.join(" and ")}` : ""}`,
            params,
          );
          let rows = 0;
          for (;;) {
            const fetched = await db.query({
              text: `fetch ${fetchRows} from vx_read`,
              rowMode: "array",
            });
            if (fetched.rows.length === 0) break;
            rows += fetched.rows.length;
            yield fetched.rows as SourceRow[];
          }
          await db.query("commit");
          ended = true;
          summary = { rows, at, highMark, ...(described !== undefined ? { described } : {}) };
        } catch (error) {
          throw changedOr(error, path, table, words);
        } finally {
          // A read broken off, or failed, gives its snapshot back to the source at once.
          if (db && !ended) await db.query("rollback").catch(() => {});
          busy = false;
        }
      }
      return {
        chunks: { [Symbol.asyncIterator]: chunks },
        summary() {
          if (!summary) throw new Error("The read has not ended: its rows are not all taken.");
          return summary;
        },
      };
    },

    select: (statement, limits) =>
      hold(async (db) => {
        await db.query(
          `begin transaction isolation level read committed, read only; ${TEXT_SETTINGS}`,
        );
        try {
          await db.query(`select set_config('statement_timeout', '${SELECT_MS}', true)`);
          const found = await db.query({
            text: statement.sql,
            values: statement.parameters,
            rowMode: "array",
          });
          return fitted(
            found.fields.map((field) => field.name),
            found.rows as SourceRow[],
            limits,
            found.fields.map((field) => ({ type: field.dataTypeID })),
          );
        } catch (error) {
          throw changedOr(error, path, statement.table);
        } finally {
          await db.query("rollback").catch(() => {});
        }
      }),

    async close() {
      const open = client;
      client = undefined;
      opening = undefined;
      await open?.end().catch(() => {});
    },
  };
}

/**
 * A reader of a SQL Server, whose module and driver are imported at its first use: `tedious`
 * takes 169 ms and 39 MB to load, which a Postgres read does not pay (#611).
 */
function lazyReader(
  path: string,
  served: ServedSqlServer,
  options: { allowance?: SourceAllowance | undefined },
): SourceReader {
  let loaded: Promise<SourceReader> | undefined;
  const reader = () =>
    (loaded ??= import("./source-sqlserver.js").then((module) =>
      module.openSqlServerReader(path, served, options),
    ));
  return {
    describe: async (tables) => (await reader()).describe(tables),
    list: async (asked) => (await reader()).list(asked),
    sample: async (table, columns, rows) => (await reader()).sample(table, columns, rows),
    select: async (statement, limits) => (await reader()).select(statement, limits),
    read(table, columns, readOptions) {
      let inner: SourceRead | undefined;
      return {
        chunks: {
          async *[Symbol.asyncIterator]() {
            inner = (await reader()).read(table, columns, readOptions);
            yield* inner.chunks;
          },
        },
        summary() {
          if (!inner) throw new Error("The read has not ended: its rows are not all taken.");
          return inner.summary();
        },
      };
    },
    async close() {
      const open = await loaded?.catch(() => undefined);
      await open?.close();
    },
  };
}

/** A table or a column that is not there, as the words that say to deploy again. */
function changedOr(
  error: unknown,
  path: string,
  table: string,
  words: (error: unknown) => Error = (e) => e as Error,
): Error {
  const code = (error as { code?: string }).code;
  if (code === "42P01" || code === "42703") return new SourceError(sourceChanged(path, table));
  return words(error);
}

/** The allowance a worker was started with, from its environment, or none for a standalone worker. */
export function allowanceFromEnv(env: NodeJS.ProcessEnv): SourceAllowance | undefined {
  const setting = env.VOLVEL_SOURCE_ALLOW_SETTING?.trim();
  if (!setting) return undefined;
  return { allow: env.VOLVEL_SOURCE_ALLOW ?? "", setting };
}
