/**
 * SQL Server's half of the one type map (decision 0023 §7): what a SQL Server column becomes in a
 * table of the platform. Values are read as text, written by the reader in its own SELECT
 * (`sqlserverTextSql`), and cast by Postgres into the column's type, as every source's are.
 *
 * Keyed by the type's own name in the catalog: an alias type is read as its base type, as a
 * Postgres domain is. `rowversion` is named `timestamp` there, and is no time.
 */
import type { SourceColumnType, SourceTypeAnswer } from "./source-types.js";

/** A column's type as SQL Server's catalog says it (`sys.columns`, `sys.types`). */
export interface SqlServerType {
  /** The base type's name: `int`, `nvarchar`, `datetime2`; `timestamp` for a rowversion. */
  type: string;
  /** Bytes it holds at most, `-1` for `(max)`. */
  maxLength?: number | undefined;
  precision?: number | undefined;
  /** Digits after the point; for a time, of a second (7 is to 100 nanoseconds). */
  scale?: number | undefined;
  /**
   * The rules a text is compared and ordered by, `SQL_Latin1_General_CP1_CI_AS`: absent for a type
   * that has none, and from a worker older than 0.15.
   */
  collation?: string | undefined;
}

/**
 * What a column is called whose type the catalog does not say: a type that somebody made in .NET,
 * which has no base type to read it as. An alias type's base type is always said, also to a login
 * that may not see the type itself (#1303).
 */
export const SQLSERVER_TYPE_UNSAID = "user-defined type";

/**
 * A column's type as the reads of the catalog name it, of `sys.columns c` and a **left** join of
 * `sys.types t`: that view shows a type somebody made only to a login with a right on it, and an
 * inner join would leave its columns out without a word (#1303). An alias type is its base type.
 */
export const SQLSERVER_TYPE_SQL = `case when t.is_user_defined = 0 then t.name
  else coalesce(type_name(c.system_type_id), '${SQLSERVER_TYPE_UNSAID}') end`;

/** The types taken as they are, by name: no note, no conversion. */
const TAKEN: Record<string, SourceColumnType> = {
  bit: "boolean",
  tinyint: "integer",
  smallint: "integer",
  int: "integer",
  bigint: "integer",
  // Every write raises it: a good column to read new rows by (decision 0023 §6).
  timestamp: "integer",
  rowversion: "integer",
  float: "number",
  real: "number",
  char: "text",
  varchar: "text",
  nchar: "text",
  nvarchar: "text",
  text: "text",
  ntext: "text",
  sysname: "text",
  date: "date",
  datetimeoffset: "timestamp",
  uniqueidentifier: "uuid",
};

/** Types the platform cannot hold at all: left out, as Postgres's `bytea` is. */
const LEFT_OUT = new Set(["binary", "varbinary", "image", SQLSERVER_TYPE_UNSAID]);

/** The one map's answer for a SQL Server type. */
export function sqlserverColumnType(column: SqlServerType): SourceTypeAnswer {
  const taken = TAKEN[column.type];
  if (taken) return { type: taken };
  switch (column.type) {
    case "decimal":
    case "numeric":
      return { type: "number", note: "numeric" };
    case "money":
    case "smallmoney":
      return { type: "number", conversion: "numeric" };
    case "datetime2":
    case "datetime":
    case "smalldatetime":
      return { type: "timestamp", conversion: "zone", note: "zone" };
  }
  if (LEFT_OUT.has(column.type)) return { type: null, note: "left-out" };
  // `time` (it is no moment), `xml`, `sql_variant`, `hierarchyid`, the spatial types, and any other.
  return { type: "text", conversion: "text", note: "as-text" };
}

/** SQL Server's name, quoted: `[a]]b]`. */
export const sqlserverName = (name: string) => `[${name.replaceAll("]", "]]")}]`;

/**
 * A time cut to the microsecond, never rounded: Postgres holds microseconds and rounds a 7th digit
 * (`9999-12-31 23:59:59.9999999` would become the year 10000).
 */
const cut = (ref: string) => `dateadd(nanosecond, -(datepart(nanosecond, ${ref}) % 1000), ${ref})`;

/**
 * The SELECT expression that reads a column as the text Postgres casts into its platform type
 * (decision 0023 §7). A time without a zone is read as its wall time, `yyyy-mm-ddThh:mi:ss.fffffff`:
 * the worker turns it into a moment in its zone. Written by the platform, never by a person.
 */
export function sqlserverTextSql(name: string, column: SqlServerType): string {
  const ref = sqlserverName(name);
  switch (column.type) {
    case "bit":
      return `cast(${ref} as char(1))`;
    case "tinyint":
    case "smallint":
    case "int":
    case "bigint":
      return `cast(${ref} as varchar(20))`;
    case "decimal":
    case "numeric":
      return `cast(${ref} as varchar(50))`;
    case "money":
    case "smallmoney":
      // Style 2 keeps four decimals; a plain cast keeps two.
      return `convert(varchar(30), ${ref}, 2)`;
    case "float":
    case "real":
      return `convert(varchar(30), ${ref}, 3)`;
    case "date":
      return `convert(varchar(10), ${ref}, 23)`;
    case "datetime2":
      return `convert(varchar(27), ${cut(ref)}, 126)`;
    case "datetime":
    case "smalldatetime":
      return `convert(varchar(27), ${cut(`cast(${ref} as datetime2)`)}, 126)`;
    case "datetimeoffset":
      // Style 127 gives the moment in UTC, with its Z.
      return `convert(varchar(34), ${cut(ref)}, 127)`;
    case "time":
      return `cast(${cut(ref)} as varchar(16))`;
    case "uniqueidentifier":
      return `lower(cast(${ref} as char(36)))`;
    case "xml":
      return `cast(${ref} as nvarchar(max))`;
    case "timestamp":
    case "rowversion":
      return `cast(cast(${ref} as bigint) as varchar(20))`;
    case "sql_variant":
      return `cast(${ref} as nvarchar(4000))`;
    case "hierarchyid":
    case "geography":
    case "geometry":
      return `${ref}.ToString()`;
    case "char":
    case "varchar":
    case "nchar":
    case "nvarchar":
    case "text":
    case "ntext":
    case "sysname":
      return ref;
    case SQLSERVER_TYPE_UNSAID:
      // Its value is read by its own code, which this login may have no right to run.
      return `N'(${SQLSERVER_TYPE_UNSAID})'`;
    default:
      return `cast(${ref} as nvarchar(max))`;
  }
}
