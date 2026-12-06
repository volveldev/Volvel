/**
 * A model as the console edits it (#403): its body, as the `model` kind has it, and the small
 * rules the editor needs to write one that passes the checks. The checks themselves are the
 * server's (`POST …/models/check`, the one validator the CLI and every deploy run): nothing here
 * decides whether a model is right.
 */

import type { WriteMode } from "../kit/pipelines.tsx";
import { sqlName } from "../kit/sqlParameters.ts";

export type Rules =
  | { type: "open" }
  | { type: "owner"; column: string }
  | {
      type: "rules";
      rules: { allow: "read" | "write" | "all"; when: Record<string, unknown> }[];
    };

export type ModelTrigger =
  | { type: "schedule"; cron: string; timezone?: string }
  | { type: "manual" }
  | { type: "inputs"; quietSeconds?: number; longestWaitSeconds?: number };

export type ModelTest =
  | { type: "not_null"; column: string }
  | { type: "unique"; columns: string[] }
  | { type: "accepted_values"; column: string; values: (string | number | boolean)[] }
  | { type: "references"; column: string; table: string; to?: string };

/** A model's body, as the `model` kind (schemas/kinds/model.v1.schema.json) has it. */
export interface ModelBody {
  description?: string;
  sql: string;
  writeMode?: WriteMode;
  mergeKey?: string[];
  /** For a history (decision 0020): what dates a change, what opens a version, what a full read closes. */
  history?: { at?: string; track?: string[]; gone?: "close" | "keep" };
  /** Read only new rows: past the highest `by`, less `lookback` (decision 0019). */
  incremental?: { by: string; lookback?: string | number };
  /** Partitions of the derived table on `incremental.by` (decision 0021). */
  partition?: "day" | "week" | "month";
  /** With `partition`: how much is kept, as `24 months`. */
  keep?: string;
  columns?: Record<string, { description?: string; references?: string }>;
  display?: string;
  rules?: Rules;
  indexes?: string[][];
  triggers?: ModelTrigger[];
  freshness?: { withinSeconds: number };
  tests?: ModelTest[];
  renamedFrom?: string;
}

/** A change to some settings of a body: a setting given as nothing is taken out. */
export type ModelChange = { [K in keyof ModelBody]?: ModelBody[K] | undefined };

/** The kind and version a model's draft is saved as. */
export const MODEL = { kind: "model", schemaVersion: 1 } as const;

/** The columns the platform adds to every table, a derived table's too. A SELECT may not give them. */
export const PLATFORM_COLUMNS = ["id", "created_at", "updated_at"] as const;

/** The folder a model is in, which is its pipeline: `sales` for `sales/daily`, `""` at the top. */
export const folderOf = (path: string): string =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";

/** A model's name in its folder: `daily` for `sales/daily`. */
export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** A path as the `model` kind takes one: lowercase words with `_` or `-`, joined by `/`. */
export const MODEL_PATH = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/;

/**
 * A body as it is saved: what says nothing is left out, so the file holds only what was set (a
 * `replace` is the default, an empty list is no list), and the key only with a merge or a history.
 */
export function tidyModel(body: ModelBody): ModelBody {
  const out: ModelBody = { sql: body.sql };
  if (body.description?.trim()) out.description = body.description.trim();
  if (body.writeMode && body.writeMode !== "replace") out.writeMode = body.writeMode;
  const keyed = body.writeMode === "merge" || body.writeMode === "history";
  if (keyed && body.mergeKey && body.mergeKey.length > 0) out.mergeKey = body.mergeKey;
  if (body.writeMode === "history" && body.history) {
    const { at, track, gone } = body.history;
    const kept = {
      ...(at ? { at } : {}),
      ...(track && track.length > 0 ? { track } : {}),
      ...(gone && gone !== "close" ? { gone } : {}),
    };
    if (Object.keys(kept).length > 0) out.history = kept;
  }
  if (body.incremental?.by) out.incremental = body.incremental;
  // Partitions are cut on `incremental.by`, and `keep` counts partitions: each goes with what it
  // needs, so a model made whole again is not refused for them (decision 0021 §1).
  if (body.incremental?.by && body.partition) {
    out.partition = body.partition;
    if (body.keep?.trim()) out.keep = body.keep.trim();
  }
  const columns = Object.fromEntries(
    Object.entries(body.columns ?? {})
      .map(([name, note]) => [
        name,
        {
          ...(note.description?.trim() ? { description: note.description.trim() } : {}),
          ...(note.references ? { references: note.references } : {}),
        },
      ])
      .filter(([, note]) => Object.keys(note as object).length > 0),
  );
  if (Object.keys(columns).length > 0) out.columns = columns;
  if (body.display) out.display = body.display;
  if (body.rules && body.rules.type !== "open") out.rules = body.rules;
  if (body.indexes && body.indexes.length > 0) out.indexes = body.indexes;
  if (body.triggers && body.triggers.length > 0) out.triggers = body.triggers;
  if (body.freshness) out.freshness = body.freshness;
  if (body.tests && body.tests.length > 0) out.tests = body.tests;
  if (body.renamedFrom) out.renamedFrom = body.renamedFrom;
  return out;
}

/** A table the starter reads: its path and the columns it has, the platform's first. */
export interface StarterTable {
  name: string;
  columns: { name: string }[];
}

/**
 * The first body of a new model, one that passes the checks: it names its columns (a `*` would
 * give the platform's `id`, `created_at` and `updated_at`, which a model may not give), and a
 * merge has its key. Reading a table, it selects that table's own columns.
 */
export function starterModel(options: {
  writeMode: WriteMode;
  reads?: StarterTable | undefined;
  key?: string | undefined;
}): ModelBody {
  const own = (options.reads?.columns ?? [])
    .map((column) => column.name)
    .filter((name) => !(PLATFORM_COLUMNS as readonly string[]).includes(name));
  const sql = options.reads
    ? own.length > 0
      ? `select\n${own.map((name) => `  ${name}`).join(",\n")}\nfrom ${sqlName(options.reads.name)}\n`
      : `select\n  count(*) as rows\nfrom ${sqlName(options.reads.name)}\n`
    : "select\n  date_trunc('day', now()) as day\n";
  const key =
    options.writeMode === "merge"
      ? [options.key ?? (options.reads ? own[0] : "day") ?? "rows"]
      : undefined;
  return tidyModel({ sql, writeMode: options.writeMode, ...(key ? { mergeKey: key } : {}) });
}

/** A problem with a model, as the check route says it (`ProblemIssue`). */
export interface ModelIssue {
  /** Where, as the CLI prints it: the model, or its file and line. */
  path: string;
  message: string;
  model?: string;
  /** Where in the manifest, as a JSON pointer: `/body/sql`, `/body/mergeKey`, `/body/tests/2/column`. */
  field?: string;
  /** What is wrong, without where. */
  sentence?: string;
  /** For a problem in the SQL: its line and column in the SQL, from 1. */
  line?: number;
  column?: number;
}

/** A table the SQL reads, where it names it first, and what it is. */
export interface ModelInputRead {
  name: string;
  line: number;
  column: number;
  kind: "model" | "table" | "unknown";
}

/** What the check route answers. */
export interface ModelCheckAnswer {
  problems: ModelIssue[];
  inputs: ModelInputRead[];
  /** The columns the SELECT gives, or null when only the database can say (a `*`). */
  columns: string[] | null;
  preview: { timeoutSeconds: number; mostRows: number };
}

/** The names a problem suggests in place of a table that is not there: "Did you mean "a" or "b"?" */
export function suggestedNames(problem: Pick<ModelIssue, "message" | "sentence">): string[] {
  const text = problem.sentence ?? problem.message;
  const asked = /Did you mean (.+?)\?/.exec(text)?.[1];
  if (!asked) return [];
  return [...asked.matchAll(/"([^"]+)"/g)].map((match) => match[1] as string);
}

/**
 * The SQL with the table named at a place replaced by another: the name as written there,
 * quoted or not, gives way to the new one, quoted when it needs to be.
 */
export function replaceTableAt(
  sql: string,
  at: { line: number; column: number },
  name: string,
): string {
  const lines = sql.split("\n");
  const line = lines[at.line - 1];
  if (line === undefined) return sql;
  const start = at.column - 1;
  let end = start;
  if (line[start] === '"') {
    const close = line.indexOf('"', start + 1);
    end = close === -1 ? line.length : close + 1;
  } else {
    const word = /^[A-Za-z0-9_]+/.exec(line.slice(start));
    end = start + (word?.[0].length ?? 0);
  }
  lines[at.line - 1] = `${line.slice(0, start)}${sqlName(name)}${line.slice(end)}`;
  return lines.join("\n");
}

/** Whether a problem is about the SQL, and so drawn on its line in the editor. */
export const inSql = (problem: ModelIssue): boolean =>
  problem.field === "/body/sql" || problem.field === "/sql";

/** The setting a problem is about, by its top-level field: `mergeKey`, `tests`, `rules`. */
export const settingOf = (problem: ModelIssue): string =>
  (problem.field ?? "").replace(/^\/body/, "").split("/")[1] ?? "";

/** What a test holds a run to, in a sentence. */
export function testText(test: ModelTest): string {
  switch (test.type) {
    case "not_null":
      return `No row leaves ${test.column || "the column"} empty.`;
    case "unique":
      return test.columns.length > 1
        ? `No two rows have the same ${test.columns.join(", ")}.`
        : `No two rows have the same ${test.columns[0] || "value"}.`;
    case "accepted_values":
      // A short list is said; a long one is counted.
      return test.values.length === 1
        ? `${test.column || "The column"} is always ${test.values[0]}.`
        : test.values.length <= 4
          ? `${test.column || "The column"} is one of ${test.values.join(", ")}.`
          : `${test.column || "The column"} is one of ${test.values.length} values.`;
    case "references":
      return `Every ${test.column || "value"} is in ${test.table || "another table"}${test.to && test.to !== "id" ? `.${test.to}` : ""}.`;
  }
}
