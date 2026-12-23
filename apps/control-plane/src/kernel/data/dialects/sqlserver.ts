import { sql } from "@volvel/db";
import { sqlserverTextSql } from "@volvel/manifest";
import type { AnyDb, RowDialect, RowFailure, Sql } from "../dialect.js";
import type { ColumnMeta } from "../rows.js";
import { isSqlCollation, SQL_COLLATIONS } from "./sqlserver-collations.js";

/**
 * SQL Server, read-only (decision 0023 §8, #591): the row layer's reads, spoken in T-SQL,
 * measured equal to Postgres's answers on the same rows. No `write`: a write is refused before any
 * SQL (`writerOf`). SQL Server's writes are designed, not built (#415).
 *
 * SQL Server 2017 and later: no `datetrunc` (2022's), no `group by` position, `like` takes `[` as
 * a wildcard, and a page (`offset … fetch`) needs an `order by`.
 */

/** Text to look for, with `%`, `_`, `[` and `\` taken literally (`escape '\'`). */
const pattern = (text: string) => `%${text.replace(/[\\%_[]/g, "\\$&")}%`;

/** Case-blind and accent-keeping, as Postgres's `ilike` is, whatever the column's own collation. */
const COLLATION = sql.raw("Latin1_General_100_CI_AS_SC_UTF8");

/** The types `tedious` gives as Postgres's driver would: read as they are. */
const AS_SENT = new Set([
  "bit",
  "tinyint",
  "smallint",
  "int",
  "bigint",
  "float",
  "real",
  "char",
  "varchar",
  "nchar",
  "nvarchar",
  "text",
  "ntext",
  "sysname",
  // In capitals: the row layer gives it in small letters. Read as it is, its order is SQL Server's
  // own, the order a key compares in.
  "uniqueidentifier",
]);

const BINARY = new Set(["binary", "varbinary", "image"]);

/** A time as SQL Server holds it, as a moment in UTC: a `datetimeoffset` moved to `+00:00`. */
const inUtc = (ref: Sql) =>
  sql`cast(switchoffset(cast(${ref} as datetimeoffset), '+00:00') as datetime2)`;

/** The text types of one byte a character, which a value of a statement (`nvarchar`) is not. */
const NARROW = new Set(["char", "varchar", "text"]);

/** The first day of 1900, a Monday: what days, weeks, months and years are counted from. */
const EPOCH = sql.raw("cast('19000101' as datetime2)");

/**
 * A column in a select list, under its logical name, as the text the platform's type takes
 * exactly: `tedious` gives a `decimal` and `money` as JavaScript numbers and a `datetime2` as a
 * `Date`, losing digits (decision 0023 §4). A time without a zone is read as UTC, as Postgres's
 * row layer reads it, and ends in `Z` so it is read as one.
 */
function selected(column: ColumnMeta): Sql {
  const alias = sql.id(column.name);
  const type = column.sourceType;
  if (!type || AS_SENT.has(type)) return sql`${sql.ref(column.physicalName)} as ${alias}`;
  // Bytes are shown as Postgres shows a `bytea`: `\x` and their hex.
  if (BINARY.has(type))
    return sql`'\\x' + lower(convert(varchar(max), cast(${sql.ref(column.physicalName)} as varbinary(max)), 2)) as ${alias}`;
  const text = sql.raw(sqlserverTextSql(column.physicalName, { type }));
  if (column.conversion === "zone") return sql`${text} + 'Z' as ${alias}`;
  return sql`${text} as ${alias}`;
}

/** What SQL Server's numbers mean (https://learn.microsoft.com/sql/relational-databases/errors-events). */
function failure(error: unknown): RowFailure | undefined {
  const { code, number, message } = error as { code?: string; number?: number; message?: string };
  if (code === "ETIMEOUT" || code === "ECANCEL") return { kind: "timeout" };
  switch (number) {
    // A lock waited for past `lock_timeout`.
    case 1222:
      return { kind: "timeout" };
    case 2627:
    case 2601:
      return { kind: "unique" };
    case 547:
      return /REFERENCE constraint/i.test(message ?? "")
        ? { kind: "referenced" }
        : /FOREIGN KEY/i.test(message ?? "")
          ? { kind: "dangling" }
          : { kind: "check" };
    case 515:
      return { kind: "required" };
    // A value of the wrong type, out of its column's range, or too long for it.
    case 220:
    case 232:
    case 241:
    case 242:
    case 245:
    case 248:
    case 295:
    case 517:
    case 8114:
    case 8115:
    case 8152:
    case 2628:
      return { kind: "fits" };
    case 1946:
      return { kind: "too_long" };
    case 8003:
      return { kind: "too_many" };
    default:
      return undefined;
  }
}

export const sqlserverDialect: RowDialect = {
  connector: "sqlserver",
  selected,
  text: (ref) => sql`convert(nvarchar(max), ${ref}, 126)`,
  always: () => sql`1 = 1`,
  contains: (ref, text) => sql`${ref} collate ${COLLATION} like ${pattern(text)} escape '\\'`,
  lacks: (ref, text) =>
    sql`(${ref} is null or not (${ref} collate ${COLLATION} like ${pattern(text)} escape '\\'))`,
  notIn: (ref, rows) => sql`(${ref} is null or not (${ref} in ${rows}))`,
  among: (ref, values) => sql`${ref} in (${sql.join(values.map((value) => sql`${value}`))})`,
  holds: () => {
    // A list column is a workspace table's: no source has one.
    throw new Error("A SQL Server table has no list columns.");
  },
  // SQL Server orders a `varchar` whose collation is named `SQL_…`, its default, by older rules
  // than an `nvarchar`: `AB-11` comes before `AB10` in one and after it in the other. A value cast
  // to the column's own type and collation is compared by the column's rules, and an index on it
  // serves the read. Any other collation has one set of rules for both.
  typed: (column, value) => {
    const { collation, sourceType = "" } = column;
    if (typeof value !== "string" || !NARROW.has(sourceType)) return undefined;
    if (!collation || !isSqlCollation(collation)) return undefined;
    return sql`cast(${value} collate ${sql.raw(SQL_COLLATIONS[collation])} as varchar(${sql.raw(value.length > 8000 ? "max" : "8000")}))`;
  },
  // Described by a worker older than 0.15, which does not say the collation, or of the older kind
  // with a name this list does not have.
  unsure: ({ collation, sourceType = "" }) =>
    NARROW.has(sourceType) &&
    (!collation || (/^SQL_/i.test(collation) && !isSqlCollation(collation))),
  // A bare name in `order by` is the select list's first, and a column read as text there would be
  // sorted as text: inside an expression, a name is always the table's column.
  order: (ref, descending) =>
    sql`case when ${ref} is null then 1 else 0 end, iif(1 = 1, ${ref}, null) ${sql.raw(descending ? "desc" : "asc")}`,
  page: (limit, offset) =>
    sql`offset ${Math.max(0, Math.floor(offset ?? 0))} rows fetch next ${Math.max(1, Math.floor(limit))} rows only`,
  unordered: () => sql`order by (select null)`,
  ordersByExpression: true,
  // A time the API gives ends in `Z` or an offset; one a cursor carries back, as `text` wrote it,
  // has none and is UTC. A `datetime2` column is compared as UTC, a `datetimeoffset` as its moment.
  time: (value) => {
    const from = sql`cast(switchoffset(cast(${value} as datetimeoffset), '+00:00') as datetime2)`;
    return { from, to: sql`dateadd(millisecond, 1, ${from})` };
  },
  number: (text) => sql`${text}`,
  // Buckets begin at midnight UTC, counted from a Monday: the 2017 equivalent of `datetrunc`.
  bucket: (unit, ref, type) => {
    const at = type === "timestamp" ? inUtc(ref) : sql`cast(${ref} as datetime2)`;
    const start =
      unit === "day"
        ? sql`dateadd(day, datediff(day, ${EPOCH}, ${at}), ${EPOCH})`
        : unit === "week"
          ? sql`dateadd(day, 7 * cast(floor(datediff(day, ${EPOCH}, ${at}) / 7.0) as int), ${EPOCH})`
          : unit === "month"
            ? sql`dateadd(month, datediff(month, ${EPOCH}, ${at}), ${EPOCH})`
            : sql`dateadd(year, datediff(year, ${EPOCH}, ${at}), ${EPOCH})`;
    return type === "timestamp" ? start : sql`cast(${start} as date)`;
  },
  groupBy: (groups) => sql.join(groups.map((group) => group.expression)),
  count: () => sql`count_big(*)`,
  // Sums of integers in decimal, so a column's own size does not overflow; averages as Postgres
  // gives them, never cut to an integer.
  total: (fn, ref, type) =>
    type === "integer"
      ? fn === "sum"
        ? sql`sum(cast(${ref} as decimal(38, 0)))`
        : sql`avg(cast(${ref} as float))`
      : undefined,
  async limited(_db: AnyDb, ms, run) {
    // The request's own limit is the pool's (15 seconds): a shorter one is kept here, and the
    // statement is given up on, with the words of a statement cut off.
    const running = run();
    running.catch(() => {});
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            Object.assign(new Error(`Timeout: Request took longer than ${ms}ms`), {
              code: "ETIMEOUT",
            }),
          ),
        ms,
      );
    });
    try {
      return await Promise.race([running, late]);
    } finally {
      clearTimeout(timer);
    }
  },
  failure,
  maxParameters: 2_100,
};
