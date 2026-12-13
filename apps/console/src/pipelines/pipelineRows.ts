/**
 * Build › Pipelines (#405, #675): the workspace's pipelines, one row each, and each pipeline's
 * models in the order they run, shown under its row when it is opened. A pipeline is the models
 * in one folder, and its folder's optional `folder.yaml` (decisions 0027 and 0031). What the list shows is worked
 * out here from what the server answers, so the screen draws plain rows and the rules are tested
 * without one.
 *
 * - `GET …/models/graph` (#398): each model with its folder, write mode and inputs, the run
 *   order, and with `drafts` the graph as it will be once the drafts are deployed; and each
 *   pipeline with what its file says (#668).
 * - `GET …/resources?kind=model`: each deployed model with where it is kept, its triggers, its
 *   merge key and its tests.
 * - `GET …/models/status` (#401, #671): each model's runs, its next runs and what holds it.
 */

import type { ModelTest, ModelTrigger } from "@volvel/manifest";
import * as fuzzy from "@volvel/markup/fuzzy";
import { zoneWords } from "../kit/format.ts";
import type { OwnedIn } from "../kit/ownership.ts";
import { ownedIn } from "../kit/ownership.ts";
import {
  type IncrementalReads,
  type ModelFacts,
  type ModelStatus,
  modelStatusOf,
  pipelineStatusOf,
  type WriteMode,
} from "../kit/pipelines.tsx";
import { timeWords } from "../screens/scheduleWords.ts";
import { NEEDS_ATTENTION } from "./graph.ts";

/** A model in `GET …/models/graph`. */
export interface GraphModel {
  path: string;
  folder: string;
  writeMode: WriteMode;
  inputs: { name: string; kind: "model" | "table" | "unknown" }[];
  /** `typescript` for a code model (decision 0017). */
  language?: "typescript";
  /** For an extract (decision 0018): the data source's table it copies. */
  source?: { path: string; table: string; setUp?: boolean };
  draft: boolean;
}

/** A pipeline in `GET …/models/graph` (decision 0027): what its folder's optional `folder.yaml` says. */
export interface GraphPipeline {
  path: string;
  /** The title its `folder.yaml` gives it (decision 0031). Not sent by an instance before 0.13. */
  title?: string | null;
  description: string | null;
  file: boolean;
  keptIn: OwnedIn | null;
  draft: boolean;
  /** The pipeline it is a sub-pipeline of (decision 0031 §7). Not sent before 0.13. */
  parent?: string | null;
  /** Its sub-pipelines, by path. Not sent before 0.13. */
  children?: string[];
}

/** `GET …/models/graph`, as the list reads it. */
export interface ListGraph {
  models: GraphModel[];
  pipelines?: GraphPipeline[];
  /** The models in the order they run, each after what it reads. */
  order?: string[];
}

/** A deployed model in `GET …/resources?kind=model`. */
export interface ModelResource {
  path: string;
  ownership: string;
  /** Where it is kept: in the repository when it was last deployed from there (#485). */
  keptIn?: OwnedIn | undefined;
  version: number;
  body: {
    description?: string;
    mergeKey?: string[];
    incremental?: IncrementalReads;
    partition?: "day" | "week" | "month";
    triggers?: ModelTrigger[];
    tests?: ModelTest[];
  };
}

/** One model of a pipeline, as its opened row shows it. */
export interface PipelineModel {
  path: string;
  /** The last part of its path: its name inside the pipeline. */
  name: string;
  description: string;
  writeMode: WriteMode | null;
  mergeKey: string[];
  incremental: IncrementalReads | null;
  /** The grain its table is stored by, when it is partitioned (decision 0021). */
  stored?: "day" | "week" | "month" | undefined;
  /** An extract: the data source and table it copies (decision 0018). */
  copies: { path: string; table: string } | null;
  /** The models it reads, by path. */
  after: string[];
  /** The tables it reads that no model builds, by name. */
  reads: string[];
  /** `new`: only a draft has it; `changed`: a draft changes it; `removed`: a draft removes it. */
  draft: "new" | "changed" | "removed" | null;
  place: OwnedIn;
  status: ModelStatus;
  /** Whether a run of it has ever kept its rows: its derived table is empty until one has. */
  built: boolean;
  triggers: ModelTrigger[];
  /** How many tests its rows are held to before they are kept. */
  tests: number;
  /** When its last run ended, or the run going now started. */
  lastAt: string | null;
  /** Its next runs from its schedules, in UTC, soonest first (#671). */
  nextRuns: string[];
  /** An `inputs` trigger is set: it also runs on the next change to what it reads. */
  waitsForInputs: boolean;
  /** What holds its schedule and inputs-changed starts, widest first. */
  pausedBy: string | null;
}

/** Where a pipeline lives: its file's place and its models', or both when they differ. */
export type LivesIn = OwnedIn | "both";

/** A pipeline, one row of the list. */
export interface PipelineRow {
  /** The pipeline's path, its folder's. Empty for the models in no pipeline. */
  folder: string;
  /** What its `folder.yaml` says it is for. Empty when it has none, or it says nothing. */
  description: string;
  /** Its models in the order they run, each after what it reads. */
  models: PipelineModel[];
  /** Whether it has a `folder.yaml`. */
  file: boolean;
  /** `new`: only a draft has its file; `changed`: a draft changes it. */
  fileDraft: "new" | "changed" | null;
  /** How many of its models a draft adds, changes or removes, and its file. */
  drafted: number;
  /** How many of its models, and its file, are kept in the console, and how many in the repository. */
  places: Record<OwnedIn, number>;
  livesIn: LivesIn;
  /** Its worst model status, and how many of its models have it. */
  health: { status: ModelStatus; count: number } | null;
  /** When its last model run ended. */
  lastAt: string | null;
  /** Paused as a whole: its schedules and inputs-changed starts wait. */
  paused: boolean;
  /** The soonest of its models' next runs, or that it runs on the next change to what it reads. */
  next: { at: string } | { onChange: true } | null;
  /** What starts its first model on its own, in words. */
  starts: string[];
}

/** What the runs say of a model (#401), by its path. Empty until runs are recorded. */
export type ModelRuns = Record<
  string,
  ModelFacts & {
    /** Whether a run of it has ever kept its rows. */
    built?: boolean | undefined;
    /** When its last run ended. */
    lastFinishedAt?: string | null | undefined;
    /** When the run going now started. */
    currentAt?: string | null | undefined;
    nextRuns?: string[] | undefined;
    waitsForInputs?: boolean | undefined;
    pausedBy?: string | null | undefined;
  }
>;

/** The folder a model is in: everything before the last `/`. */
export const folderOf = (path: string): string =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";

/** How a pipeline is named in the list: the models at the top of the workspace are in none. */
export const folderName = (folder: string): string => folder || "Not in a pipeline";

/**
 * The address of a pipeline's page (#676, decision 0028): `pipelines/p/<pipeline>`, with the
 * model chosen as `?model=`. The `p/` cannot clash with the words after `pipelines/` that name
 * other screens (`new`, `edit/…`, `graph`), whatever a pipeline is called. The models in no
 * pipeline have no page (#687, settled default 9): one opens in its editor, and none opens
 * lineage.
 */
export const pipelineHref = (link: string, folder: string, model?: string): string => {
  if (!folder) return model ? `${link}/pipelines/edit/${encodeURI(model)}` : lineageHref(link);
  return `${link}/pipelines/p/${encodeURI(folder)}${model ? `?model=${encodeURIComponent(model)}` : ""}`;
};

/** Build › Pipelines in its list view, or in lineage (#677). */
export const pipelinesHref = (link: string, view: "list" | "lineage"): string =>
  `${link}/pipelines?view=${view}`;

/**
 * Where New pipeline goes from lineage: the list, which asks for the new pipeline's name and
 * description (#675).
 */
export const newPipelineHref = (link: string): string =>
  `${pipelinesHref(link, "list")}&new=pipeline`;

/** Workspace lineage (#677): every pipeline as a lane. */
export const lineageHref = (link: string): string => pipelinesHref(link, "lineage");

/**
 * Where an old address of the pipeline graph (`pipelines/graph?…`, before 0.12.2) goes now: a
 * model (`model=`, or `focus=`) to its pipeline's page with it chosen; a folder (`folder=`) to
 * its pipeline's page; `view=list` to the list; anything else to lineage (#677).
 */
export function graphAddressNow(link: string, search: string): string {
  const query = new URLSearchParams(search);
  const model = query.get("model") || query.get("focus");
  if (model) return pipelineHref(link, folderOf(model), model);
  const folder = query.get("folder");
  if (folder) return pipelineHref(link, folder);
  if (query.get("view") === "list") return pipelinesHref(link, "list");
  return lineageHref(link);
}

/** "every day at 02:00" as the start of a line: "Every day at 02:00". */
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A schedule in words, with its zone when it is not UTC: "Every day at 02:00, Pacific". */
export function scheduleWords(trigger: { cron: string; timezone?: string | undefined }): string {
  const words = timeWords(trigger.cron);
  const zone =
    trigger.timezone && trigger.timezone !== "UTC" ? `, ${zoneWords(trigger.timezone)}` : "";
  return `${words ? capital(words) : trigger.cron}${zone}`;
}

/**
 * What starts a model on its own, one line per trigger: "Every day at 02:00", "After
 * vetbase/visits" when what it reads is another model's table, "When invoices change" when it is
 * a table no model builds, and "By hand" when nothing does.
 */
export function modelStartWords(
  model: Pick<PipelineModel, "triggers" | "after" | "reads" | "copies">,
): string[] {
  const own = model.triggers.filter((one) => one.type !== "manual");
  if (own.length === 0) return ["By hand"];
  return own.map((trigger) => {
    if (trigger.type === "schedule") return scheduleWords(trigger);
    if (model.after.length > 0) return `After ${model.after.join(", ")}`;
    const tables = model.copies ? [model.copies.table] : model.reads;
    if (tables.length === 0) return "When what it reads changes";
    return `When ${tables.join(", ")} change`;
  });
}

/**
 * The list's rows: the workspace's models put in their pipelines, in the order they run, with
 * what the drafts change, where each is kept, and its status. Pipelines are in the order of their
 * names, the models in no pipeline first. A `folder.yaml` with no models yet is a pipeline too.
 */
export function pipelineRows(
  graph: ListGraph,
  deployed: readonly ModelResource[],
  runs: ModelRuns = {},
  options: {
    pausedFolders?: readonly string[];
    /** The pipelines whose file is deployed (`GET …/models/status`'s): a draft of another makes it. */
    deployedFiles?: readonly string[];
  } = {},
): PipelineRow[] {
  const byPath = new Map(deployed.map((one) => [one.path, one]));
  const files = new Map((graph.pipelines ?? []).map((one) => [one.path, one]));
  const inGraph = new Set(graph.models.map((one) => one.path));
  const models = new Set([...inGraph, ...deployed.map((one) => one.path)]);
  const rank = new Map((graph.order ?? []).map((path, index) => [path, index]));
  const paused = new Set(options.pausedFolders ?? []);
  const model = (
    path: string,
    found: GraphModel | undefined,
    draft: PipelineModel["draft"],
  ): PipelineModel => {
    const resource = byPath.get(path);
    const facts = runs[path] ?? {};
    const inputs = found?.inputs ?? [];
    return {
      path,
      name: path.slice(path.lastIndexOf("/") + 1),
      description: resource?.body.description ?? "",
      writeMode: found?.writeMode ?? null,
      mergeKey: resource?.body.mergeKey ?? [],
      incremental: resource?.body.incremental?.by ? resource.body.incremental : null,
      stored: resource?.body.incremental?.by ? resource.body.partition : undefined,
      copies: found?.source ? { path: found.source.path, table: found.source.table } : null,
      after: inputs
        .filter((one) => one.kind === "model" && models.has(one.name))
        .map((one) => one.name),
      reads: inputs.filter((one) => one.kind !== "model").map((one) => one.name),
      draft,
      // A model only a draft has was made in the console.
      place: resource ? ownedIn(resource.ownership, resource.keptIn) : "console",
      status: modelStatusOf(facts),
      built: facts.built === true,
      triggers: resource?.body.triggers ?? [],
      tests: resource?.body.tests?.length ?? 0,
      lastAt: facts.current ? (facts.currentAt ?? null) : (facts.lastFinishedAt ?? null),
      nextRuns: facts.nextRuns ?? [],
      waitsForInputs:
        facts.waitsForInputs ??
        (resource?.body.triggers ?? []).some((one) => one.type === "inputs"),
      pausedBy: facts.pausedBy ?? null,
    };
  };
  const all: (PipelineModel & { folder: string })[] = [
    ...graph.models.map((one) => ({
      ...model(one.path, one, one.draft ? (byPath.has(one.path) ? "changed" : "new") : null),
      folder: one.folder,
    })),
    // A deployed model the graph with drafts has not: a draft removes it.
    ...deployed
      .filter((one) => !inGraph.has(one.path))
      .map((one) => ({ ...model(one.path, undefined, "removed"), folder: folderOf(one.path) })),
  ];
  const folders = new Map<string, PipelineModel[]>();
  // A pipeline with a file and no models yet is listed, empty, as its draft makes it. One whose
  // models are all in its sub-pipelines is not: each of them is listed (the tree is #764's).
  for (const file of files.values()) {
    if ((file.children ?? []).length === 0) folders.set(file.path, []);
  }
  for (const { folder, ...one } of all) {
    folders.set(folder, [...(folders.get(folder) ?? []), one]);
  }
  const order = (one: PipelineModel) =>
    one.draft === "removed" ? Number.MAX_SAFE_INTEGER : (rank.get(one.path) ?? rank.size);
  return [...folders.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([folder, found]) => {
      const sorted = [...found].sort((a, b) => order(a) - order(b) || a.path.localeCompare(b.path));
      const live = sorted.filter((one) => one.draft !== "removed");
      const file = folder ? files.get(folder) : undefined;
      const fileDraft =
        file?.draft && options.deployedFiles && !options.deployedFiles.includes(folder)
          ? ("new" as const)
          : ("changed" as const);
      const places: Record<OwnedIn, number> = {
        console: sorted.filter((one) => one.place === "console").length,
        repository: sorted.filter((one) => one.place === "repository").length,
      };
      // The file is the pipeline's own: it counts where it is kept, as each model does (#668).
      if (file?.file && file.keptIn) places[file.keptIn] += 1;
      const ended = sorted
        .map((one) => one.lastAt)
        .filter((at): at is string => typeof at === "string")
        .sort();
      // Paused as a whole, or every model that starts on its own is held: by the workspace's pause,
      // the instance's, or each its own.
      const starting = live.filter((one) => one.triggers.some((t) => t.type !== "manual"));
      const isPaused =
        (folder !== "" && paused.has(folder)) ||
        (starting.length > 0 && starting.every((one) => one.pausedBy !== null));
      const soonest = live
        .flatMap((one) => one.nextRuns)
        .sort()
        .at(0);
      const first = live[0];
      return {
        folder,
        // The models at the top are in no pipeline, and nothing describes them.
        description: file?.description ?? "",
        models: sorted,
        file: file?.file === true,
        fileDraft: file?.draft ? fileDraft : null,
        drafted: sorted.filter((one) => one.draft !== null).length + (file?.draft ? 1 : 0),
        places,
        livesIn: places.repository === 0 ? "console" : places.console === 0 ? "repository" : "both",
        health:
          pipelineStatusOf((live.length > 0 ? live : sorted).map((one) => one.status)) ?? null,
        lastAt: ended.at(-1) ?? null,
        paused: isPaused,
        next: isPaused
          ? null
          : soonest
            ? { at: soonest }
            : first?.waitsForInputs
              ? { onChange: true as const }
              : null,
        starts: first ? modelStartWords(first) : [],
      };
    });
}

/** Whether a model needs a person: a run or its tests failed, it was blocked, or it is behind. */
export const needsAttention = (model: PipelineModel): boolean =>
  NEEDS_ATTENTION.includes(model.status);

/** The pipelines with a model that needs a person. */
export const pipelineNeedsAttention = (row: PipelineRow): boolean =>
  row.models.some(needsAttention);

/** A model a search finds: by its path, or a table it reads. */
export function modelMatches(model: PipelineModel, words: string): boolean {
  if (!words) return false;
  return [
    model.path,
    ...model.after,
    ...model.reads,
    ...(model.copies ? [model.copies.table, model.copies.path] : []),
  ].some((one) => fuzzy.matches(words, one));
}

/** A pipeline a search finds by its own name or description. */
export const pipelineMatches = (row: PipelineRow, words: string): boolean =>
  Boolean(words) && fuzzy.matches(words, row.folder, row.description);
