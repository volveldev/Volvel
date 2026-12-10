/**
 * A new model (#678, board 04): what it is made from (SQL, Code or Copy a table), and its name in
 * a pipeline. What the dialogs work out is here, so they draw plain choices and the rules are
 * tested without them: the pipelines to choose from, whether a name is taken and what to try
 * instead, the source to copy from, the table list's order, the copy mode with its keys, the
 * pipeline a query's SQL belongs in, and the first body of each kind.
 *
 * The dialog is opened in place from anywhere in a workspace with `openNewModel`, and is not kept
 * in the address: a reload closes it, and nothing is made until Create draft and open.
 */
import type { CopySuggestion } from "@volvel/manifest";
import { useEffect, useSyncExternalStore } from "react";
import { navigate } from "../router.tsx";
import {
  MODEL_PATH,
  type ModelBody,
  PLATFORM_COLUMNS,
  platformRename,
  type StarterTable,
  starterCodeModel,
  starterModel,
  tidyModel,
} from "./model.ts";
import { pipelineHref, pipelinesHref } from "./pipelineRows.ts";

/** What a new model is made from: the three cards. */
export type NewModelKind = "sql" | "code" | "copy";

/** Where a new model is in: a pipeline's path, `""` for none, or a pipeline it makes. */
export type PipelineChoice =
  | { pipeline: string }
  | {
      /** A new pipeline's name, typed in the dialog (#668: a name only). */
      newPipeline: string;
    };

/** How the dialog was opened: what it starts on. */
export interface NewModelStart {
  /** The pipeline it was opened in. Left out (the top-level `+ Model`), it must be picked. */
  pipeline?: string | undefined;
  kind?: NewModelKind | undefined;
  /** A table its SQL starts from (Data's "New model reading this"). */
  reads?: string | undefined;
  /** For Copy a table: the data source to start on. */
  source?: string | undefined;
}

// ----- The dialog's store: one request at a time, opened from anywhere in the workspace. -----

let request: (NewModelStart & { at: number }) | undefined;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

/** Opens New model over the page, starting as asked. */
export function openNewModel(start: NewModelStart = {}): void {
  request = { ...start, at: Date.now() };
  changed();
}

/** Closes it. */
export function closeNewModel(): void {
  request = undefined;
  changed();
}

/** The open request, or nothing. */
export function useNewModelRequest() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => request,
    () => undefined,
  );
}

/**
 * What an old address of New model (`pipelines/new?folder=…&language=…&source=…&reads=…`) asks
 * for: the dialog, starting there. `~` was the top level.
 */
export function startFromAddress(search: string): NewModelStart {
  const query = new URLSearchParams(search);
  const folder = query.get("folder");
  const language = query.get("language");
  return {
    ...(folder === null ? {} : { pipeline: folder === "~" ? "" : folder }),
    ...(language === "typescript"
      ? { kind: "code" as const }
      : language === "extract"
        ? { kind: "copy" as const }
        : {}),
    ...(query.get("reads") ? { reads: query.get("reads") as string } : {}),
    ...(query.get("source") ? { source: query.get("source") as string } : {}),
  };
}

/**
 * The old address of New model, `pipelines/new?folder=…&language=…&source=…&reads=…`: it opens
 * the dialog, starting as the address asks, over the page it came from, else over the pipeline it
 * names, else over the list. The address is not kept, so a reload does not open it again.
 */
export function NewModelRoute({ link }: { link: string }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the address is arrived at
  useEffect(() => {
    const start = startFromAddress(location.search);
    // The dialog is drawn by the workspace's screens, which stay as the page behind it changes.
    openNewModel(start);
    const entry = (history.state as { entry?: number } | null)?.entry ?? 0;
    if (entry > 0) history.back();
    else
      navigate(start.pipeline ? pipelineHref(link, start.pipeline) : pipelinesHref(link, "list"), {
        replace: true,
      });
  }, []);
  return null;
}

// ----- Pipelines and names. -----

/** What `GET …/models/graph?drafts=true` gives that the dialogs read. */
export interface NewModelGraph {
  models: {
    path: string;
    folder: string;
    inputs?: { name: string; kind: "model" | "table" | "unknown" }[];
    /** For an extract: the source and table it copies. */
    source?: { path: string; table: string };
  }[];
  pipelines?: { path: string }[];
}

/** The workspace's pipelines, by path, sorted: those with models and those with only a file. */
export function pipelinesOf(graph: NewModelGraph | undefined): string[] {
  const all = new Set<string>();
  for (const one of graph?.models ?? []) if (one.folder) all.add(one.folder);
  for (const one of graph?.pipelines ?? []) if (one.path) all.add(one.path);
  return [...all].sort();
}

/** The pipeline a choice puts the model in: its path, `""` at the top. */
export const pipelineOfChoice = (choice: PipelineChoice | undefined): string | undefined =>
  choice === undefined
    ? undefined
    : "pipeline" in choice
      ? choice.pipeline
      : choice.newPipeline.trim();

/** A model's path from its pipeline and its name. */
export const modelPath = (pipeline: string, name: string): string =>
  pipeline ? `${pipeline}/${name.trim()}` : name.trim();

/** A table's name as a model's name: lowercase, with `_` for anything a path cannot hold. */
export const nameFromTable = (table: string): string =>
  table
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/_+$/, "");

/** The first of `name_2`, `name_3`… not taken in the pipeline. */
export function freeName(pipeline: string, name: string, taken: ReadonlySet<string>): string {
  const stem = name.replace(/_\d+$/, "");
  for (let n = 2; n < 1000; n += 1) {
    const next = `${stem}_${n}`;
    if (!taken.has(modelPath(pipeline, next))) return next;
  }
  return `${stem}_new`;
}

/**
 * What is wrong with a name in its pipeline, said on the field with the fix (F6): nothing typed is
 * not a problem until Create is pressed.
 */
export function nameProblem(
  pipeline: string,
  name: string,
  taken: ReadonlySet<string>,
  tried: boolean,
): string | undefined {
  const typed = name.trim();
  if (typed === "") return tried ? "Give it a name." : undefined;
  if (typed.includes("/")) return "A name has no /: the pipeline is chosen below.";
  const path = modelPath(pipeline, typed);
  if (!MODEL_PATH.test(path)) return "Lowercase letters, digits, - and _.";
  if (taken.has(path)) return `${path} is taken. Try ${freeName(pipeline, typed, taken)}.`;
  return undefined;
}

/** What is wrong with a new pipeline's name, said on its field. */
export function pipelineProblem(
  name: string,
  pipelines: readonly string[],
  tried: boolean,
): string | undefined {
  const typed = name.trim();
  if (typed === "") return tried ? "Give the pipeline a name." : undefined;
  if (!MODEL_PATH.test(typed)) return "Lowercase letters, digits, - and _, with / between parts.";
  if (pipelines.includes(typed)) return `There is a pipeline ${typed} already. Choose it instead.`;
  return undefined;
}

// ----- Copy a table. -----

/** A data source as the dialog offers it. */
export interface SourceOffer {
  path: string;
  bound: boolean;
  defined: boolean;
}

/**
 * The source Copy a table starts on (#678): the one asked for, else the one this pipeline's
 * extracts copy from last (the last in the pipeline's list), else the first set up here.
 */
export function startingSource(
  sources: readonly SourceOffer[],
  graph: NewModelGraph | undefined,
  pipeline: string | undefined,
  asked?: string,
): string | undefined {
  const offered = sources.filter((one) => one.bound || one.defined);
  if (asked && offered.some((one) => one.path === asked)) return asked;
  const bound = new Set(offered.filter((one) => one.bound).map((one) => one.path));
  if (pipeline) {
    const used = (graph?.models ?? [])
      .filter((one) => one.folder === pipeline && one.source && bound.has(one.source.path))
      .map((one) => one.source?.path as string);
    const last = used[used.length - 1];
    if (last) return last;
  }
  return offered.find((one) => one.bound)?.path;
}

/** A source's tables by name, as the list shows them. */
export const byName = <T extends { name: string }>(tables: readonly T[]): T[] =>
  [...tables].sort((a, b) => a.name.localeCompare(b.name));

/** How each run copies the table: the two choices of "Each run copies". */
export type CopyMode = "changed" | "whole";

/** What the dialog knows of the chosen table. */
export interface CopyTable {
  name: string;
  key: string | null;
  columns: { name: string }[];
  suggestion?: CopySuggestion | undefined;
}

/**
 * Whether "Only changed rows" can be chosen for a table, and why not (F12): it needs a key to
 * match rows on and a column that says when a row changed, which the suggestion names.
 */
export function changedRowsOffer(table: CopyTable | undefined): {
  ok: boolean;
  reason?: string;
} {
  if (!table) return { ok: false };
  if (table.suggestion?.copy === "changed") return { ok: true };
  return {
    ok: false,
    reason:
      table.suggestion?.reason ??
      "No column says when a row changed, and no key matches rows, so each run copies the whole table.",
  };
}

/**
 * The extract's body for a table and a copy mode (decision 0018): the whole table is a `replace`;
 * only changed rows is a merge on the key, reading past the change column (`incremental.by`). The
 * suggestion names the source's columns, and the extract names them as its derived table does:
 * a source's `updated_at` is `changed_at` there (`platformRename`, #672).
 */
export function copyBody(options: { source: string; table: CopyTable; copy: CopyMode }): ModelBody {
  const { source, table, copy } = options;
  const rename = Object.fromEntries(
    table.columns
      .map((one) => one.name)
      .filter((name) => (PLATFORM_COLUMNS as readonly string[]).includes(name))
      .map((name) => [name, platformRename(name, table.name)]),
  );
  const named = (column: string) => rename[column] ?? column;
  const suggestion = table.suggestion;
  const changed = copy === "changed" && suggestion?.copy === "changed" ? suggestion : undefined;
  return tidyModel({
    sql: "",
    extract: {
      source,
      table: table.name,
      ...(Object.keys(rename).length > 0 ? { rename } : {}),
    },
    writeMode: changed ? "merge" : "replace",
    ...(changed
      ? { mergeKey: changed.key.map(named), incremental: { by: named(changed.by) } }
      : {}),
  });
}

/** The keys of the file a copy mode writes, named in the dialog's foot (decision 5). */
export const copyKeys = (copy: CopyMode): string =>
  copy === "changed" ? "extract · writeMode · mergeKey · incremental" : "extract · writeMode";

// ----- SQL and Code. -----

/** The SQL a new SQL model starts on: `select * from `, with the tables beside it. */
export const STARTING_SQL = "select * from ";

/**
 * The first body of a SQL or code model (#678): written as `replace`, with no `reads` (they come
 * from the SQL). A SQL model opened from a table selects that table's own columns.
 */
export function startingBody(kind: "sql" | "code", reads?: StarterTable): ModelBody {
  if (kind === "code") return starterCodeModel({ writeMode: "replace" });
  if (reads) return starterModel({ writeMode: "replace", reads });
  return tidyModel({ sql: STARTING_SQL });
}

// ----- Save as a model, from Queries. -----

/**
 * The pipeline a query's SQL belongs in (#678): the one that builds the first derived table it
 * reads, in the order the SQL names them. None when it reads no model's table.
 */
export function guessPipeline(
  inputs: readonly { name: string; kind: string }[],
  graph: NewModelGraph | undefined,
): string | undefined {
  const models = new Map((graph?.models ?? []).map((one) => [one.path, one.folder]));
  for (const input of inputs) {
    if (input.kind !== "model") continue;
    const folder = models.get(input.name);
    if (folder !== undefined) return folder;
  }
  return undefined;
}

/** The models a query's SQL reads, by path, each once: what the model will run after. */
export const modelsRead = (inputs: readonly { name: string; kind: string }[]): string[] => [
  ...new Set(inputs.filter((one) => one.kind === "model").map((one) => one.name)),
];

/** A query's name as a model's: its path's last part, made a model's name. */
export const nameFromQuery = (path: string | undefined): string =>
  path ? nameFromTable(path.slice(path.lastIndexOf("/") + 1)) : "";
