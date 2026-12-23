import { sql } from "@volvel/db";
import type { RowDialect, RowFailure, Sql } from "../dialect.js";
import type { ColumnMeta } from "../rows.js";

/**
 * MySQL, read (decision 0023 §8). Its sources are read-only: it has no `write`, so every write is
 * refused before any SQL (`writerOf`). Its writes are designed on this interface, not built (#415).
 *
 * Values arrive as the pool's `typeCast` makes them (`openExternalMysql`, @volvel/db): a time as
 * ISO 8601 in UTC, booleans and JSON as themselves, numbers as text. The session is UTC, so a
 * `timestamp` is compared and bucketed as the moment it is, and a `datetime` as a time in UTC, as
 * an extract reads it unless `zones:` names its zone.
 */

/** The character a pattern escapes `%`, `_` and itself with: not `\`, which `NO_BACKSLASH_ESCAPES` changes. */
const ESCAPE = "|";
const pattern = (text: string) => `%${text.replace(/[|%_]/g, `${ESCAPE}$&`)}%`;

/** Types the platform cannot hold: shown as their bytes in hex, as Postgres shows a `bytea`. */
const BINARY = new Set(["binary", "varbinary", "tinyblob", "blob", "mediumblob", "longblob"]);

/** The scales a MySQL decimal may have, 0 to 30. */
const SCALES = Array.from({ length: 31 }, (_, scale) => scale);

/** A `float` as a `double`, whose text has every digit; `float32Text` then gives it its own. */
const whole = (column: ColumnMeta, value: Sql) =>
  column.single ? sql`(${value} + 0e0)` : undefined;

/** A column in a select list, under its logical name. */
function selected(column: ColumnMeta): Sql {
  const ref = sql.ref(column.physicalName);
  const as = sql.id(column.name);
  // A spatial type, kept as its text (`mysqlColumnType`).
  if (column.conversion === "text") return sql`st_astext(${ref}) as ${as}`;
  // A `\` by its number: in quotes, `NO_BACKSLASH_ESCAPES` changes what it is.
  if (BINARY.has(column.type))
    return sql`concat(char(92 using utf8mb4), 'x', lower(hex(${ref}))) as ${as}`;
  return sql`${whole(column, ref) ?? ref} as ${as}`;
}

/**
 * Case-blind and accent-keeping, as Postgres's `ilike` is: MySQL's default collation is blind to
 * accents (a search for "n" would find "ñ"), so the text is compared in `utf8mb4_0900_as_ci`,
 * whatever character set the column is in.
 */
const contains = (ref: Sql, text: string) =>
  sql`convert(${ref} using utf8mb4) collate utf8mb4_0900_as_ci like ${pattern(text)} escape ${sql.lit(ESCAPE)}`;

/**
 * A moment the API gives, as the UTC wall time MySQL compares it with, to the microsecond: a
 * cursor's time comes back as the database wrote it.
 */
function utcWall(value: string): string {
  const at = /^(\d{4,}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d)?)(\.\d+)?(Z|[+-]\d\d(?::?\d\d)?)?$/i.exec(
    value.trim(),
  );
  if (!at) return value;
  const [, day, time, fraction = "", zone] = at;
  if (zone === undefined || /^(Z|[+-]00(:?00)?)$/i.test(zone)) return `${day} ${time}${fraction}`;
  const moment = new Date(`${day}T${time}${zone}`);
  if (Number.isNaN(moment.getTime())) return value;
  return `${moment.toISOString().slice(0, 19).replace("T", " ")}${fraction}`;
}

/** What MySQL's errors mean (https://dev.mysql.com/doc/mysql-errors/8.4/en/server-error-reference.html). */
function failure(error: unknown): RowFailure | undefined {
  const { code } = error as { code?: string };
  switch (code) {
    case "ER_QUERY_TIMEOUT":
    case "ER_QUERY_INTERRUPTED":
      return { kind: "timeout" };
    case "ER_DUP_ENTRY":
      return { kind: "unique" };
    case "ER_ROW_IS_REFERENCED_2":
      return { kind: "referenced" };
    case "ER_NO_REFERENCED_ROW_2":
      return { kind: "dangling" };
    case "ER_BAD_NULL_ERROR":
      return { kind: "required" };
    case "ER_CHECK_CONSTRAINT_VIOLATED":
      return { kind: "check" };
    case "ER_TRUNCATED_WRONG_VALUE":
    case "ER_TRUNCATED_WRONG_VALUE_FOR_FIELD":
    case "ER_WRONG_VALUE":
    case "ER_WRONG_VALUE_FOR_TYPE":
    case "ER_DATA_TOO_LONG":
    case "ER_WARN_DATA_OUT_OF_RANGE":
    case "ER_DATA_OUT_OF_RANGE":
      return { kind: "fits" };
    case "ER_CANT_AGGREGATE_2COLLATIONS":
    case "ER_INVALID_CHARACTER_STRING":
      return { kind: "character" };
    case "ER_TOO_LONG_KEY":
      return { kind: "too_long" };
    case "ER_PS_MANY_PARAM":
      return { kind: "too_many" };
    default:
      return undefined;
  }
}

/** Midnight UTC of a day, a Monday, a month's first or a year's first, as the column's own type. */
function bucket(
  unit: "day" | "week" | "month" | "year",
  ref: Sql,
  type: "timestamp" | "date",
): Sql {
  const day =
    unit === "day"
      ? sql`date(${ref})`
      : unit === "week"
        ? sql`date(${ref}) - interval weekday(${ref}) day`
        : unit === "month"
          ? sql`makedate(year(${ref}), 1) + interval (month(${ref}) - 1) month`
          : sql`makedate(year(${ref}), 1)`;
  return type === "timestamp" ? sql`cast(${day} as datetime)` : sql`cast(${day} as date)`;
}

export const mysqlDialect: RowDialect = {
  connector: "mysql",
  selected,
  whole,
  text: (ref) => sql`cast(${ref} as char)`,
  always: () => sql`true`,
  contains,
  lacks: (ref, text) => sql`not coalesce(${contains(ref, text)}, false)`,
  notIn: (ref, rows) => sql`not coalesce(${ref} in ${rows}, false)`,
  among: (ref, values) =>
    values.length === 0 ? sql`false` : sql`${ref} in (${sql.join(values.map((v) => sql`${v}`))})`,
  holds: () => {
    // A list column is a workspace table's alone: a source has none.
    throw new Error("A MySQL table has no list columns.");
  },
  order: (ref, descending) => sql`(${ref} is null), ${ref} ${sql.raw(descending ? "desc" : "asc")}`,
  page: (limit, offset) =>
    offset === undefined ? sql`limit ${limit}` : sql`limit ${limit} offset ${offset}`,
  time: (value) => {
    const wall = utcWall(value);
    return {
      from: sql`cast(${wall} as datetime(6))`,
      to: sql`(cast(${wall} as datetime(6)) + interval 1000 microsecond)`,
    };
  },
  number: (text) => {
    const found = /^-?\d+(?:\.(\d+))?$/.exec(text);
    // One written with an exponent is a double's own text, and compared as a double is right.
    if (!found || text.length > 64) return sql`${text}`;
    const digits = Math.min(found[1]?.length ?? 0, 30);
    return sql`cast(${text} as decimal(65, ${sql.lit(SCALES[digits])}))`;
  },
  place: (column, ref) =>
    column.sourceType === "enum" || column.sourceType === "set"
      ? sql`cast(${ref} as unsigned)`
      : undefined,
  bucket,
  groupBy: (groups) => sql.join(groups.map((group) => sql.raw(String(group.position)))),
  count: () => sql`count(*)`,
  // Every statement is held to the pool's own limit (`max_execution_time`, 15 seconds), as a
  // Postgres source's is outside a transaction.
  limited: (_db, _ms, run) => run(),
  failure,
  maxParameters: 65_535,
};
