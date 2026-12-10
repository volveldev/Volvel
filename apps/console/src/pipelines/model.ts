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
  | { type: "references"; column: string; table: string; to?: string }
  | { type: "sql"; name: string; description?: string; sql: string };

/** What a code model's code may use at run time, as a script's (decision 0017 §1). */
export interface CodeModelUses {
  connections?: string[];
  connectionGroups?: string[];
  secrets?: string[];
  variables?: string[];
  sources?: string[];
}

/** A model's body, as the `model` kind (schemas/kinds/model.v1.schema.json) has it. */
export interface ModelBody {
  description?: string;
  /** A SQL model's SELECT. A code model has none: the editor holds it as empty, and never saves it. */
  sql: string;
  /** `typescript` for a code model (decision 0017): its rows come from its code, run on a worker. */
  language?: "sql" | "typescript";
  /** A code model's code, as the console keeps it. */
  source?: { language: "typescript"; code: string };
  /** A code model's name for its code in the bundle, which the server writes. */
  entry?: string;
  /** A code model's row, as JSON Schema, read from its code's `output` export when it is saved. */
  output?: Record<string, unknown>;
  schemaSource?: "code";
  /** The tables and models a code model's code reads, which are its inputs on the graph. */
  reads?: string[];
  uses?: CodeModelUses;
  /** A code model's worker pool. Without one, the default pool. */
  worker?: string | undefined;
  timeoutSeconds?: number | undefined;
  memoryMb?: number | undefined;
  retries?: { limit: number; delaySeconds: number; backoff: boolean } | undefined;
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
  /** An extract's source table (decision 0018; #527): its rows are a data source's, read by a worker. */
  extract?: ModelExtract | undefined;
}

/** An extract's source table, and how its columns are copied, as the `model` kind has it. */
export interface ModelExtract {
  /** The data source, by path. */
  source: string;
  /** Its table, in the schema the source is bound to. */
  table: string;
  /** The source's columns copied. Left out, every column a table can hold. */
  columns?: string[] | undefined;
  /** The derived table's name for a source column, by the source's name. */
  rename?: Record<string, string> | undefined;
  /** The time zone of a source column of times without a zone, by the source's name. UTC by default. */
  zones?: Record<string, string> | undefined;
}

/** A change to some settings of a body: a setting given as nothing is taken out. */
export type ModelChange = { [K in keyof ModelBody]?: ModelBody[K] | undefined };

/**
 * A change, or one worked out from the body as it is when the change is made: a list a click adds
 * to or takes from reads the latest draft, not the one its screen last drew (#713).
 */
export type ModelChangeFrom = ModelChange | ((now: ModelBody) => ModelChange);

/** The body with a change made to it. */
export const changedBody = (now: ModelBody, next: ModelChangeFrom): ModelBody =>
  ({ ...now, ...(typeof next === "function" ? next(now) : next) }) as ModelBody;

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
  const code = isCodeModel(body);
  const extract = isExtractModel(body);
  // A code model and an extract have no SQL: the editor holds it as empty, and it is not saved.
  const out = (code || extract ? {} : { sql: body.sql }) as ModelBody;
  if (body.description?.trim()) out.description = body.description.trim();
  if (body.extract) out.extract = tidyExtract(body.extract);
  if (code) {
    out.language = "typescript";
    if (body.source) out.source = body.source;
    if (body.entry) out.entry = body.entry;
    if (body.output) out.output = body.output;
    if (body.schemaSource) out.schemaSource = body.schemaSource;
    if (body.reads && body.reads.length > 0) out.reads = body.reads;
    const uses = Object.fromEntries(
      Object.entries(body.uses ?? {}).filter(([, names]) => (names ?? []).length > 0),
    );
    if (Object.keys(uses).length > 0) out.uses = uses;
    if (body.worker) out.worker = body.worker;
    if (body.timeoutSeconds !== undefined) out.timeoutSeconds = body.timeoutSeconds;
    if (body.memoryMb !== undefined) out.memoryMb = body.memoryMb;
    // No tries again is no `retries`, as a code model's default is.
    if (body.retries && body.retries.limit > 0) out.retries = body.retries;
  }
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
  // needs, so a model made whole again is not refused for them (decision 0021 §1). Only a SQL
  // model is partitioned: a code model's rows come from its code, an extract's from its source.
  if (!code && !extract && body.incremental?.by && body.partition) {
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

/** Whether a body is an extract's: `extract: { source, table }` (decision 0018). */
export const isExtractModel = (body: Pick<ModelBody, "extract">): boolean =>
  body.extract !== undefined;

/** An extract as it is saved: an empty list, rename or zone left out, and a rename to itself. */
export function tidyExtract(extract: ModelExtract): ModelExtract {
  const out: ModelExtract = { source: extract.source, table: extract.table };
  if (extract.columns && extract.columns.length > 0) out.columns = extract.columns;
  const rename = Object.entries(extract.rename ?? {})
    .map(([from, to]) => [from, to.trim()] as const)
    .filter(([from, to]) => to !== "" && to !== from);
  if (rename.length > 0) out.rename = Object.fromEntries(rename);
  // UTC is the default: said, it is left out.
  const zones = Object.entries(extract.zones ?? {}).filter(([, zone]) => zone && zone !== "UTC");
  if (zones.length > 0) out.zones = Object.fromEntries(zones);
  return out;
}

/** The first body of a new extract: its source table, copied whole, and how its rows are written. */
export function starterExtract(options: {
  source: string;
  table: string;
  writeMode: WriteMode;
  /** The source table's own key, for a merge. */
  key?: string | null | undefined;
  /** The source table's columns, by name: one named as a derived table's own is given another. */
  columns?: readonly string[] | undefined;
}): ModelBody {
  const rename = Object.fromEntries(
    (options.columns ?? [])
      .filter((name) => (PLATFORM_COLUMNS as readonly string[]).includes(name))
      .map((name) => [name, platformRename(name, options.table)]),
  );
  const key = options.key ? (rename[options.key] ?? options.key) : undefined;
  return tidyModel({
    sql: "",
    extract: {
      source: options.source,
      table: options.table,
      ...(Object.keys(rename).length > 0 ? { rename } : {}),
    },
    writeMode: options.writeMode,
    ...(options.writeMode === "merge" && key ? { mergeKey: [key] } : {}),
  });
}

/**
 * A name for a source column named as a derived table's own column: the one the check suggests,
 * `visit_id` for a table `visit`'s `id`, `changed_at` and `made_at`.
 */
export function platformRename(name: string, table: string): string {
  if (name === "updated_at") return "changed_at";
  if (name === "created_at") return "made_at";
  const stem = table
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^[^a-z]+/, "");
  return `${stem || "source"}_id`.slice(0, 55);
}

/** Whether a body is a code model's: `language: typescript` (decision 0017). */
export const isCodeModel = (body: Pick<ModelBody, "language">): boolean =>
  body.language === "typescript";

/**
 * A new code model's code (decision 0017; #509's notes): it exports `output`, one row as a
 * z.object whose fields are its table's columns, and a default function that yields the rows.
 * Reading a table, it reads it through `ctx.table`, which the model's Reads allows.
 */
export function starterModelCode(reads?: string): string {
  const read = reads
    ? `  // It may read only the tables its Reads lists.
  const read = await ctx.table(${JSON.stringify(reads)}).find({ limit: 100 });
  ctx.log.info("Read rows", { count: read.length });
`
    : "";
  return `import { type ScriptContext, z } from "@volvel/sdk";

/** One row of the table this model builds: each field is a column, in this order. */
export const output = z.object({
  day: z.iso.date(),
  note: z.string(),
});

/**
 * The rows. Yield them one at a time: Volvel checks each against \`output\` and writes them into
 * the model's table. The code only reads: it writes no table itself.
 */
export default async function* (ctx: ScriptContext) {
${read}  yield { day: new Date().toISOString().slice(0, 10), note: "Hello from code" };
}
`;
}

/** The first body of a new code model: its code, what it reads, and how its rows are written. */
export function starterCodeModel(options: {
  writeMode: WriteMode;
  reads?: string | undefined;
}): ModelBody {
  return tidyModel({
    sql: "",
    language: "typescript",
    source: { language: "typescript", code: starterModelCode(options.reads) },
    writeMode: options.writeMode,
    ...(options.writeMode === "merge" ? { mergeKey: ["day"] } : {}),
    ...(options.reads ? { reads: [options.reads] } : {}),
  });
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
  /** For an extract (decision 0018): its source table as a worker last read it. */
  extract?: {
    describedAt: string | null;
    columns: { name: string; source: string; type: string; sourceType: string; zone?: string }[];
    /** What the deploy review will say of its types. */
    lines: string[];
  };
  /**
   * A change found in a data source that names this model (decision 0026 §6): the extract it
   * breaks, or a SQL model downstream Postgres refuses against the changed table.
   */
  finding?: SourceFindingMark;
}

/** A finding of a data source's schema history, as it marks a model (#597). */
export interface SourceFindingMark {
  id: string;
  source: string;
  table: string;
  extract: string;
  is: "extract" | "breaks";
  headline: string;
  /** What to say on this model, as every place says it. */
  text: string;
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

/** The most values of a "one of" test said one by one: past it, they are counted (#683). */
export const VALUES_SAID = 5;

/** "northside, riverside or hilltop": a few values, as a sentence lists them. */
export function orList(values: readonly (string | number | boolean)[]): string {
  const said = values.map(String);
  return said.length <= 1
    ? (said[0] ?? "")
    : `${said.slice(0, -1).join(", ")} or ${said[said.length - 1]}`;
}

/**
 * What a test holds a run to, in a sentence (#683): the one wording of a test, on the model's
 * Tests tab, a run's page and a derived table's Tests. `TestSentence` (`ModelTests.tsx`) draws
 * the same words with the column names in the code face.
 */
export function testText(test: ModelTest): string {
  switch (test.type) {
    case "not_null":
      return `${test.column || "The column"} is never empty`;
    case "unique":
      return `Each ${test.columns.filter(Boolean).join(" + ") || "value"} appears once`;
    case "accepted_values":
      // A short list is said; a long one is counted, with the values in a tooltip.
      return test.values.length > VALUES_SAID
        ? `${test.column || "The column"} is one of ${test.values.length} values`
        : `${test.column || "The column"} is ${orList(test.values) || "one of a list"}`;
    case "references":
      return test.to && test.to !== "id"
        ? `${test.column || "The column"} is the ${test.to} of a row of ${test.table || "another table"}`
        : `${test.column || "The column"} is a row of ${test.table || "another table"}`;
    case "sql":
      // A test in SQL says what it means when it says so, else its name.
      return test.description || test.name || "A test in SQL";
  }
}
