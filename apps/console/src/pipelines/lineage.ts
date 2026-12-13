import type { ModelTrigger } from "@volvel/manifest";
import * as fuzzy from "@volvel/markup/fuzzy";
import { listOf } from "../kit/format.ts";
import { type ModelStatus, pipelineStatusOf } from "../kit/pipelines.tsx";
import type { Pipeline, PipelineNode } from "./graph.ts";
import { type GraphPipeline, scheduleWords } from "./pipelineRows.ts";
import { isUnder, pipelineTrail, treeOrder } from "./subPipelines.ts";

/**
 * Workspace lineage (#677, decision 0028): every pipeline as a lane in a fixed place, with the
 * tables and data sources they read in a column beside them. Apart from React, so the screen and
 * its tests read the same lanes. Nothing here lays anything out: a lane's place is its place in
 * the list, by its name, and a table's is beside the first lane that reads it.
 */

/** One pipeline's lane. */
export interface Lane {
  /** The pipeline's path: its folder. Empty for the models in no pipeline. */
  path: string;
  /**
   * Its name: its title, after its parents' for a sub-pipeline ("Revenue › Forecast", #763), or
   * its path when no `folder.yaml` gives one.
   */
  name: string;
  /** What its `folder.yaml` says it is for, or empty. */
  description: string;
  /** Its models, in the order they run. */
  models: PipelineNode[];
  /** The worst of its models' statuses, and how many have it; undefined when none is known. */
  status: { status: ModelStatus; count: number } | undefined;
  /** Whether the pipeline is paused: its folder's pause, or a parent's (decision 0031 §7). */
  paused: boolean;
  /** Whether a draft adds, changes or removes one of its models, or its `folder.yaml`. */
  draft: boolean;
  /** The tables and data sources outside every pipeline that its models read, by id. */
  feeds: string[];
  /** The other pipelines whose models its models read, by path. */
  readsLanes: string[];
}

/** A table or a data source's table that a lane reads: a card in the left column. */
export interface Feed {
  id: string;
  kind: "table" | "source";
  /** The table's name; for a data source's table, its table in the source. */
  name: string;
  /** For a data source's table: the source's path. */
  source?: string;
  /** Whether the source is set up in this workspace (#574). */
  setUp?: boolean;
  rows: number | null;
  /** A table a model names that the workspace does not have. */
  missing: boolean;
  /** Only a draft makes it. */
  draft: boolean;
  /** The lanes that read it, in lane order. The first is the one it is drawn beside. */
  lanes: string[];
}

export interface Lineage {
  lanes: Lane[];
  feeds: Feed[];
  /** The feeds drawn beside each lane, by the lane's path. */
  feedsBeside: Map<string, Feed[]>;
  /** The models of every lane. */
  models: number;
}

/** The lane of a model: its folder. */
const laneOf = (node: PipelineNode) => node.folder;

/**
 * The lanes and the column of tables, from the graph (`buildPipeline`), what the pipelines'
 * files say, and the folders that are paused. A lane is a pipeline with models of its own. Lanes
 * are in the order of the tree, a sub-pipeline's under its parent's (#763), the models in no
 * pipeline last; a lane's models in the order they run.
 */
export function lineageOf(
  pipeline: Pipeline,
  {
    pipelines,
    paused = [],
    statusKnown = true,
  }: {
    pipelines?: readonly GraphPipeline[] | undefined;
    paused?: readonly string[];
    statusKnown?: boolean;
  } = {},
): Lineage {
  const described = new Map((pipelines ?? []).map((one) => [one.path, one]));
  const pausedSet = new Set(paused);
  const byLane = new Map<string, PipelineNode[]>();
  for (const path of pipeline.order) {
    const node = pipeline.nodes.get(path);
    if (node?.kind !== "model") continue;
    byLane.set(laneOf(node), [...(byLane.get(laneOf(node)) ?? []), node]);
  }
  const paths = [...byLane.keys()].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : treeOrder(a, b)));

  const lanes: Lane[] = paths.map((path) => {
    const models = byLane.get(path) ?? [];
    const feeds = new Set<string>();
    const readsLanes = new Set<string>();
    for (const model of models) {
      for (const read of model.reads) {
        const from = pipeline.nodes.get(read);
        if (!from) continue;
        if (from.kind === "input") feeds.add(read);
        else if (laneOf(from) !== path) readsLanes.add(laneOf(from));
      }
    }
    const live = models.filter((one) => one.draft !== "removed");
    const file = described.get(path);
    return {
      path,
      name: path ? pipelineTrail(path, pipelines ?? []) : "",
      description: (path && file?.description) || "",
      models,
      status: statusKnown
        ? pipelineStatusOf((live.length > 0 ? live : models).map((one) => one.status ?? "fresh"))
        : undefined,
      // A pause of a pipeline holds its sub-pipelines (decision 0031 §7).
      paused: path !== "" && [...pausedSet].some((one) => isUnder(path, one)),
      draft: models.some((one) => one.draft !== null) || Boolean(file?.draft),
      feeds: [...feeds].sort(),
      readsLanes: [...readsLanes].sort(),
    };
  });

  const feeds = new Map<string, Feed>();
  for (const lane of lanes) {
    for (const id of lane.feeds) {
      const node = pipeline.nodes.get(id) as PipelineNode;
      const was = feeds.get(id);
      if (was) {
        was.lanes.push(lane.path);
        continue;
      }
      feeds.set(id, {
        id,
        kind: node.dataSource ? "source" : "table",
        name: node.dataSource ? node.dataSource.table : id,
        ...(node.dataSource
          ? {
              source: node.dataSource.path,
              ...(node.dataSource.setUp === false ? { setUp: false } : {}),
            }
          : {}),
        rows: node.rows,
        missing: node.missing === true,
        draft: node.draft !== null,
        lanes: [lane.path],
      });
    }
  }
  const feedsBeside = new Map<string, Feed[]>();
  for (const feed of feeds.values()) {
    const first = feed.lanes[0] as string;
    feedsBeside.set(first, [...(feedsBeside.get(first) ?? []), feed]);
  }
  return {
    lanes,
    feeds: [...feeds.values()],
    feedsBeside,
    models: lanes.reduce((sum, lane) => sum + lane.models.length, 0),
  };
}

/** What a search marks: the lanes, models and tables whose names (or a lane's description) hold it. */
export function searchMarks(lineage: Lineage, search: string): Set<string> | undefined {
  const words = search.trim().toLowerCase();
  if (!words) return undefined;
  const has = (text: string) => fuzzy.matches(words, text);
  const marked = new Set<string>();
  for (const lane of lineage.lanes) {
    if (lane.path && (has(lane.path) || has(lane.name) || has(lane.description))) {
      marked.add(`lane:${lane.path}`);
    }
    for (const model of lane.models) if (has(model.id)) marked.add(model.id);
  }
  for (const feed of lineage.feeds) {
    if (has(feed.name) || has(feed.id)) marked.add(`feed:${feed.id}`);
  }
  return marked;
}

/** The statuses a closed lane's chip says in a word, beside its icon and colour (F14). */
export const SAID_ON_CHIP: readonly ModelStatus[] = [
  "failed",
  "tests_failing",
  "blocked",
  "stale",
  "running",
  "paused",
];

/**
 * What starts a model, as its card says it: "Every day at 02:00", "When invoices change",
 * "After revenue/invoice_days", "By hand". Each trigger once; a model that reads other models
 * and starts when its inputs change runs after them.
 */
export function startWords(
  triggers: readonly ModelTrigger[],
  reads: readonly { id: string; model: boolean }[],
): string {
  if (triggers.length === 0) return "By hand";
  const said = triggers.map((trigger) => {
    // In the words the list says it (#675): "Every day at 02:00, Pacific" (POLISH-002).
    if (trigger.type === "schedule") return scheduleWords(trigger);
    if (trigger.type === "inputs") {
      if (reads.length === 0) return "When its inputs change";
      const models = reads.filter((one) => one.model).map((one) => one.id);
      const tables = reads.filter((one) => !one.model).map((one) => one.id);
      if (tables.length === 0) return `After ${listOf(models)}`;
      return `When ${listOf([...tables, ...models])} change${reads.length === 1 ? "s" : ""}`;
    }
    return "By hand";
  });
  return [...new Set(said)].join(" · ");
}
