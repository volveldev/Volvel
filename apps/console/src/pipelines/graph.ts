import type { ModelTest, ModelTrigger } from "@volvel/manifest";
import { cardSize, layOutOnce, type Positions } from "../flowCanvas.ts";
import { type OwnedIn, ownedIn } from "../kit/ownership.ts";
import {
  type IncrementalReads,
  type ModelFacts,
  type ModelRunWindow,
  type ModelStatus,
  modelStatusOf,
  pipelineStatusOf,
  type WriteCounts,
  type WriteMode,
} from "../kit/pipelines.tsx";
import type { DraftChange } from "../kit/status.tsx";
import { timeWords } from "../screens/scheduleWords.ts";
import type { SourceFindingMark } from "./model.ts";

/**
 * The pipeline graph's data, apart from React (#404, decision 0015): the workspace's models and
 * the tables they read as one graph, what a model reaches, a model's neighbourhood, folders
 * collapsed into one node, the filters, and the layout. The graph and its list view both draw
 * what this gives, so the two always agree.
 */

/** `GET …/models/graph` (#398): each model, what it reads, the edges between models, the run order. */
export interface ModelGraphAnswer {
  models: {
    path: string;
    folder: string;
    writeMode: WriteMode;
    inputs: { name: string; line: number; column: number; kind: "model" | "table" | "unknown" }[];
    /** `typescript` for a code model, whose inputs are its declared `reads` (decision 0017). */
    language?: "typescript";
    /**
     * For an extract (decision 0018): the data source's table it copies, its one input, and
     * whether the source is set up in this workspace (#574).
     */
    source?: { path: string; table: string; setUp?: boolean };
    /** A change found in a data source that breaks it, or the extract it reads (#597). */
    finding?: SourceFindingMark;
    draft?: boolean;
  }[];
  edges: { from: string; to: string; draft?: boolean }[];
  order: string[];
}

/** A model as `GET …/resources?kind=model` gives it: what the graph does not say. */
export interface ModelResource {
  path: string;
  ownership: string;
  /** Where it is kept: in the repository when it was last deployed from there (#485). */
  keptIn?: OwnedIn | undefined;
  body: {
    description?: string;
    mergeKey?: string[];
    /** How it reads only new rows (decision 0019). */
    incremental?: IncrementalReads;
    /** Its table's partitions on `incremental.by` (decision 0021): a backfill's slice is its grain. */
    partition?: "day" | "week" | "month";
    triggers?: ModelTrigger[];
    tests?: ModelTest[];
  };
}

/** A table as `GET …/tables` gives it. */
export interface TableAnswer {
  name: string;
  managedIn: string;
  rowCount: number;
  status: string;
  builtBy?: string | null;
}

/** One node: a model and its derived table, or a table a model reads. */
/** One model's entry in `GET /models/status` (#401). */
export interface ModelStatusAnswer {
  path: string;
  folder: string;
  current: {
    id: string;
    pipelineRunId: string | null;
    status: string;
    startedAt?: string | null;
  } | null;
  last: {
    id: string;
    pipelineRunId: string | null;
    status: string;
    startedAt?: string | null;
    finishedAt: string | null;
    error: { code: string; message: string } | null;
    rows?: {
      inserted: number;
      updated: number;
      deleted: number;
      /** A history's versions closed for a change, and for a key no longer given. */
      closed?: number;
      gone?: number;
    } | null;
    /** For a run that read by a column: the window it read (decision 0019). */
    window?: ModelRunWindow | null;
    /** For an extract: the source table its worker read, the rows it gave, and how (#599). */
    snapshot?: {
      source: string;
      table: string;
      at: string | null;
      rows: number | null;
      isolation?: string;
      note?: string;
    } | null;
  } | null;
  /** The highest `by` its table held after its last good run that read by a column (decision 0019). */
  kept?: { by: string; watermark: string | null; at: string } | null;
  lastSucceededAt: string | null;
  inputsChanged: boolean;
  stale: boolean;
  paused: boolean;
  pausedBy: "model" | "folder" | "workspace" | "instance" | null;
  nextRunAt: string | null;
  /** Its next runs, in UTC, merged across its schedules (#671). */
  nextRuns?: string[];
  /** An `inputs` trigger is set: it also runs on the next change to what it reads. */
  waitsForInputs?: boolean;
}

/** `GET /models/status`. */
export interface ModelStatusList {
  runsAtOnce: number;
  pausedFolders: string[];
  models: ModelStatusAnswer[];
  /** Each pipeline whose `pipeline.yaml` is deployed, and every folder with models (#668). */
  pipelines?: { path: string; file: boolean }[];
}

/** What the runner says of a model: the facts its status is worked out from, and what the drawer adds. */
export interface RunFacts extends ModelFacts {
  pausedBy?: ModelStatusAnswer["pausedBy"] | undefined;
  pipelineRunId?: string | null | undefined;
  lastRunId?: string | null | undefined;
  lastError?: string | null | undefined;
  lastFinishedAt?: string | null | undefined;
  lastRows?: WriteCounts | null | undefined;
  kept?: ModelStatusAnswer["kept"] | undefined;
  lastSucceededAt?: string | null | undefined;
  nextRunAt?: string | null | undefined;
  stale?: boolean | undefined;
}

/** The facts of each model, by path, from the runner's answer. */
export function factsOf(answer: ModelStatusList | undefined): Map<string, RunFacts> {
  const out = new Map<string, RunFacts>();
  for (const one of answer?.models ?? []) {
    out.set(one.path, {
      current: one.current,
      last: one.last,
      // A model past its freshness target is as out of date as one whose input moved on.
      inputsChanged: one.inputsChanged || one.stale,
      paused: one.paused,
      pausedBy: one.pausedBy,
      pipelineRunId: one.current?.pipelineRunId ?? one.last?.pipelineRunId ?? null,
      lastRunId: one.last?.id ?? null,
      lastError: one.last?.error?.message ?? null,
      lastFinishedAt: one.last?.finishedAt ?? null,
      lastRows: one.last?.rows ?? null,
      lastSucceededAt: one.lastSucceededAt,
      nextRunAt: one.nextRunAt,
      stale: one.stale,
      kept: one.kept ?? null,
    });
  }
  return out;
}

/**
 * The runner's answer as Build › Pipelines reads it (#405's `pipelineRows`): the same facts as
 * the graph's, whether a run ever kept a model's rows, and when its last cascade started.
 */
export function listFactsOf(answer: ModelStatusList | undefined): Record<
  string,
  RunFacts & {
    built: boolean;
    cascadeAt: string | null;
    currentAt: string | null;
    nextRuns: string[];
    waitsForInputs: boolean;
  }
> {
  const facts = factsOf(answer);
  return Object.fromEntries(
    (answer?.models ?? []).map((one) => [
      one.path,
      {
        ...(facts.get(one.path) as RunFacts),
        built: one.lastSucceededAt !== null,
        cascadeAt: one.current?.startedAt ?? one.last?.startedAt ?? null,
        currentAt: one.current?.startedAt ?? null,
        nextRuns: one.nextRuns ?? (one.nextRunAt ? [one.nextRunAt] : []),
        waitsForInputs: one.waitsForInputs ?? false,
      },
    ]),
  );
}

export interface PipelineNode {
  id: string;
  kind: "model" | "input";
  /** The model's folder, its pipeline. A table it reads is in none. */
  folder: string;
  /** The rows its table holds now, when it exists. */
  rows: number | null;
  /** Where it is kept, when known. */
  place: OwnedIn | null;
  /** What a draft does to it. Only when drafts are shown. */
  draft: DraftChange | null;
  /** The models it reads, and the tables. */
  reads: string[];
  /** The models that read it. */
  readBy: string[];
  // A model's.
  /** A code model (decision 0017): its rows come from code run on a worker. */
  code?: boolean;
  /**
   * A data source's table (decision 0018; #527): on an extract, the table it copies; on an input,
   * the table it is, which a worker reads, not one of the workspace's.
   */
  dataSource?: { path: string; table: string; setUp?: boolean };
  /** A change found in a data source that breaks it, or the extract it reads (#597). */
  finding?: SourceFindingMark;
  writeMode?: WriteMode;
  mergeKey?: string[];
  /** How it reads only new rows, when it does (decision 0019). */
  incremental?: IncrementalReads;
  /** Its table's partitions, when it has them (decision 0021). */
  partition?: "day" | "week" | "month";
  triggers?: ModelTrigger[];
  tests?: number;
  description?: string;
  status?: ModelStatus;
  /**
   * Whether `status` is known: false when the runner's answer is missing (no `model_run:read`, or
   * the request failed), where a status worked out from no runs would say Never built (#494).
   */
  statusKnown?: boolean;
  /** What the runner says of it (#401), once it has said. */
  facts?: RunFacts;
  /** Whether a run of it has ever kept its rows. */
  built?: boolean;
  /** A table a model names that the workspace does not have. */
  missing?: boolean;
}

export interface PipelineEdge {
  from: string;
  to: string;
  /** Only in a draft: drawn dashed (decision 0015, section 4). */
  draft: boolean;
}

export interface Pipeline {
  nodes: Map<string, PipelineNode>;
  edges: PipelineEdge[];
  /** The models in the order they run, each after what it reads. */
  order: string[];
}

const edgeKey = (edge: { from: string; to: string }) => `${edge.from}\u0000${edge.to}`;

/**
 * A data source's table as a node of the graph: `old-records.visit`. A workspace's table or
 * model path never has a `.`, so it is never taken for one.
 */
export const sourceNodeId = (source: { path: string; table: string }) =>
  `${source.path}.${source.table}`;

/** Every edge of a graph answer: from model to model, and from each table a model reads. */
function allEdges(answer: ModelGraphAnswer): { from: string; to: string }[] {
  const models = new Set(answer.models.map((one) => one.path));
  const edges = answer.edges.map((edge) => ({ from: edge.from, to: edge.to }));
  for (const model of answer.models) {
    for (const input of model.inputs) {
      if (input.kind === "model" && models.has(input.name)) continue;
      edges.push({ from: input.name, to: model.path });
    }
    // An extract's one input is its data source's table.
    if (model.source?.table) edges.push({ from: sourceNodeId(model.source), to: model.path });
  }
  const seen = new Set<string>();
  return edges.filter((edge) => {
    const key = edgeKey(edge);
    if (seen.has(key) || edge.from === edge.to) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The graph as it is drawn: what is deployed, or, given `drafted`, as it will be when the
 * workspace's drafts are deployed. Then a model a draft makes is new, one it changes is changed,
 * one it removes is kept on the graph as removing, and an edge only the drafts make is a draft's.
 */
export function buildPipeline({
  deployed,
  drafted,
  resources = [],
  draftBodies = new Map(),
  tables = [],
  facts = new Map(),
  factsKnown = true,
}: {
  deployed: ModelGraphAnswer;
  drafted?: ModelGraphAnswer | undefined;
  resources?: readonly ModelResource[];
  /** The bodies of the models a draft changes, by path, when drafts are shown. */
  draftBodies?: ReadonlyMap<string, ModelResource["body"]>;
  tables?: readonly TableAnswer[];
  /** What the runner says of each model (#401). Without it, a model has never been built. */
  facts?: ReadonlyMap<string, RunFacts>;
  /** Whether the runner answered: without it no model's status is known, save a new draft's. */
  factsKnown?: boolean;
}): Pipeline {
  const shown = drafted ?? deployed;
  const wasDeployed = new Set(deployed.models.map((one) => one.path));
  const resourceOf = new Map(resources.map((one) => [one.path, one]));
  const tableOf = new Map(tables.map((one) => [one.name, one]));
  const nodes = new Map<string, PipelineNode>();

  const models = [...shown.models];
  // A model the drafts remove stays on the graph, marked, until the deploy.
  if (drafted) {
    const kept = new Set(drafted.models.map((one) => one.path));
    for (const model of deployed.models) if (!kept.has(model.path)) models.push(model);
  }
  const removed = new Set(
    drafted
      ? deployed.models
          .filter((one) => !drafted.models.some((d) => d.path === one.path))
          .map((one) => one.path)
      : [],
  );

  for (const model of models) {
    const resource = resourceOf.get(model.path);
    const body = draftBodies.get(model.path) ?? resource?.body ?? {};
    const table = tableOf.get(model.path);
    const said = facts.get(model.path) ?? {};
    const draft: DraftChange | null = removed.has(model.path)
      ? "removed"
      : drafted && model.draft
        ? wasDeployed.has(model.path)
          ? "changed"
          : "new"
        : null;
    nodes.set(model.path, {
      id: model.path,
      kind: "model",
      folder: model.folder,
      rows: table ? table.rowCount : null,
      place: resource
        ? ownedIn(resource.ownership, resource.keptIn)
        : draft === "new"
          ? "console"
          : null,
      draft,
      reads: [],
      readBy: [],
      writeMode: model.writeMode,
      ...(model.language === "typescript" ? { code: true } : {}),
      ...(model.source ? { dataSource: model.source } : {}),
      ...(model.finding ? { finding: model.finding } : {}),
      ...(body.mergeKey ? { mergeKey: body.mergeKey } : {}),
      ...(body.incremental?.by ? { incremental: body.incremental } : {}),
      ...(body.incremental?.by && body.partition ? { partition: body.partition } : {}),
      triggers: body.triggers ?? [],
      tests: body.tests?.length ?? 0,
      ...(body.description ? { description: body.description } : {}),
      status: modelStatusOf(said),
      statusKnown: factsKnown || facts.has(model.path) || draft === "new",
      ...(facts.has(model.path) ? { facts: said } : {}),
      built: Boolean(said.last) || (table?.rowCount ?? 0) > 0,
    });
  }

  const before = new Set(allEdges(deployed).map(edgeKey));
  const edges: PipelineEdge[] = allEdges(shown).map((edge) => ({
    ...edge,
    draft: drafted !== undefined && !before.has(edgeKey(edge)),
  }));
  if (drafted) {
    // The edges of a model being removed are drawn as they are deployed.
    for (const edge of allEdges(deployed)) {
      if (removed.has(edge.to) || removed.has(edge.from)) edges.push({ ...edge, draft: false });
    }
  }

  const sources = new Map(
    [...deployed.models, ...(drafted?.models ?? [])]
      .flatMap((one) => (one.source?.table ? [one.source] : []))
      .map((source) => [sourceNodeId(source), source]),
  );
  for (const edge of edges) {
    const source = sources.get(edge.from);
    if (!nodes.has(edge.from) && source) {
      // A data source's table: read by a worker, never a table of the workspace.
      nodes.set(edge.from, {
        id: edge.from,
        kind: "input",
        folder: "",
        rows: null,
        place: null,
        draft: null,
        reads: [],
        readBy: [],
        dataSource: source,
      });
    }
    if (!nodes.has(edge.from)) {
      const table = tableOf.get(edge.from);
      nodes.set(edge.from, {
        id: edge.from,
        kind: "input",
        folder: "",
        rows: table ? table.rowCount : null,
        place: table ? ownedIn(table.managedIn) : null,
        draft: drafted && table?.status === "draft" ? "new" : null,
        reads: [],
        readBy: [],
        missing: !table,
      });
    }
    nodes.get(edge.from)?.readBy.push(edge.to);
    nodes.get(edge.to)?.reads.push(edge.from);
  }

  const order = [
    ...shown.order,
    // A model in a circle has no place in the order; it is listed after the rest, as is one
    // being removed.
    ...models.map((one) => one.path).filter((path) => !shown.order.includes(path)),
  ];
  return { nodes, edges, order };
}

// ----- What a model reaches -----

/** Each node's neighbours along the edges, one way. */
function neighbours(edges: readonly PipelineEdge[], down: boolean): Map<string, string[]> {
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    const [from, to] = down ? [edge.from, edge.to] : [edge.to, edge.from];
    next.set(from, [...(next.get(from) ?? []), to]);
  }
  return next;
}

/**
 * The nodes within `levels` steps of `from`, one way along the edges, `from` left out.
 * `Infinity` for all of them: what a model reaches downstream is the same set the impact
 * preview lists, worked out from the graph's own edges as xyflow's `getOutgoers` would.
 */
export function within(
  edges: readonly PipelineEdge[],
  from: string,
  direction: "up" | "down",
  levels = Number.POSITIVE_INFINITY,
): Set<string> {
  const next = neighbours(edges, direction === "down");
  const found = new Set<string>();
  let wave = [from];
  for (let level = 0; level < levels && wave.length > 0; level += 1) {
    const after: string[] = [];
    for (const id of wave) {
      for (const one of next.get(id) ?? []) {
        if (one === from || found.has(one)) continue;
        found.add(one);
        after.push(one);
      }
    }
    wave = after;
  }
  return found;
}

/** A model's neighbourhood: itself, `up` levels of what it reads and `down` of what reads it. */
export function neighbourhood(
  edges: readonly PipelineEdge[],
  id: string,
  up: number,
  down: number,
): Set<string> {
  return new Set([id, ...within(edges, id, "up", up), ...within(edges, id, "down", down)]);
}

/**
 * What runs when `from` runs, to the models chosen: `from`, each chosen model, and every model
 * on the way from one to the other. Without a choice, everything `from` reaches.
 */
export function runSet(
  pipeline: Pipeline,
  from: string,
  to: readonly string[] | "downstream" | "alone",
): string[] {
  const down = within(pipeline.edges, from, "down");
  let chosen: Set<string>;
  if (to === "alone") chosen = new Set([from]);
  else if (to === "downstream") chosen = new Set([from, ...down]);
  else {
    chosen = new Set([from]);
    for (const target of to) {
      if (!down.has(target)) continue;
      chosen.add(target);
      for (const one of within(pipeline.edges, target, "up")) if (down.has(one)) chosen.add(one);
    }
  }
  // A run runs what is deployed: a model only a draft makes runs once it is deployed.
  return pipeline.order.filter(
    (path) => chosen.has(path) && pipeline.nodes.get(path)?.draft !== "new",
  );
}

// ----- Filters -----

/** The statuses "only failing or stale" keeps. */
export const NEEDS_ATTENTION: readonly ModelStatus[] = [
  "failed",
  "tests_failing",
  "blocked",
  "stale",
];

/** Whether a node answers a search: its path, its folder, or what it reads. */
export function matches(node: PipelineNode, search: string): boolean {
  const words = search.trim().toLowerCase();
  if (!words) return true;
  return [node.id, node.folder].some((one) => one.toLowerCase().includes(words));
}

/** The worst of some statuses, as a collapsed folder says it: the rule the Pipelines list uses. */
export function worstOf(statuses: readonly ModelStatus[]): ModelStatus {
  return pipelineStatusOf(statuses)?.status ?? "never_built";
}

// ----- What is drawn -----

/** A folder collapsed into one node: its id on the graph. */
export const folderNode = (folder: string) => `folder:${folder}`;

/** A node as it is drawn: a model, a table, or a folder collapsed into one. */
export type DrawnNode =
  | { id: string; type: "model" | "input"; node: PipelineNode }
  | {
      id: string;
      type: "folder";
      folder: string;
      models: string[];
      status: ModelStatus;
      draft: boolean;
    };

export interface DrawnGraph {
  nodes: DrawnNode[];
  edges: PipelineEdge[];
}

/**
 * The graph given to the layout: the nodes kept, and each collapsed folder merged into one node
 * whose edges are those that cross its edge, merged (decision 0015, section 3). A merged edge is
 * a draft's only when each edge it stands for is.
 */
export function drawnGraph(
  pipeline: Pipeline,
  {
    keep,
    collapsed = new Set(),
  }: { keep?: ReadonlySet<string> | undefined; collapsed?: ReadonlySet<string> } = {},
): DrawnGraph {
  const where = new Map<string, string>();
  const folders = new Map<string, string[]>();
  for (const node of pipeline.nodes.values()) {
    if (keep && !keep.has(node.id)) continue;
    if (node.kind === "model" && collapsed.has(node.folder)) {
      where.set(node.id, folderNode(node.folder));
      folders.set(node.folder, [...(folders.get(node.folder) ?? []), node.id]);
    } else where.set(node.id, node.id);
  }
  const nodes: DrawnNode[] = [];
  for (const node of pipeline.nodes.values()) {
    if (where.get(node.id) === node.id) nodes.push({ id: node.id, type: node.kind, node });
  }
  for (const [folder, models] of folders) {
    const of = models.map((id) => pipeline.nodes.get(id) as PipelineNode);
    nodes.push({
      id: folderNode(folder),
      type: "folder",
      folder,
      models,
      status: worstOf(of.map((one) => one.status ?? "never_built")),
      draft: of.some((one) => one.draft),
    });
  }
  const merged = new Map<string, PipelineEdge>();
  for (const edge of pipeline.edges) {
    const from = where.get(edge.from);
    const to = where.get(edge.to);
    if (!from || !to || from === to) continue;
    const key = edgeKey({ from, to });
    const was = merged.get(key);
    merged.set(key, { from, to, draft: was ? was.draft && edge.draft : edge.draft });
  }
  return { nodes, edges: [...merged.values()] };
}

/** The size of a drawn node's card, from `flowCanvas.ts`, as a flow step's is. */
export const drawnSize = (node: DrawnNode) => cardSize({ type: node.type }, "horizontal");

/** Above this many nodes, the layout runs off the main thread and folders open collapsed. */
export const LARGE = 200;

/** Lays a drawn graph out in one pass (decision 0015, section 2). */
export function layOut(graph: DrawnGraph): Positions {
  return byFolder(
    graph,
    layOutOnce(
      Object.fromEntries(graph.nodes.map((node) => [node.id, drawnSize(node)])),
      graph.edges,
    ),
  );
}

/** An open folder's box: around its models' cards, with room above them for its name. */
export const FOLDER_PAD = { side: 16, top: 36, bottom: 16 } as const;

/** The room between two cards in a column, and between two groups: an open folder's box fits in it. */
const GAP = { card: 28, group: FOLDER_PAD.top + FOLDER_PAD.bottom + 12 } as const;

/**
 * One pass does not know folders (decision 0015 keeps dagre's compound graphs out). So each
 * column the pass made is put in order again, the models of a folder together, where the folder
 * sits on average, and spaced so that an open folder's box has room above and below its models.
 * Only the order within a column changes: what runs after what stays left to right.
 */
export function byFolder(graph: DrawnGraph, at: Positions): Positions {
  const groupOf = (node: DrawnNode) =>
    node.type === "model" && node.node.folder ? `folder:${node.node.folder}` : `node:${node.id}`;
  const sizeOf = new Map(graph.nodes.map((node) => [node.id, drawnSize(node)]));
  // Where each group sits on average, across every column.
  const sums = new Map<string, { y: number; n: number }>();
  for (const node of graph.nodes) {
    const point = at[node.id];
    if (!point) continue;
    const sum = sums.get(groupOf(node)) ?? { y: 0, n: 0 };
    sum.y += point.y + (sizeOf.get(node.id)?.height ?? 0) / 2;
    sum.n += 1;
    sums.set(groupOf(node), sum);
  }
  const middle = (group: string) => {
    const sum = sums.get(group);
    return sum ? sum.y / sum.n : 0;
  };
  const columns = new Map<number, DrawnNode[]>();
  for (const node of graph.nodes) {
    const point = at[node.id];
    if (point) columns.set(point.x, [...(columns.get(point.x) ?? []), node]);
  }
  const placed: Positions = {};
  for (const [x, nodes] of columns) {
    const ordered = [...nodes].sort(
      (a, b) =>
        middle(groupOf(a)) - middle(groupOf(b)) ||
        groupOf(a).localeCompare(groupOf(b)) ||
        (at[a.id]?.y ?? 0) - (at[b.id]?.y ?? 0),
    );
    // The column keeps its middle where the pass put it.
    const heights = ordered.map((node) => sizeOf.get(node.id)?.height ?? 0);
    const gaps = ordered.slice(1).map((node, index) => {
      const before = ordered[index] as DrawnNode;
      return groupOf(before) === groupOf(node) ? GAP.card : GAP.group;
    });
    const tall =
      heights.reduce((sum, one) => sum + one, 0) + gaps.reduce((sum, one) => sum + one, 0);
    const was = nodes.map((node) => at[node.id] as { y: number });
    const top =
      (Math.min(...was.map((one) => one.y)) +
        Math.max(
          ...nodes.map((node) => (at[node.id]?.y ?? 0) + (sizeOf.get(node.id)?.height ?? 0)),
        )) /
        2 -
      tall / 2;
    let cursor = top;
    ordered.forEach((node, index) => {
      placed[node.id] = { x, y: Math.round(cursor) };
      cursor += (heights[index] ?? 0) + (gaps[index] ?? 0);
    });
  }
  // The drawing starts at the top left, as the pass's did.
  const least = Math.min(...Object.values(placed).map((one) => one.y));
  const shift = 16 + FOLDER_PAD.top - least;
  for (const one of Object.values(placed)) one.y += shift;
  return placed;
}

/** What a layout is kept by: the nodes and the edges, so a graph is laid out once until it changes. */
export function layoutKey(graph: DrawnGraph): string {
  return [
    graph.nodes
      .map((node) => `${node.type}:${node.id}`)
      .sort()
      .join(","),
    graph.edges.map(edgeKey).sort().join(","),
  ].join("|");
}

/**
 * The boxes of the open folders, each around its models. A box that would cover a card of
 * another folder, a table, or another box is not drawn: the cards' paths still name their folder,
 * and the drawer collapses it.
 */
export function folderBoxes(
  graph: DrawnGraph,
  positions: Positions,
): { folder: string; x: number; y: number; width: number; height: number; models: string[] }[] {
  const byFolder = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (node.type !== "model" || !node.node.folder || !positions[node.id]) continue;
    byFolder.set(node.node.folder, [...(byFolder.get(node.node.folder) ?? []), node.id]);
  }
  const all = [...byFolder].map(([folder, models]) => {
    const boxes = models.map((id) => {
      const at = positions[id] as { x: number; y: number };
      const size = cardSize({ type: "model" }, "horizontal");
      return { left: at.x, top: at.y, right: at.x + size.width, bottom: at.y + size.height };
    });
    const left = Math.min(...boxes.map((one) => one.left)) - FOLDER_PAD.side;
    const top = Math.min(...boxes.map((one) => one.top)) - FOLDER_PAD.top;
    const right = Math.max(...boxes.map((one) => one.right)) + FOLDER_PAD.side;
    const bottom = Math.max(...boxes.map((one) => one.bottom)) + FOLDER_PAD.bottom;
    return { folder, x: left, y: top, width: right - left, height: bottom - top, models };
  });
  type Box = { x: number; y: number; width: number; height: number };
  const overlaps = (a: Box, b: Box) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  return all.filter((box) => {
    const mine = new Set(box.models);
    const covers = graph.nodes.some((node) => {
      const at = positions[node.id];
      if (!at || mine.has(node.id)) return false;
      return overlaps(box, { ...at, ...drawnSize(node) });
    });
    return !covers && !all.some((other) => other !== box && overlaps(box, other));
  });
}

/** What a model's triggers say on its card: "Every day at 06:00 UTC", "When its inputs change". */
export function startsOf(triggers: readonly ModelTrigger[]): string[] {
  if (triggers.length === 0) return ["By hand"];
  return triggers.map((trigger) =>
    trigger.type === "schedule"
      ? `On schedule ${timeWords(trigger.cron) ?? trigger.cron}${trigger.timezone && trigger.timezone !== "UTC" ? ` (${trigger.timezone})` : ""}`
      : trigger.type === "inputs"
        ? "When its inputs change"
        : "By hand",
  );
}
