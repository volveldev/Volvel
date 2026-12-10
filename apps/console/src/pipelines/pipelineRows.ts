/**
 * Build › Pipelines (#405): the workspace's models, one row per folder. A pipeline is the models
 * in one folder, and its optional `pipeline.yaml` (decision 0027). What the list shows is worked
 * out here from what the server answers, so the screen draws plain rows and the rules are tested
 * without one.
 *
 * - `GET …/models/graph` (#398): each model with its folder, write mode and inputs, and with
 *   `drafts` the graph as it will be once the drafts are deployed; and each pipeline with what
 *   its file says.
 * - `GET …/resources?kind=model`: each deployed model with where it is kept and its triggers.
 * - Runs (#401) are not recorded yet. Until they are, every model is Never built and no pipeline
 *   has a last cascade; `runs` is where they come in.
 */
import type { OwnedIn } from "../kit/ownership.ts";
import { ownedIn } from "../kit/ownership.ts";
import {
  type ModelFacts,
  type ModelStatus,
  modelStatusOf,
  pipelineStatusOf,
  type WriteMode,
} from "../kit/pipelines.tsx";

/** A model in `GET …/models/graph`. */
export interface GraphModel {
  path: string;
  folder: string;
  writeMode: WriteMode;
  inputs: { name: string; kind: "model" | "table" | "unknown" }[];
  draft: boolean;
}

/** A pipeline in `GET …/models/graph` (decision 0027): what its optional `pipeline.yaml` says. */
export interface GraphPipeline {
  path: string;
  description: string | null;
  file: boolean;
  keptIn: OwnedIn | null;
  draft: boolean;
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
    triggers?: { type: string; cron?: string; timezone?: string }[];
  };
}

/** One model of a pipeline, as the list and its inspector show it. */
export interface PipelineModel {
  path: string;
  /** The last part of its path: its name inside the folder. */
  name: string;
  description: string;
  writeMode: WriteMode | null;
  inputs: number;
  /** `new`: only a draft has it; `changed`: a draft changes it; `removed`: a draft removes it. */
  draft: "new" | "changed" | "removed" | null;
  place: OwnedIn;
  status: ModelStatus;
  /** Whether a run of it has ever kept its rows: its derived table is empty until one has. */
  built: boolean;
  triggers: { type: string; cron?: string; timezone?: string }[];
}

/** A pipeline: a folder of models, one row of the list. */
export interface PipelineRow {
  /** The folder's path. Empty for the models at the top of the workspace. */
  folder: string;
  /** What its `pipeline.yaml` says it is for. Empty when it has none, or it says nothing. */
  description: string;
  models: PipelineModel[];
  /** How many of its models a draft adds, changes or removes. */
  drafted: number;
  /** How many of its models are kept in the console, and how many in the repository. */
  places: Record<OwnedIn, number>;
  /** Its worst model status, and how many of its models have it. */
  health: { status: ModelStatus; count: number };
  /** When its last cascade started: null until one has run (#401). */
  lastCascade: string | null;
  /** What starts its models on their own: each kind once, a schedule with its cron line. */
  starts: { type: string; detail: string | null }[];
}

/** What the runs say of a model (#401), by its path. Empty until runs are recorded. */
export type ModelRuns = Record<
  string,
  ModelFacts & {
    /** Whether a run of it has ever kept its rows. */
    built?: boolean;
    /** When the cascade of its last run started. */
    cascadeAt?: string | null;
  }
>;

/** The folder a model is in: everything before the last `/`. */
export const folderOf = (path: string): string =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";

/** How a folder is named in the list: the models at the top of the workspace have none. */
export const folderName = (folder: string): string => folder || "Top level";

/**
 * The address of a pipeline's graph (#404): the workspace's graph, opened on the folder with the
 * other folders collapsed, and the model chosen when one is given. The models at the top of the
 * workspace are in no folder: their graph is the whole one, every folder open.
 */
export const pipelineHref = (link: string, folder: string, model?: string): string => {
  const query = new URLSearchParams();
  if (folder) query.set("folder", folder);
  if (model) query.set("model", model);
  const text = query.toString();
  return `${link}/pipelines/graph${text ? `?${text}` : ""}`;
};

/**
 * The model editor's new model (#403), in a folder when one is given: `~` for the top level, which
 * the editor reads as "None: at the top". One model opens with `objectHref(link, "model", path)`.
 */
export const newModelHref = (link: string, folder?: string): string =>
  `${link}/pipelines/new${folder === undefined ? "" : `?folder=${encodeURIComponent(folder || "~")}`}`;

/**
 * The list's rows: the workspace's models put in their folders, with what the drafts change,
 * where each is kept, and its status. Folders are in the order of their names, the top level
 * first; a folder's models in the order of their paths.
 */
export function pipelineRows(
  graph: { models: GraphModel[]; pipelines?: GraphPipeline[] },
  deployed: readonly ModelResource[],
  runs: ModelRuns = {},
): PipelineRow[] {
  const byPath = new Map(deployed.map((one) => [one.path, one]));
  const described = new Map((graph.pipelines ?? []).map((one) => [one.path, one.description]));
  const inGraph = new Set(graph.models.map((one) => one.path));
  const model = (
    path: string,
    writeMode: WriteMode | null,
    inputs: number,
    draft: PipelineModel["draft"],
  ): PipelineModel => {
    const resource = byPath.get(path);
    const facts = runs[path] ?? {};
    return {
      path,
      name: path.slice(path.lastIndexOf("/") + 1),
      description: resource?.body.description ?? "",
      writeMode,
      inputs,
      draft,
      // A model only a draft has was made in the console.
      place: resource ? ownedIn(resource.ownership, resource.keptIn) : "console",
      status: modelStatusOf(facts),
      built: facts.built === true,
      triggers: resource?.body.triggers ?? [],
    };
  };
  const models: (PipelineModel & { folder: string })[] = [
    ...graph.models.map((one) => ({
      ...model(
        one.path,
        one.writeMode,
        one.inputs.length,
        one.draft ? (byPath.has(one.path) ? "changed" : "new") : null,
      ),
      folder: one.folder,
    })),
    // A deployed model the graph with drafts has not: a draft removes it.
    ...deployed
      .filter((one) => !inGraph.has(one.path))
      .map((one) => ({ ...model(one.path, null, 0, "removed"), folder: folderOf(one.path) })),
  ];
  const folders = new Map<string, PipelineModel[]>();
  for (const { folder, ...one } of models) {
    folders.set(folder, [...(folders.get(folder) ?? []), one]);
  }
  return [...folders.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([folder, all]) => {
      const sorted = [...all].sort((a, b) => a.path.localeCompare(b.path));
      const live = sorted.filter((one) => one.draft !== "removed");
      const cascades = sorted
        .map((one) => runs[one.path]?.cascadeAt)
        .filter((at): at is string => typeof at === "string")
        .sort();
      return {
        folder,
        // The models at the top are in no pipeline, and nothing describes them.
        description: (folder && described.get(folder)) || "",
        models: sorted,
        drafted: sorted.filter((one) => one.draft !== null).length,
        places: {
          console: sorted.filter((one) => one.place === "console").length,
          repository: sorted.filter((one) => one.place === "repository").length,
        },
        health: pipelineStatusOf((live.length > 0 ? live : sorted).map((one) => one.status)) ?? {
          status: "never_built",
          count: 0,
        },
        lastCascade: cascades.at(-1) ?? null,
        starts: startsOf(live),
      };
    });
}

/** What starts a pipeline's models: each kind of start once, each schedule's cron line once. */
function startsOf(models: readonly PipelineModel[]): PipelineRow["starts"] {
  const seen = new Map<string, { type: string; detail: string | null }>();
  for (const one of models) {
    for (const trigger of one.triggers) {
      const detail = trigger.type === "schedule" ? (trigger.cron ?? null) : null;
      seen.set(`${trigger.type} ${detail}`, { type: trigger.type, detail });
    }
  }
  const order = ["schedule", "inputs", "manual"];
  return [...seen.values()].sort(
    (a, b) =>
      order.indexOf(a.type) - order.indexOf(b.type) ||
      (a.detail ?? "").localeCompare(b.detail ?? ""),
  );
}

/** The pipelines whose models need a person: a run failed, its tests failed, or it was blocked. */
export const isFailing = (row: PipelineRow): boolean =>
  row.models.some(
    (one) => one.status === "failed" || one.status === "tests_failing" || one.status === "blocked",
  );

/** A pipeline whose models are behind their inputs, or have never been built. */
export const isBehind = (row: PipelineRow): boolean =>
  row.models.some((one) => one.status === "stale" || one.status === "never_built");
