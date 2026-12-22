/**
 * MySQL's half of the one type map (decision 0023 §7), beside Postgres's in `source-types.ts`:
 * what each MySQL type becomes in a table of the platform, and the SQL a reader writes to read
 * its value as the text Postgres casts. The same policy as Postgres's (decision 0018 §6): values
 * travel as text, a time without a time zone is read as UTC unless `zones:` names its zone, a type
 * with no column of its own is kept as its text, and one the platform cannot hold is left out.
 *
 * Keyed by `information_schema.columns.data_type`, with `column_type` where it changes the
 * answer: `tinyint(1)` and `bit(1)` are booleans, `unsigned` is said of a `bigint`.
 *
 * It imports only types: a worker's task loads it through `@volvel/manifest/source-types`.
 */
import type { SourceColumnType, SourceTypeAnswer } from "./source-types.js";

/** What MySQL's catalog says of a column, beside its `data_type` (`type`). */
export interface MysqlColumnFacts {
  /** `information_schema.columns.column_type`: `tinyint(1)`, `bigint unsigned`, `enum('a','b')`. */
  columnType?: string | undefined;
  /** Its character set, for a column of text: `utf8mb4`. */
  charset?: string | undefined;
}

/** A MySQL column's type, as the map reads it. */
export interface MysqlType extends MysqlColumnFacts {
  connector: "mysql";
  /** `information_schema.columns.data_type`: `int`, `datetime`, `varchar`. */
  type: string;
}

const TAKEN: Record<string, SourceColumnType> = {
  tinyint: "integer",
  smallint: "integer",
  mediumint: "integer",
  int: "integer",
  integer: "integer",
  bigint: "integer",
  year: "integer",
  float: "number",
  double: "number",
  real: "number",
  char: "text",
  varchar: "text",
  tinytext: "text",
  text: "text",
  mediumtext: "text",
  longtext: "text",
  enum: "text",
  json: "json",
};

const LEFT_OUT = new Set([
  "binary",
  "varbinary",
  "tinyblob",
  "blob",
  "mediumblob",
  "longblob",
  "vector",
]);

const SPATIAL = new Set([
  "geometry",
  "point",
  "linestring",
  "polygon",
  "multipoint",
  "multilinestring",
  "multipolygon",
  "geometrycollection",
  "geomcollection",
]);

/** `tinyint(1)` (MySQL's `boolean`), whether or not it is unsigned. */
const isFlag = (column: MysqlType) =>
  column.type === "tinyint" && /^tinyint\(1\)/i.test(column.columnType ?? "");

/** `bit(1)`; a `bit` with no length is one bit too. */
const isBit = (column: MysqlType) =>
  column.type === "bit" && /^bit(\(1\))?$/i.test((column.columnType ?? "bit").trim());

/** The one map's answer for a MySQL column. */
export function mysqlColumnType(column: MysqlType): SourceTypeAnswer {
  const type = column.type.toLowerCase();
  if (isFlag({ ...column, type })) return { type: "boolean" };
  if (type === "bit") return { type: isBit({ ...column, type }) ? "boolean" : "integer" };
  if (type === "bigint" && /unsigned/i.test(column.columnType ?? ""))
    return { type: "integer", note: "unsigned" };
  if (type === "decimal" || type === "numeric") return { type: "number", note: "numeric" };
  const taken = TAKEN[type];
  if (taken) return { type: taken };
  switch (type) {
    case "date":
    case "timestamp":
      return { type: type === "date" ? "date" : "timestamp", note: "zero-date" };
    case "datetime":
      return { type: "timestamp", conversion: "zone", note: "zone" };
    case "set":
    case "time":
      return { type: "text", note: "as-text" };
  }
  if (SPATIAL.has(type)) return { type: "text", conversion: "text", note: "as-text" };
  if (LEFT_OUT.has(type)) return { type: null, note: "left-out" };
  return { type: "text", note: "as-text" };
}

/** A name as MySQL reads it, whatever it holds. */
export const mysqlName = (name: string) => `\`${name.replaceAll("`", "``")}\``;

/** A day, month or year of 0: MySQL keeps `0000-00-00`, which no Postgres date holds. */
const zero = (ref: string) => `year(${ref}) = 0 or month(${ref}) = 0 or dayofmonth(${ref}) = 0`;

/** A time to the microsecond, as text with no zone. */
const wall = (ref: string) => `date_format(${ref}, '%Y-%m-%d %H:%i:%s.%f')`;

/**
 * The SQL that reads a column's value as the text Postgres casts into its column type, for a
 * reader's SELECT: never an expression a person typed. `ref` is the column, already quoted, or an
 * expression of it (`max(...)`).
 *
 * A `datetime` is read as its wall time: the worker turns it into a moment in its zone
 * (`wallToMoment`). A `timestamp` is MySQL's moment, read in the session's UTC. A `float` is read
 * as the `double` it is, and the reader gives it its own fewest digits (`float32Text`).
 */
export function mysqlTextSql(column: MysqlType, ref: string): string {
  const type = column.type.toLowerCase();
  if (isFlag({ ...column, type })) return `(${ref} <> 0)`;
  if (type === "bit") return `cast(${ref} as unsigned)`;
  switch (type) {
    case "float":
      // MySQL writes a `float` with six digits, and it holds up to nine (#1020). Every version adds
      // so; `cast(… as double)` came with 8.0.17.
      return `(${ref} + 0e0)`;
    case "date":
      return `if(${zero(ref)}, null, ${ref})`;
    case "datetime":
      return `if(${zero(ref)}, null, ${wall(ref)})`;
    case "timestamp":
      return `if(${zero(ref)}, null, concat(${wall(ref)}, '+00'))`;
  }
  if (SPATIAL.has(type)) return `st_astext(${ref})`;
  return ref;
}
