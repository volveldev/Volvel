/**
 * A data source's schema as a history (decision 0026): how two descriptions of a table are
 * compared, in the platform's terms and per connector, and the words a change and a finding are
 * said in. Pure: the control plane keeps the versions and finds what a change breaks; the console,
 * the CLI and the alert say what this file says.
 */
import {
  type DescribedSourceColumn,
  type DescribedSourceTable,
  type SourceColumnType,
  sourceColumnType,
} from "./source-types.js";

/** The connectors a description may come from (decision 0023 §1). Absent is Postgres. */
export type DescribedConnector = "postgres" | "mysql" | "sqlserver";

/**
 * A described column of any connector (decision 0023 §7): Postgres's (`type`, `typtype`,
 * `category`, `domain`, and `shown` from `format_type` since 0.12), MySQL's (`type` is its
 * `data_type`, with `columnType` as written), SQL Server's (`type` with `maxLength`, `precision`
 * and `scale`).
 */
export interface AnyDescribedColumn extends DescribedSourceColumn {
  /** Postgres: the type as written, `varchar(40)`, `numeric(9,2)`. */
  shown?: string | undefined;
  /** MySQL: `column_type`, as `tinyint(1)`, `int unsigned`, `varchar(40)`. */
  columnType?: string | undefined;
  unsigned?: boolean | undefined;
  charset?: string | undefined;
  /** SQL Server: in characters for a text type, -1 for `max`. */
  maxLength?: number | undefined;
  precision?: number | undefined;
  scale?: number | undefined;
}

/** A described table, with the connector it was read from. */
export interface AnyDescribedTable extends DescribedSourceTable {
  connector?: DescribedConnector | undefined;
  columns: AnyDescribedColumn[];
}

/** A column's type in the platform's terms: what it becomes, how, and as the source writes it. */
export interface PlatformTyped {
  /** The source's type as written: `varchar(12)`, `numeric(9,2)`, `tinyint(1)`. */
  shown: string;
  /** The column type it becomes, or null for one no column holds (left out). */
  type: SourceColumnType | null;
  /** How its value is read into it, or null when it is taken as it is. */
  conversion: string | null;
}

const MYSQL_INTEGER = new Set([
  "tinyint",
  "smallint",
  "mediumint",
  "int",
  "integer",
  "bigint",
  "year",
]);
const MYSQL_TEXT = new Set([
  "char",
  "varchar",
  "tinytext",
  "text",
  "mediumtext",
  "longtext",
  "enum",
  "set",
]);
const MYSQL_LEFT_OUT = new Set([
  "binary",
  "varbinary",
  "tinyblob",
  "blob",
  "mediumblob",
  "longblob",
]);
const MYSQL_SPATIAL = new Set([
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

/** MySQL's map (decision 0023 §7), keyed by `data_type`, with `column_type` where it counts. */
function mysqlTyped(column: AnyDescribedColumn): PlatformTyped {
  const type = column.type.toLowerCase();
  const written = (column.columnType ?? type).toLowerCase();
  const answer = (to: SourceColumnType | null, conversion: string | null = null) => ({
    shown: written,
    type: to,
    conversion,
  });
  if (type === "tinyint" && /^tinyint\(1\)/.test(written)) return answer("boolean");
  if (MYSQL_INTEGER.has(type)) return answer("integer");
  if (type === "decimal" || type === "numeric" || type === "float" || type === "double") {
    return answer("number");
  }
  if (type === "bit") return answer(/^bit\(1\)$/.test(written) ? "boolean" : "integer", "unsigned");
  if (MYSQL_TEXT.has(type)) return answer("text");
  if (type === "date") return answer("date", "zero dates");
  if (type === "datetime") return answer("timestamp", "zone");
  if (type === "timestamp") return answer("timestamp", "utc");
  if (type === "time") return answer("text", "text");
  if (type === "json") return answer("json");
  if (MYSQL_LEFT_OUT.has(type)) return answer(null);
  if (MYSQL_SPATIAL.has(type)) return answer("text", "wkt");
  return answer("text", "text");
}

const SQLSERVER_TEXT = new Set(["char", "varchar", "nchar", "nvarchar", "text", "ntext"]);

/** SQL Server's map (decision 0023 §7), keyed by `type_name(system_type_id)`. */
function sqlServerTyped(column: AnyDescribedColumn): PlatformTyped {
  const type = column.type.toLowerCase();
  const length = column.maxLength === -1 ? "max" : column.maxLength;
  const shown =
    SQLSERVER_TEXT.has(type) && length !== undefined && type !== "text" && type !== "ntext"
      ? `${type}(${length})`
      : (type === "decimal" || type === "numeric") && column.precision !== undefined
        ? `${type}(${column.precision},${column.scale ?? 0})`
        : (type === "datetime2" || type === "datetimeoffset" || type === "time") &&
            column.scale !== undefined
          ? `${type}(${column.scale})`
          : type;
  const answer = (to: SourceColumnType | null, conversion: string | null = null) => ({
    shown,
    type: to,
    conversion,
  });
  switch (type) {
    case "bit":
      return answer("boolean");
    case "tinyint":
    case "smallint":
    case "int":
    case "bigint":
      return answer("integer");
    case "decimal":
    case "numeric":
    case "money":
    case "smallmoney":
    case "float":
    case "real":
      return answer("number");
    case "date":
      return answer("date");
    case "datetime2":
    case "datetime":
    case "smalldatetime":
      return answer("timestamp", "zone");
    case "datetimeoffset":
      return answer("timestamp", "utc");
    case "uniqueidentifier":
      return answer("uuid");
    case "rowversion":
    case "timestamp":
      return answer("integer", "rowversion");
    case "binary":
    case "varbinary":
    case "image":
      return answer(null);
    default:
      return SQLSERVER_TEXT.has(type) ? answer("text") : answer("text", "text");
  }
}

/**
 * A column in the platform's terms, through its connector's one type map (decision 0018 §6,
 * decision 0023 §7), with its type as written for the notes.
 */
export function platformTyped(
  connector: DescribedConnector | undefined,
  column: AnyDescribedColumn,
): PlatformTyped {
  if (connector === "mysql") return mysqlTyped(column);
  if (connector === "sqlserver") return sqlServerTyped(column);
  const answer = sourceColumnType(column);
  return {
    shown: column.shown ?? column.domain ?? column.type,
    type: answer.type,
    conversion: answer.conversion ?? null,
  };
}

/** How much a change weighs for a column an extract copies (decision 0026 §4). */
export type ChangeWeight = "breaks" | "note" | "offered" | "none";

/** What differs between two versions of a table, one change at a time. */
export interface SchemaChange {
  /** The column, for a change to one. */
  column?: string;
  change:
    | "first read"
    | "added"
    | "dropped"
    | "retyped"
    | "nullable"
    | "not null"
    | "key"
    | "gone"
    | "back";
  /** As written in the source, before and after: `numeric(9,2)`, or the key's column. */
  from?: string;
  to?: string;
  /** The column types, for a column added or retyped. */
  fromType?: SourceColumnType | null;
  toType?: SourceColumnType | null;
  weight: ChangeWeight;
}

const sameTyping = (a: PlatformTyped, b: PlatformTyped) =>
  a.type === b.type && a.conversion === b.conversion;

/**
 * Whether two descriptions of a column are of the same type as written. A Postgres column read
 * before 0.12 has no `shown`: it is compared by its `typname` alone, so that the first read that
 * gives it one is not counted as a change (decision 0026 §4).
 */
function sameWritten(
  connector: DescribedConnector | undefined,
  a: AnyDescribedColumn,
  b: AnyDescribedColumn,
): boolean {
  if ((connector ?? "postgres") === "postgres") {
    if ((a.domain ?? null) !== (b.domain ?? null) || a.type !== b.type) return false;
    if (a.shown === undefined || b.shown === undefined) return true;
    return a.shown === b.shown;
  }
  return platformTyped(connector, a).shown === platformTyped(connector, b).shown;
}

/**
 * What changed from one description of a table to the next, column by column, by name, in the
 * platform's terms (decision 0026 §4). `before` is the last version that had the table: null for
 * its first read. `after` null is the table gone. `wasGone` says the version before was its going,
 * so the table is back.
 */
export function compareTables(
  before: AnyDescribedTable | null,
  after: AnyDescribedTable | null,
  wasGone = false,
): SchemaChange[] {
  if (after === null) return before === null ? [] : [{ change: "gone", weight: "breaks" }];
  if (before === null) return [{ change: "first read", weight: "none" }];
  const connector = after.connector ?? before.connector;
  const changes: SchemaChange[] = wasGone ? [{ change: "back", weight: "note" }] : [];
  const had = new Map(before.columns.map((column) => [column.name, column]));
  const has = new Map(after.columns.map((column) => [column.name, column]));
  for (const column of before.columns) {
    if (has.has(column.name)) continue;
    const was = platformTyped(before.connector, column);
    changes.push({
      column: column.name,
      change: "dropped",
      from: was.shown,
      fromType: was.type,
      weight: was.type === null ? "none" : "breaks",
    });
  }
  for (const column of after.columns) {
    const old = had.get(column.name);
    const now = platformTyped(after.connector, column);
    if (!old) {
      changes.push({
        column: column.name,
        change: "added",
        to: now.shown,
        toType: now.type,
        weight: now.type === null ? "none" : "offered",
      });
      continue;
    }
    const was = platformTyped(before.connector, old);
    if (!sameTyping(was, now)) {
      changes.push({
        column: column.name,
        change: "retyped",
        from: was.shown,
        to: now.shown,
        fromType: was.type,
        toType: now.type,
        weight: was.type === null && now.type === null ? "none" : "breaks",
      });
    } else if (!sameWritten(connector, old, column)) {
      changes.push({
        column: column.name,
        change: "retyped",
        from: was.shown,
        to: now.shown,
        fromType: was.type,
        toType: now.type,
        weight: now.type === null ? "none" : "note",
      });
    }
    if (old.nullable !== column.nullable) {
      changes.push({
        column: column.name,
        change: column.nullable ? "nullable" : "not null",
        weight: "note",
      });
    }
  }
  if ((before.key ?? null) !== (after.key ?? null)) {
    changes.push({
      change: "key",
      ...(before.key ? { from: before.key } : {}),
      ...(after.key ? { to: after.key } : {}),
      weight: "note",
    });
  }
  return changes;
}

/**
 * Whether a read found the table as its last version has it: no change at all. A Postgres
 * description that gains `shown` is the same table (decision 0026 §4).
 */
export const sameTable = (before: AnyDescribedTable | null, after: AnyDescribedTable | null) =>
  (before === null && after === null) ||
  (before !== null && after !== null && compareTables(before, after).length === 0);

/** What an extract copies: the source's names of its columns, and the names its table gives them. */
export interface CopiedColumns {
  /** Source name to the table's name. */
  names: Map<string, string>;
  /** Whether the extract lists its columns (`columns:`). */
  listed: boolean;
}

/**
 * The changes against the version an extract's table was built from that weigh for it: each copied
 * column gone or retyped to another column type or conversion breaks it, as its table gone does;
 * a column added is offered; a copied column's other changes are notes. A column it does not copy
 * weighs nothing (decision 0026 §4).
 */
export function changesForExtract(changes: readonly SchemaChange[], copied: CopiedColumns) {
  return changes.flatMap((change): SchemaChange[] => {
    if (change.change === "gone") return [change];
    if (change.column === undefined) return change.change === "key" ? [change] : [];
    if (change.change === "added") return [change];
    if (!copied.names.has(change.column)) return [];
    return [change];
  });
}

/** Whether a set of changes breaks the extract they were weighed for. */
export const breaksExtract = (changes: readonly SchemaChange[]) =>
  changes.some((change) => change.weight === "breaks");

const code = (name: string) => `\`${name}\``;
const typed = (shown: string | undefined, type: SourceColumnType | null | undefined) =>
  `${code(shown ?? "?")}${type === undefined ? "" : type === null ? " (not kept)" : ` (${type})`}`;

/** One change, said as the history and the finding say it (decision 0026 §4). */
export function changeWords(
  change: SchemaChange,
  context: { source: string; table: string; listed?: boolean },
): string {
  const column = change.column ?? "";
  switch (change.change) {
    case "first read":
      return `First read of ${code(context.table)}.`;
    case "gone":
      return `The table ${code(context.table)} is gone from ${context.source}.`;
    case "back":
      return `The table ${code(context.table)} is back in ${context.source}.`;
    case "added":
      return `New column ${code(column)} (${change.toType ?? "not kept"}).${
        change.weight === "offered"
          ? context.listed
            ? ` Add it to \`columns:\` to copy it.`
            : " Deploy the extract again to copy it."
          : ""
      }`;
    case "dropped":
      return `${code(column)} is gone.`;
    case "retyped":
      return change.weight === "note"
        ? `${code(column)} is now ${code(change.to ?? "?")}; it was ${code(change.from ?? "?")}. Its column holds it as before.`
        : `${code(column)} is now ${typed(change.to, change.toType)}; it was ${typed(change.from, change.fromType)}.`;
    case "nullable":
      return `${code(column)} may now be empty.`;
    case "not null":
      return `${code(column)} may no longer be empty.`;
    case "key":
      return change.to
        ? `Its key is now ${code(change.to)}${change.from ? `; it was ${code(change.from)}` : ""}.`
        : `It no longer has a key of one column${change.from ? `; it was ${code(change.from)}` : ""}.`;
  }
}

/** A model a change breaks, in Postgres's words, or one not checked, and why. */
export interface FindingBreak {
  model: string;
  error: string;
}
export interface FindingUnchecked {
  model: string;
  why: "reads a model that breaks" | "code model" | "table gone";
  /** For one that reads a model that breaks: the model it reads. */
  via?: string;
}

/** A finding as the words are made from it. */
export interface FindingFacts {
  source: string;
  table: string;
  extract: string;
  foundAt: Date | string;
  changes: readonly SchemaChange[];
  breaks: readonly FindingBreak[];
  unchecked: readonly FindingUnchecked[];
  /** Whether the extract lists its columns. */
  listed?: boolean;
  /** The extract's `rename:` offer, when exactly one copied column went and one of its type came. */
  rename?: { from: string; to: string } | undefined;
}

const MONTH = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "7 December at 14:20 UTC". */
export function foundWhen(at: Date | string): string {
  const date = new Date(at);
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  return `${date.getUTCDate()} ${MONTH[date.getUTCMonth()]} at ${hh}:${mm} UTC`;
}

/**
 * When exactly one copied column is gone and exactly one column of the same column type is new,
 * the finding offers `rename:` (decision 0026 §4): a rename is never guessed, only offered.
 */
export function renameOffer(
  changes: readonly SchemaChange[],
  copied: CopiedColumns,
): { from: string; to: string } | undefined {
  const dropped = changes.filter((one) => one.change === "dropped" && one.weight === "breaks");
  const added = changes.filter((one) => one.change === "added");
  const gone = dropped[0];
  if (dropped.length !== 1 || !gone?.column) return undefined;
  const like = added.filter((one) => one.toType === gone.fromType);
  const came = like[0];
  if (like.length !== 1 || !came?.column) return undefined;
  return { from: copied.names.get(gone.column) ?? gone.column, to: came.column };
}

/**
 * A finding, in the words every place says it (decision 0026 §6, POLISH-002): the source page,
 * the editors, the graph, the deploy review, the CLI and the alert.
 */
export function findingWords(finding: FindingFacts): {
  headline: string;
  changes: string[];
  consequence: string;
  action: string;
  /** All of it, in one paragraph, for an alert and the CLI. */
  text: string;
} {
  const context = { source: finding.source, table: finding.table, listed: !!finding.listed };
  const headline = `${finding.source} changed on ${foundWhen(finding.foundAt)}, and it breaks ${finding.extract}.`;
  const changes = finding.changes
    .filter((change) => change.weight === "breaks")
    .map((change) => changeWords(change, context));
  const gone = finding.changes.some((change) => change.change === "gone");
  const parts: string[] = ["The extract's next run will fail."];
  if (gone) {
    parts.push("The models downstream keep their rows and are not run on rows it never had.");
  } else if (finding.breaks.length > 0) {
    parts.push(
      `Deploying it again would break ${finding.breaks.map((one) => `${one.model} (${code(one.error)})`).join(" and ")}.`,
    );
  } else {
    parts.push("No model downstream breaks: deploying it again takes the change.");
  }
  const via = finding.unchecked.filter((one) => one.why === "reads a model that breaks");
  if (via.length > 0) {
    parts.push(
      `${via.map((one) => one.model).join(" and ")} ${via.length === 1 ? "reads" : "read"} ${[...new Set(via.map((one) => one.via ?? ""))].filter(Boolean).join(" and ") || "those"}.`,
    );
  }
  const code_ = finding.unchecked.filter((one) => one.why === "code model");
  if (code_.length > 0) {
    parts.push(
      `${code_.map((one) => one.model).join(" and ")} ${code_.length === 1 ? "reads" : "read"} it in code, which is not checked.`,
    );
  }
  const consequence = parts.join(" ");
  const action = gone
    ? `Bring the table back, or change ${finding.extract} to copy another.`
    : finding.rename
      ? `If ${code(finding.rename.from)} was renamed to ${code(finding.rename.to)}, add \`rename: { ${finding.rename.to}: ${finding.rename.from} }\` to the extract: its table keeps ${code(finding.rename.from)}, and nothing downstream changes.`
      : finding.breaks.length > 0
        ? "Change the models, then deploy again."
        : "Deploy again.";
  return {
    headline,
    changes,
    consequence,
    action,
    text: [headline, ...changes, consequence, action].join(" "),
  };
}

/** What a broken model's editor says (decision 0026 §6). */
export const modelBrokenWords = (source: string, error: string) =>
  `A change in ${source} breaks this model: ${code(error)}`;
