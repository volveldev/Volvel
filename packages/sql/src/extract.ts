import {
  codeSpan,
  type DescribedSourceTable,
  literal,
  type ModelExtract,
  type SourceColumnType,
  type SourceConversion,
  SYSTEM_COLUMNS,
  sourceColumnType,
  sourceTypeLine,
} from "@volvel/manifest";

/**
 * An extract model's columns (decision 0018 §6): the source table's columns, as a worker last
 * described them, through the one type map. The deploy makes the derived table from them, the
 * model check names them, and an extract's run (#521) reads them with their conversions.
 */

/** A column an extract copies. */
export interface ExtractColumn {
  /** The source's name for it. */
  source: string;
  /** The derived table's name for it: the source's, or the one `rename` gives. */
  name: string;
  /** The column type it becomes. */
  type: SourceColumnType;
  /** Its type in the source, as Postgres names it (`int8`, `_text`, `timestamp`). */
  sourceType: string;
  /** How its value is converted on the way, when it is not taken as it is. */
  conversion?: SourceConversion;
  /** For a time without a time zone: the zone it is read in. */
  zone?: string;
}

/** What an extract copies, and what is wrong with it, from a description of its source table. */
export interface ExtractShape {
  columns: ExtractColumn[];
  /** The deploy review's lines: a numeric's digits, a zone, a type kept as text, a column left out. */
  lines: string[];
  problems: { field: string; message: string }[];
}

const COLUMN_NAME = /^[a-z][a-z0-9_]*$/;
const COLUMN_NAME_MAX = 55;
const code = codeSpan;

/** Whether `zone` is a time zone Postgres and the platform both know. */
export function knownZone(zone: string): boolean {
  if (zone === "UTC") return true;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** An extract's columns, from what a worker last read of its source table. */
export function extractShape(
  extract: ModelExtract,
  table: DescribedSourceTable,
  sourceLabel = `${extract.source}.${extract.table}`,
): ExtractShape {
  const problems: ExtractShape["problems"] = [];
  const lines: string[] = [];
  const columns: ExtractColumn[] = [];
  const byName = new Map(table.columns.map((column) => [column.name, column]));
  const has = table.columns.map((column) => column.name);
  const listedOut = has.length <= 12 ? ` It has ${has.map(code).join(", ")}.` : "";
  (extract.columns ?? []).forEach((name, index) => {
    if (!byName.has(name)) {
      problems.push({
        field: `/body/extract/columns/${index}`,
        message: `${code(name)} is not a column of ${sourceLabel}, as a worker last read it.${listedOut}`,
      });
    }
  });
  const chosen = extract.columns
    ? table.columns.filter((column) => extract.columns?.includes(column.name))
    : table.columns;
  const chosenNames = new Set(chosen.map((column) => column.name));
  for (const [field, map] of [
    ["rename", extract.rename],
    ["zones", extract.zones],
  ] as const) {
    for (const name of Object.keys(map ?? {})) {
      if (!chosenNames.has(name)) {
        problems.push({
          field: `/body/extract/${field}/${name}`,
          message: byName.has(name)
            ? `${code(name)} is not among the columns the extract copies. Add it to \`columns\`, or take it out of ${codeSpan(field)}.`
            : `${code(name)} is not a column of ${sourceLabel}, as a worker last read it.${listedOut}`,
        });
      }
    }
  }
  const given = new Map<string, string>();
  const reserved = new Set<string>(SYSTEM_COLUMNS);
  for (const column of chosen) {
    const answer = sourceColumnType(column, table.connector);
    const named = extract.rename?.[column.name];
    const name = named ?? column.name;
    const at = extract.columns ? extract.columns.indexOf(column.name) : -1;
    const field =
      named !== undefined
        ? `/body/extract/rename/${column.name}`
        : at === -1
          ? "/body/extract"
          : `/body/extract/columns/${at}`;
    if (answer.type === null) {
      if (extract.columns) {
        problems.push({
          field,
          message: `${code(column.name)} is ${column.type}, which a table's column cannot hold. Take it out of \`columns\`.`,
        });
      } else {
        lines.push(sourceTypeLine(column.name, column, answer) ?? "");
      }
      continue;
    }
    const zone = extract.zones?.[column.name];
    if (zone !== undefined && answer.conversion !== "zone") {
      problems.push({
        field: `/body/extract/zones/${column.name}`,
        message: `${code(column.name)} is ${column.type}, not a time without a time zone: only such a column is read in a zone. Take it out of \`zones\`.`,
      });
    } else if (zone !== undefined && !knownZone(zone)) {
      problems.push({
        field: `/body/extract/zones/${column.name}`,
        message: `"${literal(String(zone))}" is not a time zone. Name one as the IANA list does, as \`America/Los_Angeles\` or \`Europe/Madrid\`.`,
      });
    }
    if (reserved.has(name)) {
      problems.push({
        field,
        message: `${code(name)} is a column every derived table has of its own. Give the source's ${code(column.name)} another name under \`extract.rename\`, as ${codeSpan(`${column.name}: ${column.name === "id" ? `${table.name}_id` : column.name === "updated_at" ? "changed_at" : "made_at"}`)}.`,
      });
      continue;
    }
    if (!COLUMN_NAME.test(name) || name.length > COLUMN_NAME_MAX) {
      problems.push({
        field,
        message: `"${literal(String(name))}" cannot be a column's name: a name is small letters, digits and \`_\`, from a letter, at most ${COLUMN_NAME_MAX}. Give it another under \`extract.rename\`.`,
      });
      continue;
    }
    const other = given.get(name);
    if (other !== undefined) {
      problems.push({
        field,
        message: `${code(other)} and ${code(column.name)} would both be ${code(name)}. Give one of them another name under \`extract.rename\`.`,
      });
      continue;
    }
    given.set(name, column.name);
    const read = answer.conversion === "zone" ? (zone ?? "UTC") : undefined;
    columns.push({
      source: column.name,
      name,
      type: answer.type,
      sourceType: column.type,
      ...(answer.conversion ? { conversion: answer.conversion } : {}),
      ...(read !== undefined ? { zone: read } : {}),
    });
    const line = sourceTypeLine(name, column, answer, read);
    if (line) lines.push(line);
  }
  // A MySQL table that keeps no snapshot is read all the same, not as one moment (decision 0023 §5).
  if (table.engine) {
    lines.push(
      `${codeSpan(table.name)} is ${table.engine}, which keeps no snapshot: rows written during the copy may be missed or read twice, and writes to it wait while it is read.`,
    );
  }
  if (problems.length === 0 && columns.length === 0) {
    problems.push({
      field: "/body/extract",
      message: `${sourceLabel} has no column a table's column can hold.`,
    });
  }
  return { columns, lines: lines.filter(Boolean), problems };
}
