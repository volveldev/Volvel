import { type JsonReader, typesWith } from "./json-types.js";
import type { RelayedStatement } from "./relayed.js";

/**
 * A data source only workers reach (decision 0024), as the row layer reads it: its statements are
 * compiled on the control plane and relayed to a worker (`relayedDb`), which answers each value as
 * the engine's text, with each column's type as the engine's protocol named it. Here that text is
 * read back as the engine's own driver would read it, so a row read through a worker is the same
 * JSON as one read directly (#594).
 */

/** What a worker answers a `select` with (`SelectAnswer` of `@volvel/worker`). */
export interface WorkerAnswer {
  columns: string[];
  rows: (string | null)[][];
  more: boolean;
  /** Each column's type: Postgres's OID; MySQL's field type and length; SQL Server's TDS type name. */
  types?: { type: number | string; length?: number }[];
  /** Each value cut at the worker's limit: its row, its column, and how long it was. */
  cut?: [number, number, number][];
}

/** The rows of an answer that stopped at a limit of the worker's: its page ends early. */
const early = new WeakSet<object>();

/**
 * Whether these rows are an answer that stopped at a worker's limit (200 rows, 256 KB): the page
 * they make ends there, and the next carries on from it.
 */
export const endedEarly = (rows: readonly unknown[]) => early.has(rows);

/** A statement as a worker is given it: one SELECT, with values JSON carries as they are. */
export function workerStatement(statement: RelayedStatement): {
  sql: string;
  parameters: unknown[];
} {
  if (!/^\s*select\s/i.test(statement.sql)) {
    throw new Error("A data source reached only through workers is only read.");
  }
  const parameters = statement.parameters.map((value) => {
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "bigint") return value.toString();
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      throw new Error("A value of this kind cannot be sent to a worker.");
    }
    return value;
  });
  return { sql: statement.sql, parameters };
}

/** A zero date of MySQL's, which no day is. */
const ZERO = /^0000-|-00(?:[- ]|$)/;
/** MySQL's field types, by the number it sends. */
const MYSQL = { TINY: 1, TIMESTAMP: 7, DATE: 10, DATETIME: 12, NEWDATE: 14, BIT: 16, JSON: 245 };

/** A MySQL value as the control plane's own pool reads it (external-mysql.ts). */
function mysqlValue(type: number, length: number, text: string, readJson: JsonReader): unknown {
  switch (type) {
    case MYSQL.DATETIME:
    case MYSQL.TIMESTAMP:
      return ZERO.test(text) ? null : `${text.replace(" ", "T")}Z`;
    case MYSQL.DATE:
    case MYSQL.NEWDATE:
      return ZERO.test(text) ? null : text;
    case MYSQL.JSON:
      return readJson(text);
    case MYSQL.BIT:
      return length === 1 ? text === "1" : text;
    case MYSQL.TINY:
      return length === 1 ? text !== "0" : text;
    default:
      return text;
  }
}

/** SQL Server's TDS types that `tedious` gives as JavaScript numbers. */
const SQLSERVER_NUMBERS = new Set(["TinyInt", "SmallInt", "Int", "Float", "Real", "FloatN"]);
/** And as a `Date`. */
const SQLSERVER_MOMENTS = new Set([
  "Date",
  "DateN",
  "DateTime",
  "DateTimeN",
  "DateTime2",
  "DateTime2N",
  "SmallDateTime",
  "DateTimeOffset",
  "DateTimeOffsetN",
]);

/**
 * A SQL Server value as `tedious` gives it on the control plane. Its row layer writes most values
 * as text in the statement (`sqlserverTextSql`); what it leaves as sent (a `bit`, an integer, a
 * count) comes back as `tedious`'s own boolean or number. A `bigint` stays text, as `tedious` gives it.
 */
function sqlserverValue(type: string, length: number, text: string): unknown {
  if (type === "Bit" || type === "BitN") return text === "1";
  if (SQLSERVER_NUMBERS.has(type) || (type === "IntN" && length <= 4)) return Number(text);
  if (SQLSERVER_MOMENTS.has(type)) return new Date(text);
  return text;
}

/** What a cut value says, in the cell, of what is left out. */
export const cutWords = (text: string, length: number) =>
  `${text}… (cut: ${length.toLocaleString("en-US")} characters in all)`;

/**
 * An answer's rows as the engine's own driver would give them, by the type the engine named for
 * each column. A value sent cut stays text, and says so. An answer that stopped at the worker's
 * limit is marked (`endedEarly`).
 */
export function answerRows(
  engine: "postgres" | "mysql" | "sqlserver",
  answer: WorkerAnswer,
  readJson: JsonReader = JSON.parse,
): Record<string, unknown>[] {
  const types = typesWith(readJson);
  const convert = answer.columns.map((_, index): ((text: string) => unknown) => {
    const named = answer.types?.[index];
    if (!named) return (text) => text;
    if (engine === "sqlserver")
      return (text) => sqlserverValue(String(named.type), named.length ?? 0, text);
    if (engine === "postgres") {
      return types.getTypeParser(Number(named.type), "text") as (text: string) => unknown;
    }
    return (text) => mysqlValue(Number(named.type), named.length ?? 0, text, readJson);
  });
  const cut = new Map(
    (answer.cut ?? []).map(([row, column, length]) => [`${row}:${column}`, length]),
  );
  const rows = answer.rows.map((row, at) =>
    Object.fromEntries(
      answer.columns.map((name, index) => {
        const text = row[index] ?? null;
        if (text === null) return [name, null];
        const whole = cut.get(`${at}:${index}`);
        if (whole !== undefined) return [name, cutWords(text, whole)];
        return [name, (convert[index] as (text: string) => unknown)(text)];
      }),
    ),
  );
  if (answer.more) early.add(rows);
  return rows;
}
