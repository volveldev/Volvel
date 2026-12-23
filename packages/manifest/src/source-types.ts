/**
 * The one type map (decision 0018 §6): what a Postgres type becomes in a table of the platform,
 * whether it comes from a data source's table or from a SQL model's SELECT. The worker builds an
 * extract's conversions from it, the control plane types a derived table's columns with it, and a
 * source's table pages show and write their columns through it, so that all three say the same.
 *
 * It is keyed by Postgres's own name for a type (`pg_type.typname`), with a domain read as its
 * base type and an enum and an array known by `typtype` and `typcategory`: not by
 * `information_schema.data_type`, which says `USER-DEFINED` for a `citext` and an enum alike.
 * SQL Server's types have their own map (`source-types-sqlserver.ts`), asked through the same
 * `sourceColumnType` with the source's connector.
 *
 * The rule that makes it one map: a type with no conversion is taken as it is everywhere. A type
 * with one is converted by an extract, which has no SELECT to write it in, and a SQL model's
 * SELECT is refused with the conversion to write.
 *
 * A column of another engine is tagged with its `connector` (decision 0023 §7), and answered by
 * that engine's half of the map: MySQL's is `source-types-mysql.ts`, SQL Server's
 * `source-types-sqlserver.ts`.
 */
import { codeSpan } from "./markdown-words.js";
import type { SourceConnectorName } from "./source-connectors.js";
import { type MysqlColumnFacts, type MysqlType, mysqlColumnType } from "./source-types-mysql.js";

import { type SqlServerType, sqlserverColumnType } from "./source-types-sqlserver.js";

export * from "./source-floats.js";
export * from "./source-types-mysql.js";
export * from "./source-types-sqlserver.js";
export * from "./source-zones.js";

/** The column types a source's value can become: the ones a value read as text can be cast to. */
export type SourceColumnType =
  "integer" | "number" | "text" | "boolean" | "timestamp" | "date" | "json" | "uuid";

/**
 * How a value is turned into its column's type, as the reader writes it in its own SQL: never an
 * expression a person typed. `zone` reads a timestamp without a time zone as a moment in a zone,
 * UTC unless the extract names one for the column.
 */
export type SourceConversion = "text" | "numeric" | "json" | "zone";

/** Why the deploy review says something about a column, when it does. */
export type SourceTypeNote =
  /** A `numeric` kept as a `number`: about 15 significant digits are kept. */
  | "numeric"
  /** A time without a time zone, read as a moment in a zone (UTC unless one is named). */
  | "zone"
  /** A `citext`: kept as text, its comparisons are no longer case-blind. */
  | "case"
  /** A type the platform has no column for, kept as its text. */
  | "as-text"
  /** A domain: kept as its base type, its check is not. */
  | "domain"
  /** A type the platform cannot hold at all (`bytea`): left out. */
  | "left-out"
  /** A MySQL date or time, whose zero date (`0000-00-00`) no Postgres date holds: read as empty. */
  | "zero-date"
  /** A MySQL `bigint unsigned`: a value past 2^63 - 1 is refused when it lands. */
  | "unsigned";

/** A column's type as Postgres's catalog says it (`pg_type`), with a domain's base type read. */
export interface PostgresType {
  /** `pg_type.typname` of the base type: `int8`, `_text` for an array of text. */
  type: string;
  /** `pg_type.typtype` of the base type: `b` base, `e` enum, `r` range, `c` composite. */
  typtype?: string | undefined;
  /** `pg_type.typcategory` of the base type: `A` for an array. */
  category?: string | undefined;
  /** The domain's own name, for a column whose type is a domain. */
  domain?: string | undefined;
  /** The engine the type is of, for a source that is not Postgres (decision 0023 §7). */
  connector?: SourceConnectorName | undefined;
}

/**
 * A column of a source's table, as a worker's `describe-source` task reads it from the catalog:
 * Postgres's fields, MySQL's, or SQL Server's (decision 0023 §7), by its connector.
 */
export interface DescribedSourceColumn
  extends PostgresType,
    MysqlColumnFacts,
    Partial<Omit<SqlServerType, "type">> {
  name: string;
  nullable: boolean;
  /** MySQL: the engine sets it whenever the row changes (`ON UPDATE CURRENT_TIMESTAMP`, #672). */
  onUpdate?: boolean | undefined;
}

/** A table of a source, as a worker last described it (decision 0018 §5). */
export interface DescribedSourceTable {
  name: string;
  columns: DescribedSourceColumn[];
  /** Its primary key, when that is one column. */
  key: string | null;
  /**
   * A MySQL table's storage engine, when it keeps no snapshot (`MyISAM`): its read is not one
   * moment (decision 0023 §5). Absent for one that does.
   */
  engine?: string | undefined;
  /** The kind of database it is in (decision 0023 §1). Absent: Postgres, as before 0.12. */
  connector?: SourceConnectorName | undefined;
  /**
   * About how many rows it held at the read, as the engine's catalog said (#672): null when it
   * had no figure. Absent from a worker older than 0.12.2, which does not say.
   */
  rows?: number | null | undefined;
}

/** What the one map answers for a type. */
export interface SourceTypeAnswer {
  /** The column type it becomes, or `null` for one the platform cannot hold. */
  type: SourceColumnType | null;
  /** How its value is converted on the way, when it is not taken as it is. */
  conversion?: SourceConversion;
  /** What the deploy review says of it, when anything. */
  note?: SourceTypeNote;
}

/** The types taken as they are, by `typname`. */
const TAKEN: Record<string, SourceColumnType> = {
  int2: "integer",
  int4: "integer",
  int8: "integer",
  float4: "number",
  float8: "number",
  // What `sum`, `avg` and a literal `1.5` give. The platform has no exact decimal (owner, 0.10).
  numeric: "number",
  text: "text",
  varchar: "text",
  bpchar: "text",
  name: "text",
  bool: "boolean",
  timestamptz: "timestamp",
  date: "date",
  json: "json",
  jsonb: "json",
  uuid: "uuid",
};

/**
 * The one map's answer for a type, of a column in a database of `connector` (or the column's own
 * `connector`): Postgres's map unless another is named.
 */
export function sourceColumnType(
  column: (PostgresType | MysqlType) & Partial<Omit<SqlServerType, "type">>,
  connector?: SourceConnectorName,
): SourceTypeAnswer {
  const engine = connector ?? column.connector;
  if (engine === "sqlserver") return sqlserverColumnType(column);
  if (engine === "mysql") return mysqlColumnType(column as MysqlType);
  return postgresColumnType(column as PostgresType);
}

/** Postgres's half of the map. */
function postgresColumnType(column: PostgresType): SourceTypeAnswer {
  const domain = column.domain ? ({ note: "domain" } as const) : {};
  if (column.category === "A") return { type: "json", conversion: "json", ...domain };
  if (column.typtype === "e") return { type: "text", conversion: "text", ...domain };
  const taken = TAKEN[column.type];
  if (taken) {
    if (column.type === "numeric") return { type: taken, note: "numeric" };
    return { type: taken, ...domain };
  }
  switch (column.type) {
    case "timestamp":
      return { type: "timestamp", conversion: "zone", note: "zone" };
    case "citext":
      return { type: "text", conversion: "text", note: "case" };
    case "money":
      return { type: "number", conversion: "numeric", ...domain };
    case "bytea":
      return { type: null, note: "left-out" };
    default:
      return { type: "text", conversion: "text", note: "as-text" };
  }
}

/**
 * The conversion of a column, as SQL a person writes it in a SELECT: the suggestion a SQL model's
 * refusal gives. `name` is the column's name as the SELECT gives it.
 */
export function conversionSql(name: string, conversion: SourceConversion, zone = "UTC"): string {
  switch (conversion) {
    case "text":
      return `${name}::text`;
    case "numeric":
      return `${name}::numeric`;
    case "json":
      return `to_jsonb(${name})`;
    case "zone":
      return `${name} at time zone '${zone.replaceAll("'", "''")}'`;
  }
}

/**
 * What the deploy review says of an extract's column, or `undefined` when nothing is worth saying.
 * `zone` is the zone the extract reads a time without a time zone in.
 */
export function sourceTypeLine(
  column: string,
  sourceType: PostgresType & Partial<SqlServerType>,
  answer: SourceTypeAnswer,
  zone = "UTC",
): string | undefined {
  switch (answer.note) {
    case "numeric":
      return `${codeSpan(column)} is numeric, kept as a number: about 15 significant digits are kept.`;
    case "zone":
      return `${codeSpan(column)} is a time without a time zone: it is read as ${zone}${zone === "UTC" ? ". Name its zone under `extract.zones` if it is another" : ""}.${sourceType.connector === "mysql" ? " A zero date (0000-00-00) is read as empty." : ""}${sourceType.type === "datetime2" && sourceType.scale === 7 ? " It is kept to the microsecond." : ""}`;
    case "case":
      return `${codeSpan(column)} is citext, kept as text: comparisons of its values are now case-sensitive.`;
    case "as-text":
      return `${codeSpan(column)} is ${sourceType.type}, which a table's column cannot hold: it is kept as its text.`;
    case "domain":
      return `${codeSpan(column)} is the domain ${sourceType.domain}, kept as ${answer.type}: the domain's check is not kept.`;
    case "left-out":
      return `${codeSpan(column)} is ${sourceType.type}, which a table's column cannot hold: it is left out.`;
    case "zero-date":
      return `${codeSpan(column)} is a MySQL ${sourceType.type}: a zero date (0000-00-00) is read as empty.`;
    case "unsigned":
      return `${codeSpan(column)} is bigint unsigned, kept as an integer: a value above 9223372036854775807 is refused, and the refusal names its row's key.`;
    default:
      return undefined;
  }
}
