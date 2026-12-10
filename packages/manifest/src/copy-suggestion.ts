import type { SourceColumnType } from "./source-types.js";
import { type AnyDescribedTable, platformTyped } from "./source-versions.js";

/**
 * What a source's table says of how to copy it (#672): about how many rows it holds, the column
 * that says when a row changed, and the copy mode that suits it, with why. The control plane
 * works them out from a connector's read, or a worker's; the console, the CLI and the assistant
 * say what it worked out, so that they agree.
 */

/**
 * The names of a column that says when a row changed, matched without regard to case. A column
 * named otherwise is found only by the engine's own word for it (MySQL's `ON UPDATE
 * CURRENT_TIMESTAMP`), or chosen by hand.
 */
export const CHANGE_COLUMN_NAMES = [
  "updated_at",
  "modified_at",
  "last_modified",
  "changed_at",
  "updatedAt",
] as const;

/** About how many rows a table holds, from the engine's catalog: never a `count(*)`. */
export interface RowEstimate {
  estimate: number;
  exact: false;
}

/**
 * The catalog's figure as an estimate, or null when it has none: a negative one is Postgres's
 * "never analyzed", and anything not a number is no count.
 */
export function rowEstimate(value: unknown): RowEstimate | null {
  const figure = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof figure !== "number" || !Number.isFinite(figure) || figure < 0) return null;
  return { estimate: Math.round(figure), exact: false };
}

/** The column that says when a row changed. */
export interface ChangeColumn {
  /** Its name in the source. */
  column: string;
  /** Its type as the source names it: `timestamptz`, `datetime`, `datetime2`. */
  type: string;
  /**
   * A time without a time zone (decision 0026's `zone`): read as UTC unless the extract names its
   * zone under `zones`.
   */
  zone?: true;
}

/** A column of a source's table, as the search for a change column reads it. */
export interface ChangeCandidate {
  name: string;
  /** Its type as the source names it. */
  sourceType: string;
  /** The column type the one type map gives it; null for one left out. */
  type: SourceColumnType | null;
  /** A time without a time zone. */
  zone: boolean;
  nullable: boolean;
  /** The engine sets it when the row changes (MySQL's `ON UPDATE CURRENT_TIMESTAMP`). */
  onUpdate?: boolean | undefined;
}

const NAMED = CHANGE_COLUMN_NAMES.map((name) => name.toLowerCase());

/**
 * The column that says when a row changed: a time that is never empty, named as one of
 * `CHANGE_COLUMN_NAMES` (the first of them the table has), or else one the engine sets on every
 * change. Null when the table has none.
 */
export function changeColumnOf(columns: readonly ChangeCandidate[]): ChangeColumn | null {
  const times = columns.filter((one) => one.type === "timestamp" && !one.nullable);
  const rank = (one: ChangeCandidate) => NAMED.indexOf(one.name.toLowerCase());
  const named = times
    .filter((one) => rank(one) >= 0)
    .sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : 1));
  const found = named[0] ?? times.find((one) => one.onUpdate === true);
  if (!found) return null;
  return { column: found.name, type: found.sourceType, ...(found.zone ? { zone: true } : {}) };
}

/** The copy mode that suits a table, and why, in the words board 04 says it in. */
export type CopySuggestion =
  | {
      /** Each run copies only the rows changed since the last copy. */
      copy: "changed";
      /** The source's column that says when a row changed: `incremental.by`. */
      by: string;
      /** The source's key the rows are matched on: `writeMode: merge`, `mergeKey`. */
      key: [string];
      reason: string;
      /**
       * The change column is a time without a time zone, and the extract names none: its zone is
       * for a person to name under `extract.zones`, never guessed. Until then it is read as UTC.
       */
      nameZone?: true;
    }
  | {
      /** Each run copies the whole table. */
      copy: "whole";
      reason: string;
    };

/**
 * How a table is best copied (#672): with a key and a change column, only the changed rows,
 * matched on the key; otherwise the whole table, saying what is missing. The names are the
 * source's: an extract names its columns as its derived table does (`rename`), so a source's
 * `updated_at` is `changed_at` there. `zones` are the extract's, by the source's names.
 */
export function suggestCopy(
  table: { key: string | null; changes: ChangeColumn | null },
  zones: Readonly<Record<string, string>> = {},
): CopySuggestion {
  const { key, changes } = table;
  if (key && changes) {
    const unnamed = changes.zone === true && !zones[changes.column];
    return {
      copy: "changed",
      by: changes.column,
      key: [key],
      reason: `Rows whose ${changes.column} is newer than the last copy, matched on ${key}. The first run copies everything.${unnamed ? ` ${changes.column} has no time zone: name the one its times are in, or they are read as UTC.` : ""}`,
      ...(unnamed ? { nameZone: true as const } : {}),
    };
  }
  if (!changes && !key) {
    return {
      copy: "whole",
      reason:
        "No column says when a row changed, and no key matches rows, so each run copies the whole table.",
    };
  }
  return {
    copy: "whole",
    reason: changes
      ? "No key, so changed rows cannot be matched: each run copies the whole table."
      : "No column says when a row changed, so each run copies the whole table.",
  };
}

/** What a source's table says of how to copy it, as every place that lists its tables gives it. */
export interface CopyFacts {
  /**
   * About how many rows it holds; null when the catalog has no figure. Absent when the reader
   * did not say (a worker older than 0.12.2): no count is shown, never a false zero.
   */
  rows?: RowEstimate | null;
  /** The column that says when a row changed, or null. */
  changes: ChangeColumn | null;
  /** How it is best copied, and why. */
  suggestion: CopySuggestion;
}

/** A table's copy facts, from its key, its catalog's figure and its columns. */
export function copyFacts(
  table: { key: string | null; rows?: number | null | undefined; columns: ChangeCandidate[] },
  zones?: Readonly<Record<string, string>>,
): CopyFacts {
  const changes = changeColumnOf(table.columns);
  return {
    ...(table.rows === undefined ? {} : { rows: rowEstimate(table.rows) }),
    changes,
    suggestion: suggestCopy({ key: table.key, changes }, zones),
  };
}

/** The copy facts of a table as a worker last described it (decision 0018 §5). */
export function describedCopyFacts(
  table: AnyDescribedTable,
  zones?: Readonly<Record<string, string>>,
): CopyFacts {
  return copyFacts(
    {
      key: table.key,
      ...(table.rows === undefined ? {} : { rows: table.rows }),
      columns: table.columns.map((column) => {
        const typed = platformTyped(table.connector, column);
        return {
          name: column.name,
          sourceType: typed.shown,
          type: typed.type,
          zone: typed.conversion === "zone",
          nullable: column.nullable,
          onUpdate: column.onUpdate,
        };
      }),
    },
    zones,
  );
}
