import type { Kysely, sql } from "@volvel/db";
import { SOURCE_CONNECTORS, type SourceConnectorName, sourceReadOnlyWords } from "@volvel/manifest";
import { HttpError } from "../errors.js";
import { mysqlDialect } from "./dialects/mysql.js";
import { postgresDialect } from "./dialects/postgres.js";
import { sqlserverDialect } from "./dialects/sqlserver.js";
import type { Bucket, ColumnMeta, Row, RowTarget } from "./rows.js";

// biome-ignore lint/suspicious/noExplicitAny: rows of a custom table have no fixed shape
export type AnyDb = Kysely<any>;
/** A piece of SQL, written with Kysely's `sql`: names are quoted by the engine's own compiler. */
export type Sql = ReturnType<typeof sql>;

/**
 * The databases the row layer can speak to (decision 0023): a workspace's own tables are Postgres,
 * and a source's are the database its connector names. One list, `@volvel/manifest`'s source
 * connectors: the platform's set, closed.
 */
export type RowConnector = SourceConnectorName;

/** How each is named to people (decision 0023 §1), from the same list. */
export const CONNECTOR_TITLES: Record<RowConnector, string> = Object.fromEntries(
  Object.values(SOURCE_CONNECTORS).map((c) => [c.name, c.title]),
) as Record<RowConnector, string>;

/**
 * An engine's refusal, as the row layer answers it (`translate`, and the names `naming` gives a
 * workspace table's constraints). A dialect classifies its own codes; the words are the row
 * layer's, the same for every engine. A missing table or column, a refused sign-in and an address
 * that cannot be reached are a source's problem, in `sourceProblem`'s words (@volvel/manifest).
 */
export type RowFailure =
  /** The statement ran past its limit. */
  | { kind: "timeout" }
  /** A row rule refused the write (Postgres's row-level security). */
  | { kind: "denied" }
  /** Another row already holds a unique value: its column when the engine says it, its constraint. */
  | { kind: "unique"; column?: string; constraint?: string }
  /** The row is still referred to by another. */
  | { kind: "referenced" }
  /** A reference names a row that does not exist. */
  | { kind: "dangling" }
  /** A column that must hold a value was given none. */
  | { kind: "required"; column?: string }
  /** A check constraint refused the row, by its name. */
  | { kind: "check"; constraint?: string }
  /** A value is not of its column's type, or out of its range. */
  | { kind: "fits" }
  /** A character the database cannot store. */
  | { kind: "character" }
  /** A value too long for an index on its column. */
  | { kind: "too_long" }
  /** More bound values than one statement carries. */
  | { kind: "too_many" };

/**
 * Everything the row layer says differently to each database (decision 0023 §8). `rows.ts` builds
 * its statements from these pieces and holds no engine's SQL of its own: a fourth engine is a
 * dialect, and the row layer does not change. Postgres's is the SQL the row layer always wrote.
 *
 * Reading is built for every engine a source can be in 0.12. Writing (`write`) is built for
 * Postgres alone: Volvel reads MySQL and SQL Server sources and does not write to them, and a write
 * to one is refused before any SQL (`refuseWrite`). Their writes are designed on this same
 * interface but not built, and no release is planned for them (#415).
 */
export interface RowDialect {
  connector: RowConnector;

  // ----- Reading -----

  /**
   * A column in a select list under its logical name, read as the platform's type needs it: a
   * time without a zone as UTC, a type with no platform type of its own as text, a date as text so
   * no time zone touches it.
   */
  selected(column: ColumnMeta): Sql;
  /**
   * A value of `column`, or its least or most, with every digit it holds, where the engine writes
   * fewer: MySQL's `float`. Absent, or `undefined` for a column: the value is read as it is.
   */
  whole?(column: ColumnMeta, value: Sql): Sql | undefined;
  /** A value as text: to compare a key or a display as text, and a time as the database wrote it. */
  text(ref: Sql): Sql;
  /** A condition always true, for a statement with no filter: `true`; `1 = 1` in SQL Server. */
  always(): Sql;
  /**
   * Case-blind, accent-keeping containment of `text`, its `%`, `_` and `\` (and SQL Server's `[`)
   * taken literally: `ilike`; `like … collate utf8mb4_0900_as_ci`;
   * `collate Latin1_General_100_CI_AS_SC_UTF8 like … escape '\'`.
   */
  contains(ref: Sql, text: string): Sql;
  /** The rows that do not contain `text`, an empty value among them. */
  lacks(ref: Sql, text: string): Sql;
  /** A value that is not among the rows of `rows` (a subquery), an empty value among them. */
  notIn(ref: Sql, rows: Sql): Sql;
  /** A value among a list, of the engine's `type`: `= any ($1::text[])`; `in (…)` elsewhere. */
  among(ref: Sql, values: readonly unknown[], type: "text" | "uuid"): Sql;
  /** A list column (a workspace's `enum_list`) holding one value: `@> array[…]`. Postgres only. */
  holds(ref: Sql, value: string): Sql;
  /**
   * A value to compare with a column as the engine orders that column, where a value as it is sent
   * would be compared by other rules: SQL Server's `varchar` (#1302). Absent, or `undefined`: the
   * value as it is sent.
   */
  typed?(column: ColumnMeta, value: unknown): Sql | undefined;
  /**
   * Whether the rules a column is ordered by are not known, so that no page may start after one of
   * its values: pages are then counted. Absent: they always are.
   */
  unsure?(column: ColumnMeta): boolean;
  /** A sort term with empty values last: `nulls last`; `case when x is null then 1 else 0 end, x`. */
  order(ref: Sql, descending: boolean): Sql;
  /**
   * A page: `limit n offset m`; `offset m rows fetch next n rows only` in SQL Server, which needs
   * an order (the key, or every column, always gives one). No offset where the page starts after a
   * row.
   */
  page(limit: number, offset?: number): Sql;
  /**
   * A moment the API gives, in milliseconds, as the bounds of its whole millisecond (a column may
   * hold microseconds): from it, and up to the next. `from` alone is a cursor's time.
   */
  time(value: string): { from: Sql; to: Sql };
  /**
   * A number a double cannot hold, given as the text the database wrote, to compare with a column
   * of numbers with no digit lost: a cursor's. MySQL would compare it as a double.
   */
  number(text: string): Sql;
  /**
   * For a column that sorts by the place of its value in a list, and is compared by the value's
   * letters (MySQL's `enum` and `set`): the place, for the next page to go on by what the rows
   * are sorted by. Absent, or `undefined` for a column: the column is compared as it sorts.
   */
  place?(column: ColumnMeta, ref: Sql): Sql | undefined;
  /**
   * Days, weeks (from Monday), months and years, at midnight UTC: `date_trunc(…, 'UTC')`;
   * `date(x)` and kin; `dateadd(day, datediff(day, 0, x), 0)` and kin (not `datetrunc`, which is
   * SQL Server 2022's). A date's bucket is a date.
   */
  bucket(unit: Bucket, ref: Sql, type: "timestamp" | "date"): Sql;
  /** The `group by` list: positions where the engine takes them, the expressions where not (SQL Server). */
  groupBy(groups: { position: number; expression: Sql }[]): Sql;
  /** Every row counted: `count(*)`; `count_big(*)`. */
  count(): Sql;
  /**
   * Runs `run` with its statements cut off after `ms`: `set_config('statement_timeout', …)` for the
   * rest of the transaction; MySQL's `max_execution_time`; the request's own timeout.
   */
  limited<T>(db: AnyDb, ms: number, run: () => Promise<T>): Promise<T>;
  /** An engine's error, as one the row layer has words for; nothing for any other. */
  failure(error: unknown): RowFailure | undefined;
  /** Bound values one statement may carry: 65,535 for Postgres and MySQL, 2,100 for SQL Server. */
  maxParameters: number;
  /**
   * What orders rows where nothing else does, for an engine whose page needs an order (SQL
   * Server's `offset … fetch`): `order by (select null)`. Absent: nothing is written.
   */
  unordered?(): Sql;
  /**
   * Whether an `order by` term is written over the expression rather than its name in the select
   * list: SQL Server takes a select list's name only bare, never inside `case`.
   */
  ordersByExpression?: boolean;
  /**
   * A sum or an average that gives Postgres's answer: SQL Server averages integers as integers and
   * sums them in the column's own size. Absent: `sum(x)`, `avg(x)`.
   */
  total?(fn: "sum" | "avg", ref: Sql, type: string): Sql | undefined;

  // ----- Writing -----

  /** How it writes rows. Absent: Volvel reads the engine's sources and does not write to them. */
  write?: RowWriter;
}

/**
 * How a dialect writes rows (decision 0023 §8). Postgres writes and reads back in one statement
 * (`returning`). Designed for MySQL and SQL Server (decision 0023 §7), not built and not planned
 * for a release (#415):
 *
 * - **MySQL** has no `RETURNING`. A generated key: one row a statement, and `last_insert_id()`
 *   after each (it gives the first key of a multi-row insert). Keys given: one multi-row insert.
 *   Then `select … where key in (…)` in the same transaction. An update is `update`, then the
 *   select by key; 0 rows matched is "not found". A delete is `select key … for update`, then
 *   `delete`. An upsert is `insert … as new on duplicate key update c = new.c` (never the
 *   deprecated `values()`), allowed only where `on` is the table's only unique key, since MySQL
 *   matches any of them. An `auto_increment` column is written only when given. On write: JSON as
 *   `cast(? as json)`, a moment as UTC wall text, a boolean as `1` or `0`.
 * - **SQL Server** refuses `OUTPUT` without `INTO` on a table with a trigger (error 334), so every
 *   write is `… output inserted.<key> into @k` (`deleted.<key>` for a delete), then
 *   `select … where key in (select k from @k)` in the same batch; `SCOPE_IDENTITY()` is not
 *   needed. An upsert is `merge … with (holdlock) … output inserted.<key> into @k`. An `identity`
 *   column is never written (it would need `identity_insert`). Parameters are typed from the
 *   column (`nvarchar` against a `varchar` key loses its index), a moment is UTC wall text and a
 *   `datetimeoffset` ends in `Z`. At most 2,100 values a statement.
 * - Every engine: a table with no single key takes added rows, not changes, and an added row is
 *   given back as written, with the columns it did not set empty.
 *
 * Each gives rows as the database holds them, under the columns' logical names, for the row layer
 * to shape.
 */
export interface RowWriter {
  /** A value as the engine takes it on write: `::jsonb`, `::text[]`; `cast(? as json)`; a typed parameter. */
  bound(column: ColumnMeta, value: unknown): Sql;
  /**
   * Inserts rows and gives them back as the table holds them (defaults, generated keys, what
   * triggers changed). A value left out, or empty where the column is required and has a default,
   * takes the default.
   */
  insert(db: AnyDb, target: RowTarget, rows: Map<ColumnMeta, unknown>[]): Promise<Row[]>;
  /**
   * Updates one row by key and gives it back, or nothing when no row the caller may see has it.
   * A workspace's table has its `updated_at` set too.
   */
  update(
    db: AnyDb,
    target: RowTarget,
    key: unknown,
    values: Map<ColumnMeta, unknown>,
  ): Promise<Row | undefined>;
  /**
   * Some columns of one row, which stays locked until the transaction ends: nobody else changes it
   * between this read and the write that follows from it.
   */
  hold(
    db: AnyDb,
    target: RowTarget,
    key: unknown,
    columns: readonly ColumnMeta[],
  ): Promise<Row | undefined>;
  /** Deletes one row by key: whether one was deleted. */
  remove(db: AnyDb, target: RowTarget, key: unknown): Promise<boolean>;
  /** Deletes rows by key and gives back the keys deleted. */
  delete(db: AnyDb, target: RowTarget, keys: unknown[]): Promise<unknown[]>;
  /** Inserts rows, or updates the row whose `on` (a unique column) already holds the value. */
  upsert(
    db: AnyDb,
    target: RowTarget,
    rows: Map<ColumnMeta, unknown>[],
    on: ColumnMeta,
  ): Promise<Row[]>;
}

/**
 * The dialect of each engine this version speaks: the one list of what it reads. A source of
 * another kind is refused with `source_unsupported` before a connection is opened (`openSource`).
 */
export const ROW_DIALECTS: Partial<Record<RowConnector, RowDialect>> = {
  postgres: postgresDialect,
  mysql: mysqlDialect,
  sqlserver: sqlserverDialect,
};

/**
 * Why a source of an engine Volvel only reads takes no writes: the refusal of a write, and
 * what its table's page says above its rows (POLISH-010), in the same words.
 */
export const readOnlyWords = (connector: RowConnector) => sourceReadOnlyWords(connector);

/** The dialect a table's rows are read and written in: a workspace's table is Postgres. */
export function dialectOf(target: Pick<RowTarget, "connector">): RowDialect {
  const connector = target.connector ?? "postgres";
  const dialect = ROW_DIALECTS[connector];
  if (!dialect)
    throw new HttpError(
      409,
      "source_unsupported",
      `This version of Volvel does not read ${CONNECTOR_TITLES[connector]} sources.`,
    );
  return dialect;
}

/** The writer of a table's dialect, or the refusal of a write to an engine this version only reads. */
export function writerOf(target: Pick<RowTarget, "connector">): RowWriter {
  const dialect = dialectOf(target);
  if (!dialect.write)
    throw new HttpError(409, "source_read_only", readOnlyWords(dialect.connector));
  return dialect.write;
}
