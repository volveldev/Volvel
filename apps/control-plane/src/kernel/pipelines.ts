import {
  isDatabaseAway,
  type ModelRunStatus,
  newId,
  type PipelineRunStatus,
  type PipelineRunTable,
  type Selectable,
  sql,
} from "@volvel/db";
import {
  isCodeModel,
  keepParts,
  MODEL_KIND,
  type ModelBody,
  type ModelWriteMode,
} from "@volvel/manifest";
import type { Db, Trx } from "./audit.js";
import {
  type BackfillRange,
  backfillWords,
  firstKeptDay,
  parseDay,
  rangeOf,
  type SliceGrain,
  slicesOf,
  sliceWords,
  whatRuns,
  wholePartitions,
} from "./backfill.js";
import { queueCodeModelRun } from "./code-models.js";
import { loadCatalog, workspaceSchema } from "./data/apply.js";
import { startExtract } from "./data/extract-run.js";
import { changeMarks } from "./data/marks.js";
import {
  ASKING,
  type Asking,
  asking,
  CONNECTION_LOST,
  NOT_KNOWN,
  plannedWindow,
  runModel,
  runReadsOf,
  TRY_AGAIN,
  writeKept,
} from "./data/model-run.js";
import type { CatalogTable } from "./data/plan.js";
import { badRequest, conflict, HttpError, notFound } from "./errors.js";
import { instanceTriggersPaused } from "./execution/control.js";
import { announceCanceled, cancelRun, holdKey, takeCanceled } from "./execution/runs.js";
import { folderTitles } from "./folders.js";
import type { Kernel } from "./kernel.js";
import { unsetSourceAbove, unsetSourceBlock, workspaceModelGraph } from "./models.js";

/**
 * The runner of models (decision 0014, #401). A start makes one `pipeline_run` and a `model_run`
 * for each model it runs, in the order of the graph. A model run is put on the `models` queue
 * when the models of the same pipeline run whose tables it reads have succeeded, and is Blocked
 * when one of them did not. A background step (`runModelJobs`) claims the queue's jobs while this
 * replica has room and runs them with `runModel` (#400), without waiting for them. Another
 * (`startChangedModels`) starts the models whose inputs changed, once they have been quiet.
 *
 * Nothing here runs inside a transaction that holds a lock for long: a pipeline run is moved on
 * in a short transaction under an advisory lock of its own, as a flow run is.
 */

export const MODELS_QUEUE = "models";

/** Where a start was asked from. */
export type StartedFrom = "console" | "cli" | "api" | "assistant" | "trigger";

/** A model run's statuses that end it. */
const ENDED: readonly ModelRunStatus[] = [
  "succeeded",
  "failed",
  "tests_failed",
  "blocked",
  "skipped",
  "cancelled",
];
/** An input that ended in one of these blocks what reads it. */
const BLOCKING: readonly ModelRunStatus[] = ["failed", "tests_failed", "blocked", "cancelled"];
/** A run that has not ended. */
const GOING: readonly ModelRunStatus[] = ["waiting", "queued", "running"];
/** What a queued job may take, at most: a replica that stops is found by its heartbeats sooner. */
export const JOB_SECONDS = 12 * 60 * 60;

export interface PipelineStart {
  workspaceId: string;
  /** The models asked for. */
  models: string[];
  /** Also every model that reads them, directly or not. */
  downstream?: boolean;
  /** Only the models on a path from those asked for to these. */
  to?: string[];
  /**
   * Also every model those asked for read, directly or not, first (#673). Not with `to`, nor with
   * a `range`.
   */
  upstream?: boolean | undefined;
  /**
   * A run of a whole pipeline (#673): every deployed model in this folder and in every folder
   * under it (its sub-pipelines, decision 0031 §7), in the graph's order, in place of `models`.
   * A model it reads outside the folder is not run: its table is read as it is. A pause holds each
   * of them, as it holds what a start runs after what it asks for. With `range`, a backfill of
   * them all (#797): each that reads by a time or a day runs the range's slices, and the rest run
   * once, after the last slice of what they read.
   */
  pipeline?: string | undefined;
  trigger: { type: "manual" | "schedule" | "inputs" | "retry"; detail?: Record<string, unknown> };
  startedBy: { type: string; id: string | null };
  from: StartedFrom;
  idempotencyKey?: string | undefined;
  retryOf?: string | undefined;
  tags?: string[];
  /** Read every row, and replace each table whole, whatever its model's mode (decision 0019 §5). */
  fullRefresh?: boolean | undefined;
  /**
   * A backfill (decision 0019 §6): each incremental model by a time or a day runs once for each
   * slice of the range, oldest first; the others run once, after the last slice of what they read.
   */
  range?: StartRange | undefined;
  /**
   * For a retry of a backfill: the slices of each model to run again. A model not named runs
   * once, with no slice. Left out, every slice of every model that can be sliced.
   */
  slices?: Record<string, number[]> | undefined;
}

/**
 * A backfill's range as it is asked for: its slice left out is a partitioned model's grain, or a
 * day (decision 0021 §3).
 */
export type StartRange = Omit<BackfillRange, "slice"> & { slice?: SliceGrain | undefined };

/**
 * A backfill's range for the partitioned models it slices (decision 0021 §3, §7): its slice is
 * their grain, said when it is left out and refused when it is another; the range is widened to
 * whole partitions; and none of it may be before what a model keeps. Each model is named in what
 * is refused. Returns the range as it runs.
 */
export function partitionedRange(
  range: StartRange,
  models: { path: string; body: ModelBody }[],
  asked: string[],
  today = new Date(),
): BackfillRange {
  const partitioned = models.filter((one) => one.body.partition !== undefined);
  // Left out, the grain of a model asked for, or of any the backfill slices.
  const first =
    partitioned.find((one) => asked.includes(one.path)) ??
    (partitioned[0] as (typeof partitioned)[0] | undefined);
  const slice = range.slice ?? first?.body.partition ?? "day";
  for (const one of partitioned) {
    if (one.body.partition !== slice) {
      throw badRequest(
        `"${one.path}" is partitioned by ${one.body.partition}, so it is backfilled a ${one.body.partition} at a time: ${range.slice ? `ask for slice ${one.body.partition}, or leave the slice out` : `backfill it apart from models partitioned by ${slice}`}.`,
      );
    }
  }
  if (partitioned.length === 0) return { ...range, slice };
  const whole = wholePartitions({ ...range, slice }, slice);
  for (const one of partitioned) {
    const kept = one.body.keep ? keepParts(one.body.keep) : undefined;
    if (!kept) continue;
    const firstKept = firstKeptDay(kept, slice, today);
    if (parseDay(whole.from) && whole.from < firstKept) {
      throw badRequest(
        `"${one.path}" keeps ${one.body.keep}: its first day kept is ${firstKept}, and a run deletes what is before it. Backfill from ${firstKept} on.`,
      );
    }
  }
  return whole;
}

/** Each type of a derived table's column a backfill can cut into days. */
const SLICED_TYPES = new Set(["timestamp", "date"]);

/**
 * Which of the models a backfill runs can be run in slices: an incremental SQL model whose `by` is
 * a time or a day. Refused, in words, for a model asked for that cannot: the rest run once.
 */
async function slicedModels(
  kernel: Kernel,
  tenantId: string,
  workspaceId: string,
  paths: string[],
  asked: string[],
  bodies: Map<string, ModelBody>,
): Promise<Set<string>> {
  const store = await kernel.data.forTenant(tenantId);
  const catalog = (await loadCatalog(store.owner, workspaceId)).filter(
    (one) => one.status === "active",
  );
  const sliced = new Set<string>();
  for (const path of paths) {
    const by = bodies.get(path)?.incremental?.by;
    const type = by
      ? catalog
          .find((one) => one.name === path && one.builtBy)
          ?.columns.find((column) => column.name === by && column.status === "active")?.type
      : undefined;
    if (by && type && SLICED_TYPES.has(type)) {
      sliced.add(path);
      continue;
    }
    if (!asked.includes(path)) continue;
    if (!by) {
      throw badRequest(
        `"${path}" is not incremental: each run reads every row, so it has no range to backfill. Run it as it is, or make it incremental, reading by a time or a day.`,
      );
    }
    if (!type) {
      throw badRequest(
        `"${path}" has no column "${by}" in its table to backfill by: deploy the model again.`,
      );
    }
    throw badRequest(
      `"${path}" reads new rows by "${by}", ${type === "integer" ? "an integer" : `a ${type}`}, which has no days to cut a range into. A backfill needs a model that reads by a timestamp or a date.`,
    );
  }
  return sliced;
}

/**
 * A range a backfill may have: a real first and last day, in order, with no more slices than the
 * most (`BACKFILL_SLICES_MOST`). Returns how many slices it has.
 */
export function checkRange(range: BackfillRange, most: number): number {
  for (const [name, value] of [
    ["from", range.from],
    ["to", range.to],
  ] as const) {
    if (!parseDay(value)) {
      throw badRequest(`The range's ${name} must be a day written YYYY-MM-DD: "${value}" is not.`);
    }
  }
  if (range.to < range.from) {
    throw badRequest(
      `The range ends on ${range.to}, before it starts on ${range.from}. Give its first day as from and its last as to.`,
    );
  }
  const count = slicesOf(range, most).length;
  if (count > most) {
    const all = slicesOf(range).length;
    throw badRequest(
      `From ${range.from} to ${range.to} by ${range.slice} is ${all.toLocaleString("en-US")} slices, more than the ${most.toLocaleString("en-US")} one backfill may have (BACKFILL_SLICES_MOST). Backfill a shorter range, or by ${range.slice === "day" ? "week or month" : "month"}.`,
    );
  }
  return count;
}

/** What a backfill will run, before it starts: its slices, and which models run in them. */
export interface BackfillPlan {
  /** The range as it runs: a partitioned model's widened to whole partitions (decision 0021). */
  range: BackfillRange;
  /** The range's slices, oldest first. */
  slices: { from: string; to: string }[];
  /** Every model it runs, in the order they run. */
  order: string[];
  /** Those run once for each slice; the rest run once, after the last slice of what they read. */
  sliced: string[];
  /** Those a pause holds, so it skips them (#797). */
  paused: string[];
  /** Those it leaves out, because their tables had rows before their first run (#1340). */
  filled: string[];
}

/** The models of a planned start that do not run: those a pause holds, and those left out. */
const notRunOf = (
  plan: Pick<
    Awaited<ReturnType<typeof planPipelineRun>>,
    "paths" | "held" | "resources" | "filled"
  >,
) => ({
  paused: plan.paths.filter((path) => plan.held.has(path)),
  filled: plan.resources.filter((one) => plan.filled.has(one.id)).map((one) => one.path),
});

/** A start as the assistant's card of it plans it: by the same plan as the start itself. */
const planForCard = <T>(
  kernel: Kernel,
  workspaceId: string,
  start: Omit<PipelineStart, "workspaceId" | "trigger" | "startedBy" | "from">,
  read: (plan: Awaited<ReturnType<typeof planPipelineRun>>) => T,
): Promise<T> =>
  kernel.db.transaction().execute(async (trx) =>
    read(
      await planPipelineRun(kernel, trx, {
        workspaceId,
        ...start,
        trigger: { type: "manual" },
        startedBy: { type: "assistant", id: null },
        from: "assistant",
      }),
    ),
  );

/** The models of a start that do not run, for the assistant's card of it: see `whatRuns`. */
export const notRunIn = (
  kernel: Kernel,
  workspace: { id: string },
  start: Pick<PipelineStart, "models" | "pipeline" | "downstream" | "upstream" | "to">,
) => planForCard(kernel, workspace.id, start, notRunOf);

/**
 * A backfill's plan (decision 0019 §6), worked out by the same `planPipelineRun` a start and a
 * check of one (`check: true`, the console's dialog, #530) go through, and refused in the same
 * words, without starting anything: for a card that says what it will do before it is asked for
 * (#531).
 */
export async function backfillPlan(
  kernel: Kernel,
  workspace: { id: string; tenantId: string },
  start: {
    models: string[];
    /** A pipeline's backfill (#797): its models and its sub-pipelines', in place of `models`. */
    pipeline?: string | undefined;
    downstream?: boolean;
    range: BackfillRange;
  },
): Promise<BackfillPlan> {
  return await planForCard(kernel, workspace.id, start, (plan) => {
    const checked = plan.range as BackfillRange;
    return {
      range: checked,
      slices: slicesOf(checked, plan.count),
      order: plan.paths,
      sliced: plan.paths.filter((path) => plan.sliced.has(path)),
      ...notRunOf(plan),
    };
  });
}

/**
 * Each model a pause holds, with the pause that holds it: the model's own, or the nearest folder
 * above it that is paused (decision 0031 §7: a pause of a pipeline holds its sub-pipelines).
 */
async function heldModels(
  trx: Trx,
  workspaceId: string,
  paths: string[],
): Promise<Map<string, string>> {
  if (paths.length === 0) return new Map();
  const pauses = await trx
    .selectFrom("trigger_pause")
    .select("path")
    .where("workspace_id", "=", workspaceId)
    .where("node_id", "=", "")
    .execute();
  return heldBy(
    paths,
    pauses.map((one) => one.path),
  );
}

/**
 * Each path a pause holds, with the pause that holds it: its own pause first, then the nearest
 * folder above it. A path no pause holds is left out.
 */
export function heldBy(paths: readonly string[], pauses: readonly string[]): Map<string, string> {
  const held = new Map<string, string>();
  for (const path of paths) {
    const holding = pauses
      .filter((paused) => coveredBy(path, paused))
      .sort((a, b) => b.length - a.length)[0];
    if (holding !== undefined) held.set(path, holding);
  }
  return held;
}

/** Whether a pause at `paused` (a model's path, or a folder's) holds the model at `path`. */
export const coveredBy = (path: string, paused: string) =>
  path === paused || path.startsWith(`${paused}/`);

/**
 * The models of a pipeline (#673; decision 0031 §7): every deployed model in its folder and in
 * every folder under it, its sub-pipelines, in the graph's order. Refused, in words, for a folder
 * with none.
 */
export function pipelineModels(
  graph: { models: { path: string; folder: string }[]; order: string[] },
  pipeline: string,
): string[] {
  const order = [...new Set([...graph.order, ...graph.models.map((one) => one.path)])];
  const mine = new Set(
    graph.models
      .filter((one) => one.folder === pipeline || one.folder.startsWith(`${pipeline}/`))
      .map((one) => one.path),
  );
  const found = order.filter((one) => mine.has(one));
  if (found.length === 0) {
    throw badRequest(
      `The pipeline "${pipeline}" has no deployed models, so there is nothing in it to run. Deploy a model in its folder first, or check its path.`,
    );
  }
  return found;
}

/**
 * Which models a start runs, in the order they run: those asked for, with what reads them for
 * `downstream`, what they read for `upstream` (#673), or only those on a path to `to`. Refused for
 * a model that is not deployed.
 */
export function selection(
  graph: { models: { path: string }[]; edges: { from: string; to: string }[]; order: string[] },
  asked: string[],
  options: {
    downstream?: boolean | undefined;
    upstream?: boolean | undefined;
    to?: string[] | undefined;
  },
): string[] {
  const known = new Set(graph.models.map((one) => one.path));
  for (const path of [...asked, ...(options.to ?? [])]) {
    if (!known.has(path)) throw notFound(`The model "${path}"`);
  }
  if (options.downstream && options.to?.length) {
    throw badRequest("A run goes downstream, or to chosen models, not both.");
  }
  if (options.upstream && options.to?.length) {
    throw badRequest(
      "A run with what the model reads runs up to the model, not past it: ask for `upstream` or for `to`, not both.",
    );
  }
  const after = (from: Set<string>, way: "down" | "up") => {
    const found = new Set(from);
    const next = [...from];
    while (next.length > 0) {
      const at = next.pop() as string;
      for (const edge of graph.edges) {
        const [here, there] = way === "down" ? [edge.from, edge.to] : [edge.to, edge.from];
        if (here === at && !found.has(there)) {
          found.add(there);
          next.push(there);
        }
      }
    }
    return found;
  };
  let chosen = new Set(asked);
  // Up and down from those asked for, not down from what they read: the line through them.
  if (options.downstream && options.upstream) {
    chosen = new Set([...after(chosen, "down"), ...after(chosen, "up")]);
  } else if (options.downstream) chosen = after(chosen, "down");
  else if (options.upstream) chosen = after(chosen, "up");
  if (options.to?.length) {
    const below = after(chosen, "down");
    const unreachable = options.to.filter((one) => !below.has(one));
    if (unreachable.length > 0) {
      throw badRequest(
        `${unreachable.map((one) => `"${one}"`).join(", ")} ${unreachable.length === 1 ? "does" : "do"} not read ${asked.length === 1 ? `"${asked[0]}"` : "the models asked for"}, directly or not, so no run from it reaches ${unreachable.length === 1 ? "it" : "them"}.`,
      );
    }
    const above = after(new Set(options.to), "up");
    chosen = new Set([...below].filter((one) => above.has(one)));
  }
  // The graph's order; a model in a circle, which a deploy refuses, after the rest.
  const order = [...graph.order, ...graph.models.map((one) => one.path)];
  return [...new Set(order)].filter((one) => chosen.has(one));
}

/** Why a run leaves out an append model whose table had rows before its first run (#1340). */
const TABLE_HAS_ROWS =
  "The table of this model had rows before the model's first run. A run adds all the rows that the SELECT gives, also those that the table has already, so this run leaves the model out. Run a full refresh of this model to make its table again.";

/**
 * What a start runs, worked out and checked before anything is made: the models in the order they
 * run, a backfill's range as it runs (a partitioned model's widened to whole partitions) and how
 * many slices it has, which models run in slices, and which a pause holds. Refused, in words, as
 * the start would be: a check of a start says the same as the start.
 */
async function planPipelineRun(kernel: Kernel, trx: Trx, start: PipelineStart) {
  const automatic = start.trigger.type === "schedule" || start.trigger.type === "inputs";
  const workspace = await trx
    .selectFrom("workspace")
    .select(["tenant_id", "active_bundle_id"])
    .where("id", "=", start.workspaceId)
    .executeTakeFirstOrThrow();
  const graph = await workspaceModelGraph(trx, start.workspaceId);
  if (start.pipeline !== undefined) {
    if (start.models.length > 0) {
      throw badRequest(
        "A run is of a model or of a pipeline: give `model` or `pipeline`, not both.",
      );
    }
    if (start.upstream) {
      throw badRequest(
        "A pipeline's run reads the tables its models read outside it as they are, so it takes no `upstream`. Run one of its models with `upstream` instead.",
      );
    }
    if (start.to?.length) {
      throw badRequest(
        "A pipeline runs whole, or with what reads it (`downstream`): it takes no `to`.",
      );
    }
  } else if (start.models.length === 0) {
    throw badRequest("Say what to run: a `model`, or a `pipeline`.");
  }
  if (start.upstream && start.range) {
    throw badRequest(
      "A backfill runs the model alone or with every model that reads it, so it takes no `upstream`. Run what it reads first, then backfill it.",
    );
  }
  // A pipeline's models are those asked for, though a pause holds each of them.
  const asked = start.pipeline !== undefined ? pipelineModels(graph, start.pipeline) : start.models;
  const paths = selection(graph, asked, start);
  const resources = await trx
    .selectFrom("resource")
    .select(["id", "path", "key", "body"])
    .where("workspace_id", "=", start.workspaceId)
    .where("kind", "=", MODEL_KIND)
    .where("path", "in", paths)
    .execute();
  // Only what a person asked for runs whatever its pause: the rest of a start is held by one.
  const held = await heldModels(
    trx,
    start.workspaceId,
    paths.filter(
      (path) => automatic || start.pipeline !== undefined || !start.models.includes(path),
    ),
  );
  // A backfill: the range checked, and which models run in its slices (decision 0019 §6). A
  // partitioned model's slices are its partitions, whole (decision 0021 §3).
  let range: BackfillRange | undefined;
  let sliceLeftOut: SliceGrain = "day";
  let count = 0;
  let sliced = new Set<string>();
  if (start.range) {
    if (start.fullRefresh) {
      throw badRequest(
        "A backfill reads each slice of its range, and a full refresh reads every row: ask for one or the other.",
      );
    }
    if (start.to?.length) {
      throw badRequest("A backfill runs the model alone or with every model that reads it.");
    }
    const bodies = new Map(resources.map((one) => [one.path, one.body as unknown as ModelBody]));
    // A pipeline's backfill (#797) slices each of its models that can be, and runs the rest once,
    // after the last slice of what they read: none of its models is refused for it.
    sliced = start.slices
      ? new Set(Object.keys(start.slices).filter((path) => paths.includes(path)))
      : await slicedModels(
          kernel,
          workspace.tenant_id,
          start.workspaceId,
          paths,
          start.pipeline !== undefined ? [] : asked,
          bodies,
        );
    if (start.pipeline !== undefined && sliced.size === 0) {
      throw badRequest(
        `No model of the pipeline "${start.pipeline}" or of its sub-pipelines reads new rows by a time or a day, so it has no range to backfill. Run it as it is, or make a model incremental, reading by a timestamp or a date.`,
      );
    }
    range = partitionedRange(
      start.range,
      [...sliced].map((path) => ({ path, body: bodies.get(path) as ModelBody })),
      asked,
    );
    count = checkRange(range, kernel.config.limits.backfillSlicesMost);
    // A partitioned model takes no slice but its own, so the one it runs by is the one left out.
    sliceLeftOut = [...sliced].some((path) => bodies.get(path)?.partition) ? range.slice : "day";
  }
  /** The slices of a model this run makes, oldest first: one, with none, for a model run whole. */
  const slicesFor = (path: string): (number | null)[] => {
    if (!sliced.has(path)) return [null];
    const chosen = start.slices?.[path] ?? Array.from({ length: count }, (_, at) => at);
    return [...new Set(chosen)].filter((at) => at >= 0 && at < count).sort((a, b) => a - b);
  };
  // What only follows another model does not add its rows to a table that has them (#1340). A full
  // refresh writes the table again, so it can.
  const following = resources
    .filter((one) => !start.fullRefresh && !asked.includes(one.path) && !held.has(one.path))
    .map((one) => ({
      id: one.id,
      path: one.path,
      appends: (one.body as Partial<ModelBody>).writeMode === "append",
    }));
  const filled = following.some((one) => one.appends)
    ? await filledBefore(
        { db: trx, data: (await kernel.data.forTenant(workspace.tenant_id)).owner },
        start.workspaceId,
        following,
      )
    : new Set<string>();
  return {
    workspace,
    graph,
    asked,
    paths,
    resources,
    held,
    filled,
    range,
    sliceLeftOut,
    count,
    sliced,
    slicesFor,
  };
}

/** A pipeline run as it is read. */
type EarlierRun = Selectable<PipelineRunTable>;

/**
 * Whether a start asks for what an earlier pipeline run was asked for (#1216). What was sent is
 * compared, not what it came to: a model added to the pipeline since does not make a repeat another
 * request. A model is compared by its resource, so a renamed one is the same, and another at its
 * old path is not.
 */
async function askedTheSame(trx: Trx, earlier: EarlierRun, start: PipelineStart): Promise<boolean> {
  if (
    earlier.pipeline !== (start.pipeline ?? null) ||
    earlier.downstream !== (start.downstream ?? false) ||
    earlier.upstream !== (start.upstream ?? false) ||
    earlier.full_refresh !== (start.fullRefresh ?? false) ||
    !sameRange(earlier, start.range)
  ) {
    return false;
  }
  // A pipeline's models are what its folder held then, not what was sent.
  const pairs: [ran: string[], sent: string[]][] = [
    [earlier.to_models, start.to ?? []],
    ...(start.pipeline === undefined
      ? [[earlier.models, start.models] as [string[], string[]]]
      : []),
  ];
  const ran = pairs.flatMap(([paths]) => paths);
  const sent = pairs.flatMap(([, paths]) => paths);
  if (ran.length === 0 || sent.length === 0) return ran.length === sent.length;
  const then = await trx
    .selectFrom("model_run")
    .select(["model_path as path", "resource_id as id"])
    .distinct()
    .where("pipeline_run_id", "=", earlier.id)
    .where("model_path", "in", ran)
    .execute();
  const now = await trx
    .selectFrom("resource")
    .select(["path", "id"])
    .where("workspace_id", "=", start.workspaceId)
    .where("kind", "=", MODEL_KIND)
    .where("path", "in", sent)
    .execute();
  const idThen = new Map(then.map((one) => [one.path, one.id]));
  const idNow = new Map(now.map((one) => [one.path, one.id]));
  const same = (one: string, other: string) => {
    const [a, b] = [idThen.get(one), idNow.get(other)];
    return a && b ? a === b : one === other;
  };
  return pairs.every(
    ([one, other]) =>
      one.every((path) => other.some((sentPath) => same(path, sentPath))) &&
      other.every((sentPath) => one.some((path) => same(path, sentPath))),
  );
}

/** A backfill's range as it was sent, and the slice it has when it says none. */
type AskedRange = StartRange & { sliceLeftOut: SliceGrain };

/** Whether a start's range is the one an earlier pipeline run was asked for. */
function sameRange(earlier: EarlierRun, sent: StartRange | undefined): boolean {
  const ran = rangeOf(earlier);
  if (!ran || !sent) return !ran && !sent;
  const asked = earlier.trigger_detail.askedRange as AskedRange | undefined;
  if (asked) {
    const slice = (range: StartRange) => range.slice ?? asked.sliceLeftOut;
    return asked.from === sent.from && asked.to === sent.to && slice(asked) === slice(sent);
  }
  // A run from before the range was kept as sent: one that its range, perhaps widened, covers.
  return ran.from <= sent.from && sent.to <= ran.to && (!sent.slice || sent.slice === ran.slice);
}

/** What a pipeline run was asked to run, in words. */
function startWords(run: EarlierRun): string {
  const range = (run.trigger_detail.askedRange as StartRange | undefined) ?? rangeOf(run);
  return [
    run.pipeline !== null
      ? `the pipeline "${run.pipeline}"`
      : `the model ${run.models.map((path) => `"${path}"`).join(", ")}`,
    ...(run.upstream ? ["with every model it reads"] : []),
    ...(run.downstream ? ["with every model that reads it"] : []),
    ...(run.to_models.length > 0
      ? [`up to ${run.to_models.map((path) => `"${path}"`).join(", ")}`]
      : []),
    ...(range
      ? [`from ${range.from} to ${range.to}${range.slice ? ` by ${range.slice}` : ""}`]
      : []),
    ...(run.full_refresh ? ["as a full refresh"] : []),
  ].join(", ");
}

/**
 * Starts a pipeline run in the caller's transaction. Its model runs wait until `advancePipelineRun`
 * is called once the transaction commits. A start that is automatic (a schedule, inputs changed)
 * is skipped, and nothing is made, when a model it asks for already has a run that has not
 * started: that run reads the newest rows anyway (decision 0014 §4). A slice of a backfill does
 * not: it reads its own days, so the start waits behind it.
 */
export async function startPipelineRun(
  kernel: Kernel,
  trx: Trx,
  start: PipelineStart,
): Promise<{ id: string; existing?: boolean } | { skipped: "overlap" }> {
  if (start.idempotencyKey) {
    await holdKey(trx, start.workspaceId, start.idempotencyKey);
    const found = await trx
      .selectFrom("pipeline_run")
      .selectAll()
      .where("workspace_id", "=", start.workspaceId)
      .where("idempotency_key", "=", start.idempotencyKey)
      .executeTakeFirst();
    if (found) {
      // A trigger's key names the trigger and its time, which start one thing.
      if (start.from !== "trigger" && !(await askedTheSame(trx, found, start))) {
        throw conflict(
          `This idempotency key already started another pipeline run in this workspace: ${startWords(found)} (run ${found.id}). Nothing was started. To start this one, send a new key.`,
        );
      }
      return { id: found.id, existing: true };
    }
  }
  const automatic = start.trigger.type === "schedule" || start.trigger.type === "inputs";
  if (automatic && start.models.length > 0) {
    const asked = await trx
      .selectFrom("resource")
      .select("id")
      .where("workspace_id", "=", start.workspaceId)
      .where("kind", "=", MODEL_KIND)
      .where("path", "in", start.models)
      .execute();
    const ids = asked.map((one) => one.id);
    const waiting = await wholeRunsOf(trx, ids, ["waiting", "queued"]);
    if (waiting.size > 0) return { skipped: "overlap" };
  }
  const {
    workspace,
    graph,
    asked,
    paths,
    resources,
    held,
    filled,
    range,
    sliceLeftOut,
    slicesFor,
  } = await planPipelineRun(kernel, trx, start);
  const id = newId();
  // A run of a whole pipeline keeps the title its folder had when it started (#812): its title
  // does not change when the folder or its title is renamed later, as its path does not.
  const pipelineTitle =
    start.pipeline !== undefined
      ? ((await folderTitles(trx, start.workspaceId)).get(start.pipeline) ?? null)
      : null;
  await trx
    .insertInto("pipeline_run")
    .values({
      id,
      tenant_id: workspace.tenant_id,
      workspace_id: start.workspaceId,
      bundle_id: workspace.active_bundle_id,
      status: "running",
      model_path: asked[0] as string,
      models: asked,
      downstream: start.downstream ?? false,
      to_models: start.to ?? [],
      upstream: start.upstream ?? false,
      pipeline: start.pipeline ?? null,
      trigger_type: start.trigger.type,
      trigger_detail: JSON.stringify({
        ...(start.trigger.detail ?? {}),
        ...(pipelineTitle ? { pipelineTitle } : {}),
        // The range as it was sent, for a repeat: the columns have it as it runs, widened.
        ...(start.idempotencyKey && start.range
          ? { askedRange: { ...start.range, sliceLeftOut } }
          : {}),
      }),
      started_by_type: start.startedBy.type,
      started_by_id: start.startedBy.id,
      started_from: start.from,
      idempotency_key: start.idempotencyKey ?? null,
      retry_of: start.retryOf ?? null,
      tags: start.tags ?? [],
      full_refresh: start.fullRefresh ?? false,
      range_from: range?.from ?? null,
      range_to: range?.to ?? null,
      slice: range?.slice ?? null,
      trace_id: null,
    })
    .execute();
  // Each model's runs, by slice: a model run whole has one, under `null`.
  const ids = new Map(
    paths.map((path) => [path, new Map(slicesFor(path).map((slice) => [slice, newId()]))]),
  );
  const rows = [];
  const inRun = new Set(paths);
  let position = 0;
  // A backfill's slices of a model are listed together, in the graph's order: each after the
  // runs it waits for, so that a block passes on in one pass.
  for (const path of paths) {
    const resource = resources.find((one) => one.path === path);
    if (!resource) throw notFound(`The model "${path}"`);
    const mine = ids.get(path) as Map<number | null, string>;
    const reads = graph.edges
      .filter((edge) => edge.to === path && ids.has(edge.from))
      .map((edge) => ids.get(edge.from) as Map<number | null, string>)
      .filter((runs) => runs.size > 0);
    const paused = held.has(path);
    // What reads an extract whose source is not set up here, outside this run, is not run on
    // rows it never had (#574). An extract in this run fails, and blocks what reads it.
    const full = filled.has(resource.id);
    const unset = paused || full ? undefined : unsetSourceAbove(graph, path, inRun);
    const stopped = paused
      ? {
          code: "paused",
          message: "It is paused, so it was not run. The models after it ran on the rows it had.",
        }
      : full
        ? {
            code: "table_has_rows",
            message: TABLE_HAS_ROWS,
          }
        : unset
          ? { code: "blocked", message: unsetSourceBlock(unset) }
          : undefined;
    let previous: string | undefined;
    for (const [slice, runId] of mine) {
      // A slice waits for the same slice of each sliced model it reads, when this run makes it,
      // and for its own slice before. A model run whole waits for the last run of each it reads:
      // a backfill's slices run one after another, so the last ends after the rest.
      const after = reads.flatMap((runs) => {
        const same = slice === null ? undefined : runs.get(slice);
        if (same) return [same];
        if (slice !== null && !runs.has(null)) return [];
        return [[...runs.values()].at(-1) as string];
      });
      if (previous) after.push(previous);
      previous = runId;
      // A full refresh writes as a replace of the whole table (decision 0019 §5), but a
      // history's writes as history, keeping every version (decision 0020 §11).
      const mode: ModelWriteMode =
        start.fullRefresh && (resource.body as unknown as ModelBody).writeMode !== "history"
          ? "replace"
          : ((resource.body as unknown as ModelBody).writeMode ?? "replace");
      rows.push({
        id: runId,
        tenant_id: workspace.tenant_id,
        workspace_id: start.workspaceId,
        pipeline_run_id: id,
        resource_id: resource.id,
        model_path: path,
        model_key: resource.key,
        table_path: path,
        position: position++,
        slice,
        status:
          paused || full
            ? ("skipped" as const)
            : unset
              ? ("blocked" as const)
              : ("waiting" as const),
        after,
        job_id: null,
        waiting_for: null,
        write_mode: mode,
        // How it reads and writes, as the model says now (#625): its page says what it did.
        reads: JSON.stringify(runReadsOf(resource.body as unknown as ModelBody, mode)),
        statement: null,
        started_at: null,
        finished_at: stopped ? new Date() : null,
        ...(stopped ? { error: JSON.stringify(stopped) } : {}),
      });
    }
  }
  // In batches: a year's backfill by day of a few models is a thousand rows or more.
  for (let at = 0; at < rows.length; at += 500) {
    await trx
      .insertInto("model_run")
      .values(rows.slice(at, at + 500))
      .execute();
  }
  return { id };
}

/**
 * Starts a pipeline run and moves it on: the start for a route or the CLI. `existing` when the
 * request's key had started it before.
 */
export async function runModels(kernel: Kernel, start: PipelineStart) {
  const made = await kernel.db.transaction().execute((trx) => startPipelineRun(kernel, trx, start));
  if ("skipped" in made) throw conflict("A run of the model is already waiting to start.");
  await advancePipelineRun(kernel, made.id);
  return { id: made.id, existing: made.existing ?? false };
}

/** What a check of a start says it would run (#530): the plan, with nothing made. */
export interface PipelinePlan {
  /** A backfill's range as it would run: a partitioned model's widened to whole partitions. */
  range: BackfillRange | null;
  /** How many slices the range is cut into; 0 for a run that is not a backfill. */
  slices: number;
  /** The most slices one backfill may have (`BACKFILL_SLICES_MOST`). */
  most: number;
  /** The model runs it would make, every slice counted: by `whatRuns`, so no paused model. */
  modelRuns: number;
  /**
   * A backfill in words, as the assistant's card says it (`backfillWords`, #531): the console's
   * dialog says the same (POLISH-002). Null for a run that is not a backfill.
   */
  words: string | null;
  /** Each model it runs, in the order they run. */
  models: {
    path: string;
    /** How many of its slices run; null for a model that runs once, whole. */
    slices: number | null;
    /**
     * The pipeline it is in: its folder, empty at the top. A run of a pipeline runs its
     * sub-pipelines' models too (decision 0031 §7), so the console groups them by it.
     */
    pipeline: string;
    /** A pause holds it, so it would be skipped. */
    paused: boolean;
    /**
     * The pause that holds it: its own path, or the folder above it that is paused, as
     * `pausedByFolder` says it. Null when no pause holds it.
     */
    heldBy: string | null;
    /** Why the run leaves it out, for a reason other than a pause (#1340). Null when it runs. */
    skips: string | null;
    /**
     * What a run of it now would read, which is what it rewrites (#673): the bounds of `by`, from
     * its table's highest value less the lookback (a partitioned model's widened to whole
     * partitions), to now, written as Postgres writes the column's type, as the run then records
     * them. `to` is null for an integer, and for an extract, read to its snapshot's highest value.
     * Null for a model that reads every row, and for a backfill's slices, which `range` says.
     */
    window: { by: string; from: string; to: string | null } | null;
    /** It reads every row and replaces its table whole: a replace with no window. */
    whole: boolean;
    /**
     * A run of it that is queued or running now, in another pipeline run: one run of a model runs
     * at a time (decision 0014 §4), so this one would wait for it.
     */
    running: { pipelineRunId: string; since: Date } | null;
    /**
     * The rows its last comparable run wrote, as a guide: its last slice of the same grain when a
     * backfill cut it so before, or else its last run that succeeded. Null when it has none.
     */
    last: {
      written: number;
      given: number;
      slice: { from: string; to: string } | null;
      grain: SliceGrain | null;
      finishedAt: Date | null;
    } | null;
  }[];
  /** A model asked for, or of the pipeline, has a run queued or running now: `runningRun` is it. */
  running: boolean;
  /** The pipeline run of the first model asked for that is queued or running now. */
  runningRun: { id: string; since: Date } | null;
}

/**
 * A start checked as `runModels` would check it, refused in the same words, and answered with what
 * it would run, with nothing made: the console's backfill dialog says it before it starts (#530).
 */
export async function checkPipelineRun(
  kernel: Kernel,
  start: PipelineStart,
): Promise<PipelinePlan> {
  return await kernel.db.transaction().execute(async (trx) => {
    const { workspace, asked, paths, resources, held, filled, range, count, sliced, slicesFor } =
      await planPipelineRun(kernel, trx, start);
    const store = await kernel.data.forTenant(workspace.tenant_id);
    const busy = await trx
      .selectFrom("model_run")
      .innerJoin("pipeline_run", "pipeline_run.id", "model_run.pipeline_run_id")
      .select([
        "model_run.resource_id",
        "model_run.pipeline_run_id",
        "model_run.started_at",
        "pipeline_run.created_at",
      ])
      .where(
        "model_run.resource_id",
        "in",
        resources.map((one) => one.id),
      )
      .where("model_run.status", "in", ["queued", "running"])
      .orderBy("model_run.id")
      .execute();
    const models: PipelinePlan["models"] = [];
    for (const path of paths) {
      const mine = sliced.has(path);
      const resource = resources.find((one) => one.path === path);
      const body = resource?.body as unknown as ModelBody | undefined;
      const declared = body?.writeMode ?? "replace";
      const mode = start.fullRefresh && declared !== "history" ? "replace" : declared;
      // By the code a run reads its window with; a backfill's slices are its range's.
      const window =
        resource && !mine
          ? ((await plannedWindow(
              kernel,
              store,
              { workspace_id: start.workspaceId, model_path: path, resource_id: resource.id },
              start.fullRefresh === true,
            )) ?? null)
          : null;
      const other = resource && busy.find((one) => one.resource_id === resource.id);
      const ran = trx
        .selectFrom("model_run")
        .innerJoin("pipeline_run", "pipeline_run.id", "model_run.pipeline_run_id")
        .select([
          "model_run.rows_given",
          "model_run.rows_inserted",
          "model_run.rows_updated",
          "model_run.rows_deleted",
          "model_run.slice",
          "model_run.finished_at",
          "pipeline_run.range_from",
          "pipeline_run.range_to",
          "pipeline_run.slice as grain",
        ])
        .where("model_run.resource_id", "=", resource?.id ?? null)
        .where("model_run.status", "=", "succeeded")
        .orderBy("model_run.finished_at", "desc")
        .limit(1);
      const found =
        (mine && range
          ? await ran
              .where("model_run.slice", "is not", null)
              .where("pipeline_run.slice", "=", range.slice)
              .executeTakeFirst()
          : undefined) ?? (await ran.executeTakeFirst());
      const before = found ? rangeOf({ ...found, slice: found.grain }) : undefined;
      const slice =
        found && before && found.slice !== null ? slicesOf(before)[found.slice] : undefined;
      models.push({
        path,
        slices: mine ? slicesFor(path).length : null,
        pipeline: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
        paused: held.has(path),
        heldBy: held.get(path) ?? null,
        skips: resource && filled.has(resource.id) ? TABLE_HAS_ROWS : null,
        window,
        whole: !mine && window === null && mode === "replace",
        running: other
          ? {
              pipelineRunId: other.pipeline_run_id as string,
              since: other.started_at ?? other.created_at,
            }
          : null,
        last: found
          ? {
              written:
                Number(found.rows_inserted ?? 0) +
                Number(found.rows_updated ?? 0) +
                Number(found.rows_deleted ?? 0),
              given: Number(found.rows_given ?? 0),
              slice: slice ? { from: slice.from, to: lastOf(slice) } : null,
              grain: slice ? (found.grain ?? null) : null,
              finishedAt: found.finished_at,
            }
          : null,
      });
    }
    const runningOf = models.find((one) => asked.includes(one.path) && one.running);
    return {
      range: range ?? null,
      slices: count,
      most: kernel.config.limits.backfillSlicesMost,
      words: range
        ? backfillWords(start.pipeline ?? (asked[0] as string), range, {
            slices: slicesOf(range, count),
            order: paths,
            sliced: paths.filter((path) => sliced.has(path)),
            ...notRunOf({ paths, held, resources, filled }),
            ...(start.pipeline !== undefined ? { pipeline: true } : {}),
          })
        : null,
      modelRuns: whatRuns(models).runs,
      models,
      running: runningOf !== undefined,
      runningRun: runningOf?.running
        ? { id: runningOf.running.pipelineRunId, since: runningOf.running.since }
        : null,
    };
  });
}

/** A slice's last day, included: the day before its `to`. */
const lastOf = (slice: { to: string }) =>
  new Date(new Date(`${slice.to}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);

/** How many model runs a workspace runs at once (decision 0014 §4). */
export async function runsAtOnce(kernel: Kernel, trx: Trx, workspaceId: string): Promise<number> {
  const found = await trx
    .selectFrom("workspace")
    .select("model_runs_at_once")
    .where("id", "=", workspaceId)
    .executeTakeFirst();
  return found?.model_runs_at_once ?? kernel.config.limits.modelRunsAtOnce;
}

/**
 * Moves a pipeline run on: blocks what reads a model that did not succeed, puts on the queue
 * what is ready (unless another run of the same model is queued or running: it waits behind it),
 * and ends the pipeline run once nothing is waiting, queued or running. Safe to call at any time,
 * from any replica.
 */
export async function advancePipelineRun(kernel: Kernel, id: string): Promise<void> {
  const ended = await kernel.db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`vx_pipeline:${id}`}, 0))`.execute(
      trx,
    );
    const run = await trx
      .selectFrom("pipeline_run")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst();
    if (!run || run.finished_at) return undefined;
    const models = await trx
      .selectFrom("model_run")
      .select(["id", "model_path", "slice", "status", "after", "error", "resource_id"])
      .where("pipeline_run_id", "=", id)
      .orderBy("position")
      .execute();
    const status = new Map(models.map((one) => [one.id, one.status]));
    const byId = new Map(models.map((one) => [one.id, one]));
    const range = rangeOf(run);
    const slices = range ? slicesOf(range) : [];
    if (run.status === "running") {
      const limit = await runsAtOnce(kernel, trx, run.workspace_id);
      // In the graph's order, so that a block passes on in one pass.
      for (const model of models) {
        if (model.status !== "waiting") continue;
        const blocker = model.after.find((one) =>
          BLOCKING.includes(status.get(one) as ModelRunStatus),
        );
        if (blocker) {
          const before = byId.get(blocker);
          // A slice after one of its own model that did not succeed waits for a retry: a model's
          // slices are written in order (decision 0019 §6).
          const message =
            before?.model_path === model.model_path && before.slice !== null
              ? `The slice before it, ${sliceWords(slices[before.slice])}, did not succeed, so it was not run. Its rows are as they were. A retry of what failed runs it.`
              : before?.slice !== null && before?.slice !== undefined
                ? `"${before.model_path}", which it reads, did not succeed for ${sliceWords(slices[before.slice])}, so it was not run. Its table keeps the rows it had.`
                : `"${before?.model_path}", which it reads, did not succeed, so it was not run. Its table keeps the rows it had.`;
          await trx
            .updateTable("model_run")
            .set({
              status: "blocked",
              finished_at: new Date(),
              error: JSON.stringify({ code: "blocked", message }),
            })
            .where("id", "=", model.id)
            .where("status", "=", "waiting")
            .execute();
          status.set(model.id, "blocked");
          continue;
        }
        const ready = model.after.every((one) =>
          ["succeeded", "skipped"].includes(status.get(one) as string),
        );
        if (!ready) continue;
        // One run of a model at a time (decision 0014 §4), whatever pipeline runs they are of. The
        // lock is tried, not waited for: two pipeline runs may take the same models in other orders.
        // The model is its resource: a run made before a rename and one made after are of one model.
        const locked = await sql<{ ok: boolean }>`
          select pg_try_advisory_xact_lock(hashtextextended(${`vx_model_queue:${model.resource_id}`}, 0)) as ok
        `.execute(trx);
        if (!locked.rows[0]?.ok) continue;
        const other = await trx
          .selectFrom("model_run")
          .select("id")
          .where("resource_id", "=", model.resource_id)
          .where("status", "in", ["queued", "running"])
          .where("id", "<>", model.id)
          .orderBy("id")
          .executeTakeFirst();
        if (other) {
          await trx
            .updateTable("model_run")
            .set({ waiting_for: other.id })
            .where("id", "=", model.id)
            .execute();
          continue;
        }
        // A code model's work goes to a worker of its pool, not to the `models` queue
        // (decision 0017 §4): its rows come back through landing, whose commit queues the write.
        const resource = model.resource_id
          ? await trx
              .selectFrom("resource")
              .select(["id", "version", "body"])
              .where("id", "=", model.resource_id)
              .executeTakeFirst()
          : undefined;
        if (resource && isCodeModel(resource.body)) {
          await queueCodeModelRun(kernel, trx, {
            pipelineRun: run,
            modelRun: model,
            resourceId: resource.id,
            version: resource.version,
            body: resource.body as unknown as ModelBody,
            limit,
          });
          status.set(model.id, "queued");
          continue;
        }
        const job = await kernel.queue.enqueue(
          MODELS_QUEUE,
          { modelRunId: model.id },
          { group: { id: run.workspace_id, limit }, timeoutSeconds: JOB_SECONDS },
          trx,
        );
        await trx
          .updateTable("model_run")
          .set({ status: "queued", job_id: job, waiting_for: null })
          .where("id", "=", model.id)
          .where("status", "=", "waiting")
          .execute();
        status.set(model.id, "queued");
      }
    }
    const going = [...status.values()].some((one) => !ENDED.includes(one));
    if (going) return undefined;
    const bad = models.filter((one) =>
      ["failed", "tests_failed", "blocked"].includes(status.get(one.id) as string),
    );
    // A cancel that came as the last rows were being saved stopped nothing: the run says what is
    // true of its tables, and why it is not Canceled.
    const late =
      run.status === "cancelled" &&
      models.every((one) => ["succeeded", "skipped"].includes(status.get(one.id) as string));
    const final: PipelineRunStatus =
      run.status === "cancelled" && !late ? "cancelled" : bad.length > 0 ? "failed" : "succeeded";
    const first = bad.find((one) => status.get(one.id) !== "blocked") ?? bad[0];
    const error =
      final === "failed" && first
        ? `${bad.length === 1 ? "" : `${bad.length} ${range ? "model runs" : "models"} did not succeed. `}"${first.model_path}"${
            first.slice !== null ? `, ${sliceWords(slices[first.slice])}` : ""
          }: ${first.error?.message ?? "it did not succeed."}`
        : late
          ? "The cancel came too late: the rows were already being saved. The run finished, and its rows were kept."
          : null;
    const finished = await trx
      .updateTable("pipeline_run")
      .set({
        status: final,
        finished_at: new Date(),
        ...(error ? { error: JSON.stringify({ message: error }) } : {}),
        // An alert it has is of when it went on. Its failure is told of by itself, and is owed until then.
        ...(final === "failed" ? { alert: null } : {}),
      })
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirstOrThrow();
    return finished;
  });
  if (ended?.status === "failed") {
    const { alertPipelineFailure } = await import("./execution/alerts.js");
    await alertPipelineFailure(kernel, ended).catch((error) =>
      kernel.log.error({ err: error, pipelineRun: id }, "failure alert could not be sent"),
    );
  }
}

/**
 * Moves on the pipeline runs a model run's end lets go on: its own, and those with a run of the
 * same model waiting behind it.
 */
export async function afterModelRun(
  kernel: Kernel,
  run: { id: string; pipeline_run_id: string | null },
) {
  const behind = await kernel.db
    .selectFrom("model_run")
    .select("pipeline_run_id")
    .where("waiting_for", "=", run.id)
    .where("status", "=", "waiting")
    .execute();
  const ids = new Set(
    [run.pipeline_run_id, ...behind.map((one) => one.pipeline_run_id)].filter(
      (one): one is string => !!one,
    ),
  );
  for (const one of ids) await advancePipelineRun(kernel, one);
}

/**
 * Cancels a pipeline run: its model runs that wait or are queued now, and the statement of one
 * that is running, whose transaction then rolls back. Returns false for one that had ended.
 */
export async function cancelPipelineRun(
  kernel: Kernel,
  id: string,
  /** Runs the change in a transaction: a route's writes its audit entry with it. */
  write: <T>(change: (trx: Trx) => Promise<T>) => Promise<T> = (change) =>
    kernel.db.transaction().execute(change),
): Promise<boolean> {
  const running = await write(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`vx_pipeline:${id}`}, 0))`.execute(
      trx,
    );
    const run = await trx
      .updateTable("pipeline_run")
      .set({ status: "cancelled" })
      .where("id", "=", id)
      .where("status", "=", "running")
      .returning(["tenant_id"])
      .executeTakeFirst();
    if (!run) return undefined;
    const stopped = await trx
      .updateTable("model_run")
      .set({
        status: "cancelled",
        finished_at: new Date(),
        error: JSON.stringify({
          code: "cancelled",
          message: "The run was canceled before it started.",
        }),
      })
      .where("pipeline_run_id", "=", id)
      .where("status", "in", ["waiting", "queued"])
      .returning(["id", "job_id", "run_id"])
      .execute();
    for (const one of stopped) {
      if (one.job_id) await kernel.queue.cancel(MODELS_QUEUE, one.job_id, trx);
    }
    // A code model whose code is on a worker, and has not committed its rows: the worker's run
    // is canceled as any run is (the worker ends the process), and its session dropped below.
    const coding = await trx
      .updateTable("model_run")
      .set({
        status: "cancelled",
        finished_at: new Date(),
        error: JSON.stringify({
          code: "cancelled",
          message: "The run was canceled while its code was running. Nothing was written.",
        }),
      })
      .where("pipeline_run_id", "=", id)
      .where("status", "=", "running")
      .where("backend_pid", "is", null)
      .where("run_id", "is not", null)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("landing_session as s")
              .select("s.id")
              .whereRef("s.model_run_id", "=", "model_run.id")
              .where("s.status", "in", ["committed", "writing", "written"]),
          ),
        ),
      )
      .returning(["id", "run_id"])
      .execute();
    const workRuns = [...stopped, ...coding]
      .map((one) => one.run_id)
      .filter((one): one is string => !!one);
    for (const runId of workRuns) {
      const work = await trx
        .selectFrom("run")
        .select(["status", "workspace_id"])
        .where("id", "=", runId)
        .executeTakeFirst();
      if (work && (work.status === "queued" || work.status === "running")) {
        await cancelRun(kernel, trx, work.workspace_id, runId);
      }
    }
    if (coding.length > 0) {
      await trx
        .updateTable("landing_session")
        .set({
          status: "dropped",
          ended_at: new Date(),
          error: JSON.stringify({
            code: "cancelled",
            message: "The run was canceled while its rows were landing. Nothing was written.",
          }),
        })
        .where(
          "model_run_id",
          "in",
          coding.map((one) => one.id),
        )
        .where("status", "=", "open")
        .execute();
    }
    // A run whose rows a worker is landing, or whose landed rows wait for their write: its write
    // has not started, so nothing of it is in the table. Its session is dropped, and the
    // worker's next chunk is refused (decision 0016 §1).
    const landing = await trx
      .updateTable("model_run")
      .set({
        status: "cancelled",
        finished_at: new Date(),
        error: JSON.stringify({
          code: "cancelled",
          message: "The run was canceled while its rows were landing. Nothing was written.",
        }),
      })
      .where("pipeline_run_id", "=", id)
      .where("status", "=", "running")
      .where("backend_pid", "is", null)
      // Not one whose write may have been kept: it is asked about below.
      .where(sql<boolean>`${isAsking} is not true`)
      .where(({ exists, selectFrom }) =>
        exists(
          selectFrom("landing_session as s")
            .select("s.id")
            .whereRef("s.model_run_id", "=", "model_run.id")
            .where("s.status", "in", ["open", "committed"]),
        ),
      )
      .returning(["id"])
      .execute();
    if (landing.length > 0) {
      const sessions = await trx
        .updateTable("landing_session")
        .set({
          status: "dropped",
          ended_at: new Date(),
          error: JSON.stringify({
            code: "cancelled",
            message: "The run was canceled while its rows were landing. Nothing was written.",
          }),
        })
        .where(
          "model_run_id",
          "in",
          landing.map((one) => one.id),
        )
        .where("status", "in", ["open", "committed"])
        .returning(["job_id"])
        .execute();
      for (const one of sessions) {
        if (one.job_id) await kernel.queue.cancel(MODELS_QUEUE, one.job_id, trx);
      }
    }
    // An extract's read asked of a worker is taken back: one queued is never taken, and one
    // running is told it is over at its next heartbeat or chunk.
    const asked = [...stopped, ...landing].map((one) => one.id);
    if (asked.length > 0) {
      await trx
        .updateTable("task")
        .set({
          status: "failed",
          finished_at: new Date(),
          error: JSON.stringify({ message: "The model run was canceled." }),
        })
        .where("kind", "=", "extract")
        .where("subject", "in", asked)
        .where("status", "in", ["queued", "running"])
        .execute();
    }
    const going = await trx
      .selectFrom("model_run")
      .select(["id", "backend_pid", isAsking.as("asked")])
      .where("pipeline_run_id", "=", id)
      .where("status", "=", "running")
      .execute();
    return {
      tenantId: run.tenant_id,
      asked: going.filter((one) => one.asked).map((one) => one.id),
      pids: going.map((one) => one.backend_pid),
      canceled: takeCanceled(trx),
    };
  });
  if (!running) return false;
  // The workers' runs canceled with it: each's landing is settled once the cancel has committed.
  await announceCanceled(kernel, running.canceled);
  // One whose database has not said if it kept the rows ends now: as the database says, or, when it
  // gives no answer this time either, as not known. A person need not wait.
  await endCanceledAsking(kernel, running.tenantId, id, running.asked);
  if (running.pids.some((pid) => pid !== null)) {
    const store = await kernel.data.forTenant(running.tenantId);
    for (const pid of running.pids) {
      if (pid === null) continue;
      // The model connections sign in as the data role: only one of them is cancelled.
      await sql`select pg_cancel_backend(pid) from pg_stat_activity
        where pid = ${pid} and application_name = 'volvel-models'`
        .execute(store.owner)
        .catch((error) => kernel.log.warn({ err: error }, "a model run could not be canceled"));
    }
  }
  await advancePipelineRun(kernel, id);
  return true;
}

/**
 * What a retry runs again (#406). Nothing is copied from the run it retries, as a flow's retry
 * copies its steps: each model reads its inputs again (decision 0014). A backfill's retry keeps its
 * range and slice (decision 0019 §8).
 *
 * - Nothing chosen: the models asked for, as they were asked, over the whole range.
 * - `only: "failed"`: the model runs of the run that did not succeed: failed, tests failed,
 *   blocked or canceled, with their slices. One that a pause skipped is left to its pause.
 * - `model`: one model of the run, alone, or with `downstream` every model of the run that reads
 *   it, directly or not. Only the run's models: a run that went to chosen models stays within them.
 *   With `slice`, that slice of the model alone, and with `downstream` the same slice of the
 *   models that read it, and those that run whole after it.
 */
export interface RetryChoice {
  only?: "failed" | undefined;
  model?: string | undefined;
  downstream?: boolean | undefined;
  slice?: number | undefined;
}

/** A model run that a retry looks at. */
interface RanModel {
  model_path: string;
  resource_id: string | null;
}

/**
 * Where the models of an ended run are now. A run keeps the paths its models had, and a rename
 * leaves them as history, so a retry finds each model by its resource (#1174): another model can be
 * at the old path today, and it is not the one that ran.
 */
async function whereNow(db: Db, ran: readonly RanModel[]) {
  const ids = [...new Set(ran.flatMap((one) => (one.resource_id ? [one.resource_id] : [])))];
  const found =
    ids.length === 0
      ? []
      : await db.selectFrom("resource").select(["id", "path"]).where("id", "in", ids).execute();
  const now = new Map(found.map((one) => [one.id, one.path]));
  /** The path of a model of the run today, from the path it ran under. */
  const pathOf = (path: string): string => {
    const one = ran.find((run) => run.model_path === path);
    if (!one?.resource_id) return path;
    const is = now.get(one.resource_id);
    if (is === undefined) {
      throw conflict(
        `The model "${path}" of this pipeline run was deleted, so the run cannot be retried with it. Start a new run of the models that you need.`,
      );
    }
    return is;
  };
  /** The path a model ran under, from that path or, when no model ran under it, from today's. */
  const ranAs = (path: string): string | undefined =>
    (
      ran.find((one) => one.model_path === path) ??
      ran.find((one) => one.resource_id !== null && now.get(one.resource_id) === path)
    )?.model_path;
  /** A pipeline's folder today: where all of its models that ran and still exist moved together. */
  const folderOf = (folder: string): string => {
    const moved = new Set(
      ran.flatMap((one) => {
        const is = one.resource_id ? now.get(one.resource_id) : undefined;
        if (is === undefined || !one.model_path.startsWith(`${folder}/`)) return [];
        const rest = one.model_path.slice(folder.length);
        return [is.endsWith(rest) ? is.slice(0, -rest.length) : folder];
      }),
    );
    const [only] = moved;
    return moved.size === 1 && only ? only : folder;
  };
  /** The models that ran in the pipeline and are outside `folder` today: a run of it leaves them out. */
  const outside = (folder: string): string[] => [
    ...new Set(
      ran.flatMap((one) => {
        const is = one.resource_id ? now.get(one.resource_id) : undefined;
        return is === undefined || is.startsWith(`${folder}/`) ? [] : [is];
      }),
    ),
  ];
  return { pathOf, ranAs, folderOf, outside };
}

/** The model runs' statuses a retry of what failed runs again. */
const RETRIED: readonly ModelRunStatus[] = ["failed", "tests_failed", "blocked", "cancelled"];

export async function retryPipelineRun(
  kernel: Kernel,
  id: string,
  by: { startedBy: { type: string; id: string | null }; from: StartedFrom },
  choice: RetryChoice = {},
): Promise<string> {
  const run = await kernel.db
    .selectFrom("pipeline_run")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  if (!run) throw notFound("The pipeline run");
  if (run.status === "running") throw conflict("The pipeline run has not ended yet.");
  if (choice.only && choice.model) {
    throw badRequest("A retry runs what failed, or one model of the run, not both.");
  }
  if (choice.slice !== undefined && !choice.model) {
    throw badRequest("A retry of one slice names its model too.");
  }
  const models = await kernel.db
    .selectFrom("model_run")
    .select(["id", "model_path", "resource_id", "slice", "status", "after"])
    .where("pipeline_run_id", "=", id)
    .orderBy("position")
    .execute();
  const { pathOf, ranAs, folderOf, outside } = await whereNow(kernel.db, models);
  const range = rangeOf(run);
  if (!choice.only && !choice.model) {
    const folder = run.pipeline === null ? undefined : folderOf(run.pipeline);
    const movedOut = folder === undefined || run.downstream ? [] : outside(folder);
    const whole = await runModels(kernel, {
      workspaceId: run.workspace_id,
      // A pipeline's run, again, runs the models in its folder now (#673).
      models: run.pipeline !== null ? [] : run.models.map(pathOf),
      downstream: run.downstream,
      to: run.to_models.map(pathOf),
      upstream: run.upstream,
      ...(folder === undefined ? {} : { pipeline: folder }),
      trigger: {
        type: "retry",
        detail: { retryOf: run.id, ...(movedOut.length > 0 ? { movedOut } : {}) },
      },
      retryOf: run.id,
      tags: run.tags,
      fullRefresh: run.full_refresh,
      range,
      ...by,
    });
    return whole.id;
  }
  let picked: typeof models;
  const asked = choice.model === undefined ? undefined : ranAs(choice.model);
  if (choice.only === "failed") {
    picked = models.filter((one) => RETRIED.includes(one.status));
    if (picked.length === 0) {
      throw conflict("Every model of the run succeeded or was paused: none failed.");
    }
  } else {
    const roots = models.filter(
      (one) =>
        one.model_path === asked && (choice.slice === undefined || one.slice === choice.slice),
    );
    if (roots.length === 0) {
      throw notFound(
        choice.slice === undefined
          ? `The model "${choice.model}" in this pipeline run`
          : `Slice ${choice.slice} of the model "${choice.model}" in this pipeline run`,
      );
    }
    const ids = new Set(roots.map((one) => one.id));
    if (choice.downstream) {
      // In the order of the run, each after what it waits for: one pass finds every reader. For
      // one slice, the same slice of the models that read it, not the slices after it; and a model
      // run whole, which waits for the last slice of what it reads, runs again for any of them.
      const ranUnder = new Map(models.map((one) => [one.id, one.model_path]));
      const paths = new Set(roots.map((one) => one.model_path));
      for (const one of models) {
        if (choice.slice !== undefined && one.slice !== null && one.slice !== choice.slice) {
          continue;
        }
        const reads =
          one.slice === null
            ? one.after.some((read) => paths.has(ranUnder.get(read) as string))
            : one.after.some((read) => ids.has(read));
        if (reads && !ids.has(one.id)) {
          ids.add(one.id);
          paths.add(one.model_path);
        }
      }
    }
    picked = models.filter((one) => ids.has(one.id));
  }
  const chosen = [...new Set(picked.map((one) => pathOf(one.model_path)))];
  // The slices of each model to run again; a model that ran whole is not named, and runs whole.
  const slices: Record<string, number[]> = {};
  for (const one of picked) {
    if (one.slice === null) continue;
    const path = pathOf(one.model_path);
    slices[path] = [...(slices[path] ?? []), one.slice];
  }
  const part = await runModels(kernel, {
    workspaceId: run.workspace_id,
    models: chosen,
    trigger: {
      type: "retry",
      detail: {
        retryOf: run.id,
        ...(choice.only ? { only: choice.only } : {}),
        ...(asked ? { model: pathOf(asked), downstream: Boolean(choice.downstream) } : {}),
        ...(choice.slice !== undefined ? { slice: choice.slice } : {}),
      },
    },
    retryOf: run.id,
    tags: run.tags,
    // A retry reads as the run it retries did (decision 0019 §8).
    fullRefresh: run.full_refresh,
    ...(range ? { range, slices } : {}),
    ...by,
  });
  return part.id;
}

/** The model runs this process is running, for its limit (decision 0014 §4). */
const running = new WeakMap<Kernel, Set<Promise<void>>>();

/**
 * The background step `models`: claims the queue's jobs while this replica has room, starts each
 * without waiting for it, and returns (decision 0014 §3). Then moves on the pipeline runs that
 * have nothing queued or running, which a run ended elsewhere, or a crash, may have left.
 */
export async function runModelJobs(kernel: Kernel): Promise<number> {
  let set = running.get(kernel);
  if (!set) {
    set = new Set();
    running.set(kernel, set);
  }
  const mine = set;
  let started = 0;
  while (mine.size < kernel.config.limits.modelRunsPerReplica) {
    const job = await kernel.queue.claim<{ modelRunId: string; session?: string }>(MODELS_QUEUE);
    if (!job) break;
    started += 1;
    const work: Promise<void> = runJob(kernel, job.id, job.data.modelRunId, job.data.session)
      .catch((error) => kernel.log.error({ err: error, job: job.id }, "a model job failed"))
      .finally(() => mine.delete(work));
    mine.add(work);
  }
  const idle = await sql<{ id: string }>`
    select p.id from pipeline_run p
    where p.finished_at is null and not exists (
      select 1 from model_run m where m.pipeline_run_id = p.id and m.status in ('queued', 'running')
    )
    order by p.id limit 50
  `.execute(kernel.db);
  for (const one of idle.rows) await advancePipelineRun(kernel, one.id);
  return started;
}

/** Waits for the model runs this process is running. For tests and a clean stop. */
export async function settleModelJobs(kernel: Kernel): Promise<void> {
  await Promise.allSettled([...(running.get(kernel) ?? [])]);
}

async function runJob(kernel: Kernel, jobId: string, modelRunId: string, session?: string) {
  if (!session) {
    // An extract's job asks a worker to read its source; its rows' write comes back as a job of
    // its own when they are landed (decision 0018 §1).
    const asked = await startExtract(kernel, modelRunId);
    if (asked) {
      await kernel.queue.complete(MODELS_QUEUE, jobId).catch(() => false);
      if (asked.ended) await afterModelRun(kernel, asked.ended);
      return;
    }
  }
  // The queue takes back a job it stops hearing of: a replica that dies loses its runs.
  const beat = setInterval(
    () => {
      kernel.queue
        .heartbeat(MODELS_QUEUE, jobId)
        .catch((error) => kernel.log.warn({ err: error }, "a model job's heartbeat failed"));
    },
    Math.max(1000, (kernel.queue.heartbeatSeconds * 1000) / 3),
  );
  beat.unref?.();
  let finished: Awaited<ReturnType<typeof runModel>>;
  try {
    // A landed run's write reads the rows its worker landed (decision 0016 §5).
    finished = await runModel(kernel, modelRunId, session ? { session } : undefined);
  } finally {
    clearInterval(beat);
  }
  if (finished.status === "running" && finished.error?.code === ASKING) {
    // The record keeps the question now, not the job: it is asked here, then by a step of its own.
    await kernel.queue.complete(MODELS_QUEUE, jobId).catch(() => false);
    await finishLostModelRun(kernel, modelRunId);
    return;
  }
  // The run's record says how it ended now: what the write left beside the table is not needed. A
  // job that found the run in another's hands leaves it: that write may need it still.
  if (ENDED.includes(finished.status)) await forgetWrite(kernel, finished).catch(() => undefined);
  await kernel.queue.complete(MODELS_QUEUE, jobId).catch(() => false);
  await refreshFreshness(kernel, modelRunId).catch(() => undefined);
  await afterModelRun(kernel, finished);
}

/**
 * Ends a model run whose rows were being landed, in the words of why (decision 0016): a session
 * that failed, an attempt that ended without committing. A run whose write has started is not
 * touched: the write ends it. Then moves its pipeline run on.
 */
export async function endLandedModelRun(
  kernel: Kernel,
  modelRunId: string,
  status: "failed" | "cancelled",
  error: { code: string; message: string },
): Promise<void> {
  const ended = await kernel.db
    .updateTable("model_run")
    .set({ status, finished_at: new Date(), error: JSON.stringify(error) })
    .where("id", "=", modelRunId)
    .where("status", "in", ["waiting", "queued", "running"])
    .where("backend_pid", "is", null)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("landing_session as s")
            .select("s.id")
            .whereRef("s.model_run_id", "=", "model_run.id")
            .where("s.status", "in", ["committed", "writing", "written"]),
        ),
      ),
    )
    .returning(["id", "pipeline_run_id"])
    .executeTakeFirst();
  if (ended) await afterModelRun(kernel, ended);
}

/** Which of a model run's records hold an open question, in SQL. */
const isAsking = sql<boolean>`error->>'code' = ${ASKING}`;

/**
 * Takes one job of the queue whose retries are used up. A model's run is marked in the transaction
 * that takes its job, so that a replica that stops right after leaves the question on the record,
 * where `askUnansweredModelRuns` finds it.
 */
export async function takeDeadJob<Data extends { modelRunId?: string }>(
  kernel: Kernel,
): Promise<{ data: Data } | null> {
  return kernel.db.transaction().execute(async (trx) => {
    const job = await kernel.queue.takeDead<Data>(trx);
    if (job?.data.modelRunId) {
      await trx
        .updateTable("model_run")
        .set({ backend_pid: null, error: JSON.stringify(asking("stopped")) })
        .where("id", "=", job.data.modelRunId)
        .where("status", "in", GOING)
        .where(sql<boolean>`${isAsking} is not true`)
        .execute();
    }
    return job;
  });
}

/** How long an answer is waited for: a connection that was dropped in silence gives none for hours. */
const ANSWER_MS = 10_000;

async function inTime<T>(until: number, ask: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error("The database gave no answer."), { code: "ETIMEDOUT" })),
      Math.max(until - Date.now(), 0),
    );
  });
  try {
    return await Promise.race([ask(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** How long a run waits before it asks again: twice as long after each ask with no answer. */
const ASK_AGAIN_MS = 5_000;
const ASK_AGAIN_MOST_MS = 5 * 60_000;

/**
 * Ends a model run whose commit was not answered, or whose replica stopped, as its own database
 * says: whether its write was kept is read beside the table (decision 0014 §3). With no answer it
 * is asked again later, unless its pipeline run was canceled: nobody waits for it then. Returns
 * whether the database was reached.
 */
export async function finishLostModelRun(
  kernel: Kernel,
  modelRunId: string,
  now = new Date(),
  until = Date.now() + ANSWER_MS,
): Promise<boolean> {
  const run = await kernel.db
    .selectFrom("model_run")
    .selectAll()
    .where("id", "=", modelRunId)
    .executeTakeFirst();
  if (!run || ENDED.includes(run.status)) return true;
  const open =
    run.error?.code === ASKING ? (run.error as unknown as Asking) : asking("stopped", now);
  let kept: boolean;
  try {
    kept = await inTime(until, async () =>
      writeKept(await kernel.data.forTenant(run.tenant_id), modelRunId),
    );
  } catch (error) {
    // Never guessed: a run said to have written nothing would be run again, and add its rows twice.
    kernel.log.warn({ err: error, modelRun: modelRunId }, "if a model run wrote is not known yet");
    if (!(await endAsked(kernel, run, (canceled) => (canceled ? NOT_KNOWN_END : undefined)))) {
      const wait = Math.min(ASK_AGAIN_MS * 2 ** open.asks, ASK_AGAIN_MOST_MS);
      const next = new Date(now.getTime() + wait).toISOString();
      // What another replica wrote meanwhile (that it was told of) is kept.
      const again = JSON.stringify({ ...open, asks: open.asks + 1, next });
      await kernel.db
        .updateTable("model_run")
        .set({
          backend_pid: null,
          error: sql`(case when ${isAsking} then error else '{}'::jsonb end) || ${again}::jsonb`,
        })
        .where("id", "=", modelRunId)
        .where("status", "in", GOING)
        .execute();
    }
    return !isDatabaseAway(error) && !(error instanceof HttpError);
  }
  const lost =
    open.why === "connection"
      ? { code: "interrupted", message: `${CONNECTION_LOST} Nothing was written. ${TRY_AGAIN}` }
      : {
          code: "lost",
          message:
            "The replica running it stopped, or stopped answering, before it ended. Nothing was written. Run it again.",
        };
  await endAsked(kernel, run, (canceled) =>
    kept
      ? {
          status: "succeeded",
          error: {
            code: "record_lost",
            message:
              "Its rows were written and kept, but Volvel lost its connection, or stopped, before it recorded how many.",
          },
        }
      : canceled
        ? // A person stopped it: it counts as tried, so that its trigger does not start it again.
          {
            status: "cancelled",
            error: { code: "cancelled", message: "The run was canceled. Nothing was written." },
          }
        : { status: "failed", error: lost },
  );
  return true;
}

interface AskedEnd {
  status: "succeeded" | "failed" | "cancelled";
  error: { code: string; message: string };
}
const NOT_KNOWN_END: AskedEnd = { status: "cancelled", error: NOT_KNOWN };

/**
 * Records how such a run ended, unless something ended it first, and moves on what waits for it.
 * Decided under the pipeline run's lock, which a cancel takes too: a run ends either before its
 * cancel or as one that was canceled. Returns whether it has ended.
 */
async function endAsked(
  kernel: Kernel,
  run: { id: string; tenant_id: string; pipeline_run_id: string | null },
  as: (canceled: boolean) => AskedEnd | undefined,
): Promise<boolean> {
  const ended = await kernel.db.transaction().execute(async (trx) => {
    if (run.pipeline_run_id) {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`vx_pipeline:${run.pipeline_run_id}`}, 0))`.execute(
        trx,
      );
    }
    const pipeline = run.pipeline_run_id
      ? await trx
          .selectFrom("pipeline_run")
          .select("status")
          .where("id", "=", run.pipeline_run_id)
          .executeTakeFirst()
      : undefined;
    const end = as(pipeline?.status === "cancelled");
    if (!end) return undefined;
    await trx
      .updateTable("model_run")
      .set({
        status: end.status,
        finished_at: new Date(),
        backend_pid: null,
        error: JSON.stringify(end.error),
      })
      .where("id", "=", run.id)
      .where("status", "in", GOING)
      .execute();
    return end;
  });
  if (!ended) return false;
  // Not known: the database is away, and is not waited for a second time.
  if (ended !== NOT_KNOWN_END) await forgetWrite(kernel, run).catch(() => undefined);
  await afterModelRun(kernel, run);
  return true;
}

/**
 * Ends the runs of one pipeline run that a person canceled while their database had not said if it
 * kept the rows: as it says now, or as not known when it gives no answer this time either. They are
 * all in one database, so one of them asks if it is there, and the rest then ask side by side, all
 * within the one wait: a person waits for the answer.
 */
async function endCanceledAsking(
  kernel: Kernel,
  tenantId: string,
  pipeline: string,
  ids: string[],
) {
  const until = Date.now() + ANSWER_MS;
  const [first, ...rest] = ids;
  if (!first) return;
  const there = await finishLostModelRun(kernel, first, new Date(), until);
  await Promise.all(
    rest.map((id) =>
      there
        ? finishLostModelRun(kernel, id, new Date(), until)
        : endAsked(
            kernel,
            { id, tenant_id: tenantId, pipeline_run_id: pipeline },
            () => NOT_KNOWN_END,
          ),
    ),
  );
}

/** Databases asked at once, and runs of one tenant looked at in a pass. */
const ASKED_AT_ONCE = 8;
const ASKED_PER_TENANT = 20;
/** After this long without an answer, people are told. */
const ASKING_ALERT_MS = 5 * 60_000;

/**
 * The background step `unanswered model runs`: asks again, for each run whose commit was not
 * answered, whether its rows are there. The record holds the question, so it outlives this process.
 * Databases are asked side by side, so that one that is away delays no other; the first of its
 * runs that finds it away speaks for the rest, which wait as long.
 */
export async function askUnansweredModelRuns(kernel: Kernel, now = new Date()): Promise<void> {
  const due = await sql<{ id: string; tenant_id: string }>`
    select id, tenant_id from (
      select id, tenant_id, row_number() over (partition by tenant_id order by error->>'next', id) as n
      from model_run
      where status = any(${GOING}::text[]) and ${isAsking}
        and (error->>'next')::timestamptz <= ${now}
    ) d where n <= ${ASKED_PER_TENANT} order by n, id limit 1000
  `.execute(kernel.db);
  const byDatabase = new Map<string | null, string[]>();
  for (const one of due.rows) {
    const at = await kernel.data.locationOf(one.tenant_id).catch(() => undefined);
    if (at === undefined) continue; // Its tenant was deleted just now.
    byDatabase.set(at, [...(byDatabase.get(at) ?? []), one.id]);
  }
  const groups = [...byDatabase.values()];
  await Promise.all(
    Array.from({ length: Math.min(ASKED_AT_ONCE, groups.length) }, async () => {
      for (let ids = groups.shift(); ids; ids = groups.shift()) {
        try {
          for (const [at, id] of ids.entries()) {
            if (await finishLostModelRun(kernel, id, now)) continue;
            await askLater(kernel, id, ids.slice(at + 1));
            break;
          }
        } catch (error) {
          kernel.log.error({ err: error }, "model runs with no answer could not be asked about");
        }
      }
    }),
  );
  await tellOfAsking(kernel, now);
}

/** The runs of a database that is away are next asked about when the one that found it so is. */
async function askLater(kernel: Kernel, asked: string, rest: string[]) {
  if (rest.length === 0) return;
  await sql`
    update model_run m set error = m.error || jsonb_build_object('next', a.error->'next')
    from model_run a
    where a.id = ${asked} and a.error->>'code' = ${ASKING}
      and m.id = any(${rest}::uuid[]) and m.error->>'code' = ${ASKING}
  `.execute(kernel.db);
}

/** Alerts once for each pipeline run with a model that has had no answer for five minutes. */
async function tellOfAsking(kernel: Kernel, now: Date) {
  const owed = await sql<{
    id: string;
    pipeline_run_id: string;
    model_path: string;
    message: string;
  }>`
    select id, pipeline_run_id, model_path, error->>'message' as message from model_run
    where status = any(${GOING}::text[]) and ${isAsking} and error->>'told' is null
      and pipeline_run_id is not null
      and (error->>'since')::timestamptz <= ${new Date(now.getTime() - ASKING_ALERT_MS)}
  `.execute(kernel.db);
  const { alertPipelineRunGoing } = await import("./execution/alerts.js");
  for (const one of owed.rows) {
    const message = `"${one.model_path}": ${one.message}`;
    if (!(await alertPipelineRunGoing(kernel, one.pipeline_run_id, message, "no-answer"))) continue;
    // Marked once it is sent: a replica that stops before this leaves it to the next look.
    await sql`
      update model_run set error = error || '{"told": true}'::jsonb
      where id = ${one.id} and status = any(${GOING}::text[]) and ${isAsking}
    `.execute(kernel.db);
  }
}

async function forgetWrite(kernel: Kernel, run: { id: string; tenant_id: string }) {
  const store = await kernel.data.forTenant(run.tenant_id);
  await store.owner.deleteFrom("data_model_write").where("model_run_id", "=", run.id).execute();
}

/**
 * Whether a time a table went stale is a model's: by its resource, or by its path for one that a
 * replica of the version before wrote while the instance was upgraded, which names no resource.
 */
const staleTimeOf = (id: ReturnType<typeof sql>) => sql<boolean>`(f.resource_id = ${id}
  or (f.resource_id is null and exists (select 1 from resource o
    where o.id = ${id} and o.workspace_id = f.workspace_id and o.path = f.model_path)))`;

/** Marks a model fresh again when its run succeeded: a slice of a backfill reads only its days. */
async function refreshFreshness(kernel: Kernel, modelRunId: string) {
  await sql`
    update model_freshness f set fresh_at = now()
    from model_run m
    where m.id = ${modelRunId} and m.status = 'succeeded' and m.slice is null
      and ${staleTimeOf(sql`m.resource_id`)} and f.fresh_at is null
  `.execute(kernel.db);
}

/**
 * Which of these models, by their resources, have a run in one of these statuses that reads the
 * newest rows. A slice of a backfill reads only its own days (decision 0019 §6), so it is not one.
 */
export async function wholeRunsOf(
  db: Db | Trx,
  resourceIds: string[],
  statuses: readonly ModelRunStatus[],
): Promise<Set<string>> {
  if (resourceIds.length === 0) return new Set();
  const found = await db
    .selectFrom("model_run")
    .select("resource_id")
    .distinct()
    .where("resource_id", "in", resourceIds)
    .where("status", "in", [...statuses])
    .where("slice", "is", null)
    .execute();
  return new Set(found.map((one) => one.resource_id as string));
}

/** A model's inputs-changed trigger, as registered. */
interface InputsTrigger {
  resource_id: string;
  node_id: string;
  tenant_id: string;
  workspace_id: string;
  path: string;
  config: Record<string, unknown>;
  cursor: unknown;
  /** Whether the model adds rows. */
  appends: boolean;
  /** As Postgres writes it, to the microsecond: whether another replica fired it since is compared. */
  fired: string | null;
}

/** A model whose inputs are asked about: by its resource, which a rename keeps. */
export interface ModelInputs {
  id: string;
  /** Its path, which is also its table's name. */
  path: string;
  inputs: string[];
  /** Whether it adds rows (`writeMode: append`): a run too many adds them a second time. */
  appends: boolean;
}

/** What changed in a model's inputs. */
export interface InputsFact {
  /** The inputs with a write its last good run did not read. */
  changed: string[];
  /** Of those, the ones with a write that no run of this version of the model has tried either. */
  untried: string[];
  /** Of `changed`, the ones of which it is not known if a run read them. None of them is `untried`. */
  unknown: string[];
  /** It would start, if what it had read before its workspace was copied was known (#1182). */
  heldSinceCopy: boolean;
  /**
   * It would start, if it was known that its last good run did not read an input that was renamed
   * since. Only for a run that has no `table_marks` (#1335).
   */
  heldAfterRename: boolean;
  /**
   * It adds rows, no run of its own is known, and its table has rows: a model that was deleted and
   * made again gets its table back (#1340). Any run adds them a second time, so only a person or a
   * schedule starts it, until it has a good run.
   */
  heldForRows: boolean;
  /** When the last of `changed` was written. */
  lastChange: Date | null;
  /** Each input's mark now, by its name and by its table's ID. */
  marks: Record<string, number>;
  tables: Record<string, number>;
}

/**
 * How a run ends that says nothing about the model: it was stopped, or never began, for a reason of
 * the instance's. Such a run did not try the change it was started for, so it is started again. An
 * error that no code explains (`internal`) is not here: a fault of ours would run without end.
 */
const NOT_TRIED = ["lost", "no_worker", "landing_lost", "busy", "locked", "interrupted"];

/** How long a model waits after a run that tried nothing: twice as long after each, to the most. */
const TRY_AGAIN_MS = 30_000;
const TRY_AGAIN_MOST_MS = 30 * 60_000;
/** Runs in a row after which the wait no longer grows. */
const TRY_AGAIN_RUNS = 8;

/**
 * When each model that was stopped before it tried anything may be started again, by its resource.
 * Counted over its last runs in a row that tried nothing, of its version now.
 */
async function tryAgainAt(db: Db, resourceIds: string[]): Promise<Map<string, Date>> {
  const found = await sql<{ id: string; stops: number; last: Date }>`
    select r.id, count(*)::int as stops, max(m.finished_at) as last
    from resource r cross join lateral (
      select e.finished_at, bool_and(e.stopped) over (order by e.finished_at desc, e.id desc) as unbroken
      from (
        select g.id, g.finished_at, (g.status <> 'succeeded' and g.model_version = r.version
          and coalesce(g.error->>'code', '') = any(${NOT_TRIED}::text[])) is true as stopped
        from model_run g
        where g.resource_id = r.id and g.slice is null and g.finished_at is not null
          and g.status <> 'skipped'
        order by g.id desc limit ${TRY_AGAIN_RUNS}
      ) e
    ) m
    where r.id = any(${resourceIds}::uuid[]) and m.unbroken
    group by r.id
  `.execute(db);
  return new Map(
    found.rows.map((one) => {
      const wait = Math.min(TRY_AGAIN_MS * 2 ** (one.stops - 1), TRY_AGAIN_MOST_MS);
      return [one.id, new Date(one.last.getTime() + wait)];
    }),
  );
}

/** Where a workspace's models and its tables are read: one transaction of each, or none. */
interface ModelStores {
  db: Db;
  data: Db;
}

/**
 * What changed in each model's inputs, by the model's resource. A change is a write that a run's
 * marks do not count, so one that was open while the run read is a change once it commits
 * (`changeMarks`). A slice of a backfill read only its own days, so no slice counts as a run here.
 */
export async function modelInputsChanged(
  kernel: Kernel,
  workspaceId: string,
  tenantId: string,
  models: ModelInputs[],
): Promise<Map<string, InputsFact>> {
  if (models.length === 0) return new Map();
  const store = await kernel.data.forTenant(tenantId);
  return inputFacts({ db: kernel.db, data: store.owner }, workspaceId, models);
}

/**
 * The models, of those given, that add rows and have no good run, and whose table has rows all the
 * same (#1340). One that came with a copy is not here: what it had read is recorded (#1182).
 */
async function filledBefore(
  { db, data }: ModelStores,
  workspaceId: string,
  models: readonly { id: string; path: string; appends: boolean }[],
): Promise<Set<string>> {
  const adding = models.filter((one) => one.appends);
  if (adding.length === 0) return new Set();
  const ran = await sql<{ id: string }>`
    select r.id from resource r where r.id = any(${adding.map((one) => one.id)}::uuid[]) and (
      exists (select 1 from model_run m where m.resource_id = r.id and m.status = 'succeeded')
      or exists (select 1 from model_copied c where c.resource_id = r.id
        and (c.built or c.unknown is null)))
  `.execute(db);
  const known = new Set(ran.rows.map((one) => one.id));
  const filled = new Set<string>();
  for (const one of adding) {
    if (!known.has(one.id) && (await tableHasRows(data, workspaceId, one.path))) filled.add(one.id);
  }
  return filled;
}

/** How far the clocks of the platform's database and of a tenant's may be apart. */
const CLOCKS_MS = 10 * 60_000;

/**
 * The count of a table that a run recorded: undefined when the run did not read the table, and
 * "unsure" when that cannot be told (#1335). A run records it by the table's ID. One made before
 * that has only the names of then. A name is sure only when no other table has it or ever had it.
 */
function markOf(
  run: { marks: Record<string, number> | null; tables: Record<string, number> | null },
  table: CatalogTable,
  catalog: readonly CatalogTable[],
): number | undefined | "unsure" {
  if (run.tables) return run.tables[table.id];
  const names = [table.name, ...table.previousNames];
  const others = catalog.filter((one) => one.id !== table.id);
  const shared = names.some((name) =>
    others.some((one) => one.name === name || one.previousNames.includes(name)),
  );
  const recorded = names.filter((name) => run.marks?.[name] !== undefined);
  if (!shared && recorded.length === 1) return run.marks?.[recorded[0] as string];
  // Never renamed, and its name was never another's: the run did not read it.
  return !shared && table.previousNames.length === 0 ? undefined : "unsure";
}
const sureMark = (...of: Parameters<typeof markOf>) => {
  const mark = markOf(...of);
  return mark === "unsure" ? undefined : mark;
};

async function inputFacts(
  { db, data }: ModelStores,
  workspaceId: string,
  models: ModelInputs[],
): Promise<Map<string, InputsFact>> {
  const result = new Map<string, InputsFact>();
  const of = models.map((one) => one.id);
  const lastOf = async (which: ReturnType<typeof sql>) => {
    const found = await sql<{
      id: string;
      marks: Record<string, number> | null;
      tables: Record<string, number> | null;
      started: Date | null;
      code: string | null;
    }>`
      select distinct on (m.resource_id) m.resource_id as id, m.input_marks as marks,
        m.table_marks as tables, m.started_at as started,
        m.error->>'code' as code
      from model_run m join resource r on r.id = m.resource_id
      where m.resource_id = any(${of}::uuid[]) and m.slice is null
        and ${which}
      order by m.resource_id, m.finished_at desc
    `.execute(db);
    return new Map(found.rows.map((one) => [one.id, one]));
  };
  const good = await lastOf(sql`m.status = 'succeeded'`);
  const tried = await lastOf(sql`m.status in ('failed', 'tests_failed', 'blocked', 'cancelled')
    and m.model_version = r.version and m.input_marks is not null
    and coalesce(m.error->>'code', '') <> all(${NOT_TRIED}::text[])`);
  // What the runs of the workspace this one is a copy of had read (#1182). Counts only go up, so
  // one of the copy that is still the same means that nothing was written since.
  const arrived = await sql<{
    id: string;
    read: Record<string, number>;
    unknown: Record<string, number> | null;
  }>`
    select resource_id as id, read, unknown from model_copied
    where resource_id = any(${of}::uuid[])
  `.execute(db);
  const copied = new Map(arrived.rows.map((one) => [one.id, one]));
  const catalog = await loadCatalog(data, workspaceId);
  const tableOf = new Map(
    catalog.filter((one) => one.status === "active").map((one) => [one.name, one]),
  );
  const ids = [...new Set(models.flatMap((one) => one.inputs))]
    .map((name) => tableOf.get(name)?.id)
    .filter((one): one is string => !!one);
  const marks = await changeMarks(data, ids);
  const filled = await filledBefore({ db, data }, workspaceId, models);
  for (const model of models) {
    const fact: InputsFact = {
      changed: [],
      untried: [],
      unknown: [],
      heldSinceCopy: false,
      heldAfterRename: false,
      heldForRows: false,
      lastChange: null,
      marks: {},
      tables: {},
    };
    const copy = copied.get(model.id);
    for (const input of model.inputs) {
      const found = tableOf.get(input);
      const table = found?.id ?? "";
      const mark = marks.get(table);
      if (!found || !mark?.changedAt) continue;
      fact.marks[input] = mark.sequence;
      fact.tables[table] = mark.sequence;
      const last = tried.get(model.id);
      const isNow = (count: number | undefined) => Number(count ?? 0) === mark.sequence;
      const before = good.get(model.id);
      // An import takes the numbers off the runs it brings: what they read is in the copy's record.
      const says = before?.tables || before?.marks || copy?.read[table] === undefined;
      const read = before && says ? markOf(before, found, catalog) : undefined;
      if ((read !== "unsure" && isNow(read)) || isNow(copy?.read[table])) continue;
      // Nothing was written since well before that run started: it read everything.
      const since = before?.started ? mark.changedAt.getTime() - before.started.getTime() : null;
      if (read === "unsure" && since !== null && since < -CLOCKS_MS) continue;
      fact.changed.push(input);
      if (filled.has(model.id)) {
        fact.unknown.push(input);
        fact.heldForRows = true;
        if (!fact.lastChange || mark.changedAt > fact.lastChange) fact.lastChange = mark.changedAt;
        continue;
      }
      // Null: a copy older than these records, whose counts are not taken yet (`settleCopied`).
      if (copy && (copy.unknown === null || isNow(copy.unknown[table]))) {
        // Before the run that failed: it says nothing of these rows. Only a good run ends this.
        fact.unknown.push(input);
        fact.heldSinceCopy = true;
      } else if (model.appends && read === "unsure" && (since === null || since <= CLOCKS_MS)) {
        fact.unknown.push(input);
        fact.heldAfterRename = true;
      } else if (last && isNow(sureMark(last, found, catalog))) {
        if (last?.code === NOT_KNOWN.code) fact.unknown.push(input);
      } else {
        fact.untried.push(input);
      }
      if (!fact.lastChange || mark.changedAt > fact.lastChange) fact.lastChange = mark.changedAt;
    }
    fact.heldSinceCopy &&= fact.untried.length === 0;
    fact.heldAfterRename &&= fact.untried.length === 0;
    result.set(model.id, fact);
  }
  return result;
}

/** What a model had read of its inputs, for a copy of its workspace, which counts writes anew. */
export interface InputsRead {
  /** Whether a good run ever wrote its table. */
  built: boolean;
  /** The inputs of which its last good run had read every write. */
  read: string[];
  /**
   * Of the others, the ones that start no run by themselves in the copy, because it is not known if
   * a run read them. Only for an append model: a run too many adds its rows twice.
   */
  unknown: string[];
}

/** Whether a change of its inputs starts a model by itself. */
export const startsOnInputs = (body: Partial<ModelBody> | undefined): boolean =>
  (body?.triggers ?? []).some((one) => one.type === "inputs");

/** The models of a workspace, with what each reads and the version it has. */
async function modelsOf(db: Db, workspaceId: string) {
  const graph = await workspaceModelGraph(db, workspaceId);
  const found = await db
    .selectFrom("resource")
    .select(["id", "path", "tenant_id", "body"])
    .where("workspace_id", "=", workspaceId)
    .where("kind", "=", MODEL_KIND)
    .execute();
  return found.map((one) => ({
    ...one,
    inputs:
      graph.models.find((node) => node.path === one.path)?.inputs.map((read) => read.name) ?? [],
    // Only these rows are there twice after a run too many: the other modes find what they wrote.
    appends: (one.body as { writeMode?: string }).writeMode === "append",
    startsOnInputs: startsOnInputs(one.body as Partial<ModelBody>),
  }));
}

/** The writes that each table of a workspace holds, by its name: the table's ID, and their count. */
export type TableWrites = Map<string, { id: string; count: number }>;
export async function tableWritesIn(data: Db, workspaceId: string): Promise<TableWrites> {
  const catalog = (await loadCatalog(data, workspaceId)).filter((one) => one.status === "active");
  const marks = await changeMarks(
    data,
    catalog.map((one) => one.id),
  );
  return new Map(
    catalog.map((one) => [one.name, { id: one.id, count: marks.get(one.id)?.sequence ?? 0 }]),
  );
}
/** Whether a table was written, made or deleted between two readings of `tableWritesIn`. */
export const writtenBetween = (before: TableWrites, after: TableWrites) => (table: string) =>
  before.get(table)?.id !== after.get(table)?.id ||
  before.get(table)?.count !== after.get(table)?.count;

/**
 * What each model of a workspace had read of its inputs, by the model's path: taken as a copy is
 * made of it (#1182). A run that is going may have saved its rows, or not: what it reads is not
 * known, and an append model is not started for it a second time.
 *
 * `torn` says that the copy can hold a model's table and its inputs as they were at two moments:
 * then what its runs say is not true of the copy, and nothing it read is known.
 */
export async function inputsReadIn(
  stores: ModelStores,
  workspaceId: string,
  torn: (model: { path: string; inputs: string[] }) => boolean = () => false,
): Promise<Record<string, InputsRead>> {
  const models = await modelsOf(stores.db, workspaceId);
  if (models.length === 0) return {};
  const ids = models.map((one) => one.id);
  const running = await wholeRunsOf(stores.db, ids, ["running"]);
  const facts = await inputFacts(stores, workspaceId, models);
  const built = await sql<{ id: string }>`
    select r.id from resource r where r.id = any(${ids}::uuid[]) and (
      exists (select 1 from model_run m where m.resource_id = r.id and m.status = 'succeeded')
      or exists (select 1 from model_copied c where c.resource_id = r.id and c.built))
  `.execute(stores.db);
  const wrote = new Set(built.rows.map((one) => one.id));
  return Object.fromEntries(
    models.map((model) => {
      const { changed = [], unknown = [] } = facts.get(model.id) ?? {};
      const isTorn = torn(model);
      const notKnown = isTorn ? model.inputs : running.has(model.id) ? changed : unknown;
      return [
        model.path,
        {
          built: wrote.has(model.id),
          read: isTorn ? [] : model.inputs.filter((one) => !changed.includes(one)),
          unknown: model.appends ? notKnown : [],
        },
      ];
    }),
  );
}

/**
 * The same for a workspace whose rows `copy` copies table after table, while it is in use. Where
 * an input of a model or the model's own table was written in between, the copy can have the one
 * without the other. The counts are compared, and not only what the model says before and after:
 * a write and the run that read it leave that as it was.
 */
export async function inputsReadWhile(
  stores: ModelStores,
  workspaceId: string,
  copy: () => Promise<void>,
): Promise<Record<string, InputsRead>> {
  const asked = async () =>
    new Map(
      (await modelsOf(stores.db, workspaceId)).map((one) => [
        one.path,
        JSON.stringify([one.appends, one.inputs]),
      ]),
    );
  const models = await asked();
  const before = await tableWritesIn(stores.data, workspaceId);
  await copy();
  // The runs first and the counts after them: a run that saves its rows about now is still going
  // when it is asked, or it shows in the count of its table.
  const read = await inputsReadIn(stores, workspaceId);
  const written = writtenBetween(before, await tableWritesIn(stores.data, workspaceId));
  const after = await asked();
  return Object.fromEntries(
    Object.entries(read).filter(([path]) => {
      const reads = models.get(path);
      if (reads === undefined || reads !== after.get(path)) return false;
      return ![path, ...(JSON.parse(reads)[1] as string[])].some(written);
    }),
  );
}

/**
 * Records in a copy of a workspace, once its rows are there, what its models had read where they
 * came from. A model that `read` does not name is not known: an append model waits for a new change
 * or for a person, and any other one runs. An append model whose table came with no rows waits for
 * nothing: no row of it can be there twice.
 *
 * Returns the models that a change of their inputs starts, and that wait now: a copy's report says
 * which, because nothing else tells a person of them.
 */
export async function markCopied(
  stores: ModelStores,
  workspaceId: string,
  read: Record<string, InputsRead>,
): Promise<string[]> {
  const models = await modelsOf(stores.db, workspaceId);
  if (models.length === 0) return [];
  const here = await tableWritesIn(stores.data, workspaceId);
  for (const model of models) {
    const hasRows = await tableHasRows(stores.data, workspaceId, model.path);
    const was = Object.hasOwn(read, model.path)
      ? (read[model.path] as InputsRead)
      : { built: hasRows, read: [], unknown: model.appends ? model.inputs : [] };
    await stores.db
      .insertInto("model_copied")
      .values({
        resource_id: model.id,
        tenant_id: model.tenant_id,
        workspace_id: workspaceId,
        built: was.built,
        read: countsOf(here, was.read),
        unknown: countsOf(here, hasRows ? was.unknown : []),
      })
      .execute();
  }
  const facts = await inputFacts(stores, workspaceId, models);
  return models
    .filter((one) => one.startsOnInputs && facts.get(one.id)?.heldSinceCopy)
    .map((one) => one.path)
    .sort();
}
async function tableHasRows(data: Db, workspaceId: string, name: string): Promise<boolean> {
  const table = (await loadCatalog(data, workspaceId)).find(
    (one) => one.name === name && one.status === "active",
  );
  if (!table) return false;
  const found =
    await sql`select 1 from ${sql.id(workspaceSchema(workspaceId), table.physicalName)} limit 1`.execute(
      data,
    );
  return found.rows.length > 0;
}
/** The counts of some tables as `model_copied` keeps them: by the table's ID. */
const countsOf = (tables: TableWrites, names: string[]) =>
  JSON.stringify(
    Object.fromEntries(
      names.flatMap((name) => {
        const table = tables.get(name);
        return table ? [[table.id, table.count]] : [];
      }),
    ),
  );

/** The copies whose database did not answer: each is logged once, until it answers again. */
const unsettled = new WeakMap<Kernel, Set<string>>();

/**
 * Takes the counts of the copies that are older than `model_copied`: its migration names their
 * append models, and could not read the counts, which are in the database of the tenant's tables.
 */
async function settleCopied(kernel: Kernel): Promise<void> {
  const open = await kernel.db
    .selectFrom("model_copied")
    .select(["workspace_id", "tenant_id"])
    .distinct()
    .where("unknown", "is", null)
    .execute();
  const logged = unsettled.get(kernel) ?? new Set();
  unsettled.set(kernel, logged);
  for (const { workspace_id: workspaceId, tenant_id: tenantId } of open) {
    try {
      const store = await kernel.data.forTenant(tenantId);
      const here = await tableWritesIn(store.owner, workspaceId);
      for (const model of await modelsOf(kernel.db, workspaceId)) {
        const hasRows = await tableHasRows(store.owner, workspaceId, model.path);
        await kernel.db
          .updateTable("model_copied")
          .set({ built: hasRows, unknown: countsOf(here, hasRows ? model.inputs : []) })
          .where("resource_id", "=", model.id)
          .where("unknown", "is", null)
          .execute();
      }
      logged.delete(workspaceId);
    } catch (error) {
      // Its models wait until its database can be read. The step runs every few seconds.
      if (logged.has(workspaceId)) continue;
      logged.add(workspaceId);
      kernel.log.error({ err: error, workspace: workspaceId }, "a copy's counts were not taken");
    }
  }
}

/**
 * The background step `inputs changed` (decision 0014 §5): starts, with what reads it, each model
 * whose trigger is `inputs` and one of whose inputs changed after its last successful run read
 * it, once the input has been quiet for the model's wait, or has kept changing for longer than
 * the most it waits. A change starts one run, also when that run fails: another change, a new
 * version of the model or a person starts it again. A run that was stopped before it tried the
 * change is started again too, after a wait that grows (`tryAgainAt`), so that a database that is
 * down or full for hours is not asked every few seconds. Pauses hold it, as they hold every trigger.
 */
export async function startChangedModels(kernel: Kernel, now = new Date()): Promise<number> {
  // Also while all is paused: what is written after this is a change that no run has read.
  await settleCopied(kernel);
  if (await instanceTriggersPaused(kernel)) return 0;
  const due = await sql<InputsTrigger>`
    select t.resource_id, t.node_id, t.tenant_id, t.workspace_id, r.path, t.config, t.cursor,
      t.last_fired_at::text as fired, r.body->>'writeMode' is not distinct from 'append' as appends
    from trigger_state t
    join resource r on r.id = t.resource_id
    join workspace w on w.id = t.workspace_id
    where t.type = 'inputs' and t.enabled and not w.triggers_paused
      and not exists (
        select 1 from trigger_pause p where p.workspace_id = t.workspace_id and (
          (p.path = r.path and p.node_id = t.node_id)
          or (p.node_id = '' and (p.path = r.path or starts_with(r.path, p.path || '/')))
        )
      )
  `.execute(kernel.db);
  const byWorkspace = new Map<string, InputsTrigger[]>();
  for (const one of due.rows) {
    byWorkspace.set(one.workspace_id, [...(byWorkspace.get(one.workspace_id) ?? []), one]);
  }
  let started = 0;
  for (const [workspaceId, triggers] of byWorkspace) {
    try {
      const graph = await workspaceModelGraph(kernel.db, workspaceId);
      const models = triggers.map((one) => ({
        id: one.resource_id,
        path: one.path,
        appends: one.appends,
        inputs:
          graph.models.find((node) => node.path === one.path)?.inputs.map((read) => read.name) ??
          [],
      }));
      // Asked before what changed: a run that ends in between has its marks compared below. One
      // that is going is looked at again once it ends.
      const going = await wholeRunsOf(
        kernel.db,
        triggers.map((one) => one.resource_id),
        GOING,
      );
      const again = await tryAgainAt(
        kernel.db,
        triggers.map((one) => one.resource_id),
      );
      const facts = await modelInputsChanged(
        kernel,
        workspaceId,
        triggers[0]?.tenant_id as string,
        models,
      );
      for (const trigger of triggers) {
        const fact = facts.get(trigger.resource_id);
        const cursor = (trigger.cursor ?? {}) as { pendingSince?: string };
        if (!fact || fact.untried.length === 0 || !fact.lastChange) {
          if (cursor.pendingSince) await setPending(kernel, trigger, null);
          continue;
        }
        const quietMs = Number(trigger.config.quietSeconds ?? 60) * 1000;
        const longestMs = Number(trigger.config.longestWaitSeconds ?? 600) * 1000;
        const pendingSince = cursor.pendingSince ? new Date(cursor.pendingSince) : now;
        if (!cursor.pendingSince) await setPending(kernel, trigger, now);
        const quiet = now.getTime() - fact.lastChange.getTime() >= quietMs;
        const waitedLongest = now.getTime() - pendingSince.getTime() >= longestMs;
        if (!quiet && !waitedLongest) continue;
        if (going.has(trigger.resource_id)) continue;
        if ((again.get(trigger.resource_id) ?? now) > now) continue;
        const made = await kernel.db.transaction().execute(async (trx) => {
          // A deploy between the two reads above can give an input's name to another table (#1335),
          // whose count then looks new. A deploy holds the workspace's row until both databases
          // have what it changed. So the models are read again once this holds the row: where one is
          // not as it was, or a deploy goes on, the next step looks at it again.
          const free = await sql`
            select 1 from workspace where id = ${workspaceId} for share skip locked
          `.execute(trx);
          const reread = free.rows.length > 0 ? await modelsOf(trx, workspaceId) : [];
          const read = models.find((one) => one.id === trigger.resource_id);
          const same = reread.some(
            (one) =>
              one.id === read?.id &&
              one.path === read.path &&
              one.appends === read.appends &&
              JSON.stringify(one.inputs) === JSON.stringify(read.inputs),
          );
          if (!same) return undefined;
          // One replica fires a trigger for a change: the others looked at the same change.
          const mine = await sql`
            update trigger_state set last_fired_at = ${new Date()}, cursor = '{}'
            where resource_id = ${trigger.resource_id} and node_id = ${trigger.node_id}
              and last_fired_at is not distinct from ${trigger.fired}::timestamptz
            returning 1
          `.execute(trx);
          if (mine.rows.length === 0) return undefined;
          const run = await startPipelineRun(kernel, trx, {
            workspaceId,
            models: [trigger.path],
            downstream: true,
            trigger: {
              type: "inputs",
              detail: {
                trigger: `${trigger.path}#${trigger.node_id}`,
                changed: fact.changed,
                ...(quiet ? {} : { waitedLongest: true }),
              },
            },
            startedBy: { type: "trigger", id: null },
            from: "trigger",
          });
          if ("id" in run) {
            // What it was started for, also when it ends before it reads anything (its SELECT is
            // refused, or a person cancels it). It is marked again as it reads.
            await sql`
              update model_run m set input_marks = ${JSON.stringify(fact.marks)},
                table_marks = ${JSON.stringify(fact.tables)}, model_version = r.version
              from resource r
              where r.id = m.resource_id and m.pipeline_run_id = ${run.id}
                and m.resource_id = ${trigger.resource_id}
            `.execute(trx);
          }
          return run;
        });
        if (made && "id" in made) {
          await advancePipelineRun(kernel, made.id);
          started += 1;
        }
      }
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      kernel.log.warn({ err: error, workspaceId }, "models whose inputs changed could not start");
    }
  }
  return started;
}

async function setPending(kernel: Kernel, trigger: InputsTrigger, since: Date | null) {
  await kernel.db
    .updateTable("trigger_state")
    .set({ cursor: JSON.stringify(since ? { pendingSince: since.toISOString() } : {}) })
    .where("resource_id", "=", trigger.resource_id)
    .where("node_id", "=", trigger.node_id)
    .execute();
}

/**
 * When a model's last good run that read the newest rows ended, in SQL, for the model whose ID is
 * given. A slice of a backfill reads only its own days: one counts only for a model with no other.
 */
export const lastGoodRun = (id: ReturnType<typeof sql>) => sql<Date | null>`(
  select coalesce(max(g.finished_at) filter (where g.slice is null), max(g.finished_at))
  from model_run g where g.resource_id = ${id} and g.status = 'succeeded')`;

/**
 * Freshness (#401): a model whose last successful run is older than its `freshness` is stale,
 * and an alert is sent once each time it becomes so. A slice of a backfill makes nothing fresh: it
 * reads only its own days. Rebuilding on staleness is not planned (#415).
 */
export async function checkFreshness(kernel: Kernel, now = new Date()): Promise<number> {
  const models = await sql<{
    id: string;
    tenant_id: string;
    workspace_id: string;
    path: string;
    within: number;
    last: Date | null;
    open: string | null;
  }>`
    select r.id, r.tenant_id, r.workspace_id, r.path, (r.body->'freshness'->>'withinSeconds')::int as within,
      ${lastGoodRun(sql`r.id`)} as last,
      (select f.id from model_freshness f
        where ${staleTimeOf(sql`r.id`)} and f.fresh_at is null limit 1) as open
    from resource r
    where r.kind = ${MODEL_KIND} and r.body ? 'freshness'
  `.execute(kernel.db);
  let alerted = 0;
  for (const model of models.rows) {
    // A model that has never built its table says so itself: it is not stale yet.
    if (!model.last) continue;
    const staleSince = new Date(model.last.getTime() + model.within * 1000);
    const stale = staleSince <= now;
    if (!stale && model.open) {
      await kernel.db
        .updateTable("model_freshness")
        .set({ fresh_at: now })
        .where("id", "=", model.open)
        .execute();
    }
    if (!stale || model.open) continue;
    const id = newId();
    await kernel.db
      .insertInto("model_freshness")
      .values({
        id,
        tenant_id: model.tenant_id,
        workspace_id: model.workspace_id,
        model_path: model.path,
        resource_id: model.id,
        stale_since: staleSince,
      })
      .execute();
    const { alertModelStale } = await import("./execution/alerts.js");
    await alertModelStale(kernel, {
      id,
      tenant_id: model.tenant_id,
      workspace_id: model.workspace_id,
      model_path: model.path,
      message: `The table "${model.path}" is stale: its last successful run ended ${ago(now.getTime() - model.last.getTime())} ago, longer than its freshness of ${ago(model.within * 1000)}.`,
    }).catch((error) => kernel.log.error({ err: error }, "a staleness alert could not be sent"));
    alerted += 1;
  }
  return alerted;
}

const ago = (ms: number) => {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 120) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
};
