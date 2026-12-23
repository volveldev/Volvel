/**
 * A pipeline run and its model runs as `GET …/pipeline-runs/:id` answers (decision 0014, #401),
 * and the words every place that shows one says the same: the run log's inspector and row menu
 * (`Runs.tsx`) and the run's own page (`PipelineRunPage.tsx`, #406).
 */
import { count, listOf } from "../kit/format.ts";
import type { ModelRunReads, ModelRunWindow, WriteMode } from "../kit/pipelines.tsx";
import type { DerivedTestResult } from "./DerivedTable.tsx";

/** One request to run a model, or several. */
export interface PipelineRun {
  id: string;
  status: string;
  /** The model asked for: the run log's target. */
  model: string;
  /** Every model asked for: a retry of what failed asks for several. */
  models: string[];
  downstream: boolean;
  to: string[];
  /** A run of a whole pipeline: its folder. It ran the sub-pipelines' models too (#763). */
  pipeline?: string | null;
  /**
   * That pipeline's title when the run started (#812): the run is titled by it, with the path
   * beside it (`runTitle`). Null when it had none; absent from an instance before 0.13.
   */
  pipelineTitle?: string | null;
  trigger: string;
  triggerDetail?: Record<string, unknown>;
  from: string;
  startedBy?: { type: string; id: string | null };
  retryOf: string | null;
  /** It read every row, and replaced each table whole (decision 0019 §5). */
  fullRefresh?: boolean;
  /** A backfill's range: its first and last days, both included, and its slice (decision 0019 §6). */
  range?: BackfillRange | null;
  error: string | null;
  bundleVersion: number | null;
  counts?: Record<string, number>;
  createdAt: string;
  finishedAt: string | null;
}

/** A backfill's range, both days included, cut into day, week or month slices. */
export interface BackfillRange {
  from: string;
  to: string;
  slice: "day" | "week" | "month";
}

/** One model's run in a pipeline run. */
export interface ModelRun {
  id: string;
  pipelineRunId: string | null;
  path: string;
  table: string;
  position: number;
  /** In a backfill, the slice it read: its place, its first day and its last, both included. */
  slice?: { at: number; from: string; to: string } | null;
  status: string;
  /** The model runs of the same pipeline run whose tables it reads. */
  after: string[];
  /** Another run of the same model it waits behind. */
  waitingFor: string | null;
  /** While it waits for a worker: why none has taken it yet, in the control plane's words. */
  waitsForWorker?: string;
  writeMode: WriteMode;
  /**
   * How it read and wrote, as its model said when it started (#625): its key, its `by`, its
   * lookback and its partitions. Null for a run made before 0.12.
   */
  reads?: ModelRunReads | null;
  statement: string | null;
  rows: {
    given: number;
    /** Null when nothing was kept: its tests failed and the write was rolled back (#494). */
    inserted: number | null;
    updated: number | null;
    deleted: number | null;
    /** A history's versions closed for a change, and for a key no longer given (decision 0020). */
    closed?: number | null;
    gone?: number | null;
    /** Rows read from each input, by its path. */
    read: Record<string, number>;
  } | null;
  tests: DerivedTestResult[] | null;
  inputMarks: Record<string, number> | null;
  /**
   * For an incremental model: the column it read by, the window it read (from, included, to, not
   * included; both null when it read every row), and the highest value its table held after.
   */
  window?: ModelRunWindow | null;
  /**
   * For an extract: the source table its worker read, the source's clock at the snapshot, and the
   * rows it gave. `at` and `rows` are null until the worker has read them.
   */
  snapshot?: {
    source: string;
    table: string;
    at: string | null;
    rows: number | null;
    /** How the read was one moment, where the database chose (SQL Server's, decision 0023 §5). */
    isolation?: "snapshot" | "read committed";
    /** What a read that was not one moment says, with what to ask of the database's owner. */
    note?: string;
  } | null;
  /** With a code model's stack, and where in its file it failed. */
  error: {
    code: string;
    message: string;
    stack?: string;
    /** Where in its own file a code model's failure was thrown. */
    location?: { file: string; line: number; column: number };
  } | null;
  /** A code model's: the run its code runs in on a worker of `pool` (decision 0017). */
  work: {
    runId: string;
    status: string;
    pool: string | null;
    attempt: number;
    maxAttempts: number;
  } | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

// The window's shape and words are the kit's: a run's page and a derived table's page show it.
export { type ModelRunWindow, windowValue } from "../kit/pipelines.tsx";

/** The pool a code model's work goes to, in words: the same words every wait for a worker says (#600). */
export { poolWords } from "../kit/WorkerWait.tsx";

export interface PipelineRunDetail {
  pipelineRun: PipelineRun;
  modelRuns: ModelRun[];
}

export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** A day for a person, "1 March 2026": a day is the same day in every zone. */
export const dayWords = (value: string) => {
  const [year, month, day] = value.split("-").map(Number);
  return `${day} ${MONTHS[(month as number) - 1]} ${year}`;
};

/**
 * A backfill's range as every place says it (decision 0019 §7): "1 to 31 March 2026, by day". The
 * run log's row, its inspector, and the run's page.
 */
export function rangeWords(range: BackfillRange): string {
  const [fromYear, fromMonth] = range.from.split("-");
  const [toYear, toMonth] = range.to.split("-");
  const days =
    range.from === range.to
      ? dayWords(range.to)
      : fromYear === toYear && fromMonth === toMonth
        ? `${Number(range.from.slice(8))} to ${dayWords(range.to)}`
        : fromYear === toYear
          ? `${dayWords(range.from).replace(` ${fromYear}`, "")} to ${dayWords(range.to)}`
          : `${dayWords(range.from)} to ${dayWords(range.to)}`;
  return `${days}, by ${range.slice}`;
}

/** A slice's days, as Postgres and a person both read them: "2026-03-04", or "2026-03-02 to 2026-03-08". */
export const sliceDays = (slice: { from: string; to: string }) =>
  slice.from === slice.to ? slice.from : `${slice.from} to ${slice.to}`;

/**
 * A model run's name wherever it is listed or named: its model's path, and in a backfill the days of
 * its slice, since a backfill has a run of a model for each slice.
 */
export const modelRunName = (one: Pick<ModelRun, "path" | "slice">) =>
  one.slice ? `${one.path} ${sliceDays(one.slice)}` : one.path;

/** True when a model is directly in a folder, not in a folder under it. */
const isOwnModel = (model: string, folder: string) =>
  model.startsWith(`${folder}/`) && !model.slice(folder.length + 1).includes("/");

/**
 * For a retry of a pipeline's run: the models that ran then and are not in the pipeline now, so
 * this run leaves them out (#1174).
 */
export const movedOut = (run: Pick<PipelineRun, "triggerDetail">): string[] => {
  const paths = run.triggerDetail?.movedOut;
  return Array.isArray(paths) ? paths.filter((one) => typeof one === "string") : [];
};

/**
 * What the run asked for, in words. A pipeline's backfill names the pipeline first: "a backfill
 * of the pipeline revenue and its sub-pipelines, 1 to 31 March 2026, by day" (#797).
 */
export function askedFor(
  run: Pick<PipelineRun, "model" | "models" | "downstream" | "to" | "fullRefresh" | "range"> &
    Partial<Pick<PipelineRun, "pipeline">>,
): string {
  // A run of a whole pipeline names it, and says when it ran its sub-pipelines too (#763).
  const subs =
    run.pipeline && run.models.some((one) => !isOwnModel(one, run.pipeline as string))
      ? " and its sub-pipelines"
      : "";
  const asked = run.pipeline
    ? `the pipeline ${run.pipeline}${subs}${run.downstream ? ", and every model that reads them" : ""}`
    : run.to.length > 0
      ? `${run.model}, to ${run.to.join(", ")}`
      : run.downstream
        ? `${run.model}, and every model that reads it`
        : run.models.length > 1
          ? listOf(run.models)
          : run.model;
  // Every row read, and each table replaced whole (decision 0019 §5); or a backfill's slices (§6).
  if (run.range && run.pipeline) return `a backfill of ${asked}, ${rangeWords(run.range)}`;
  if (run.range) return `${asked}, as a backfill, ${rangeWords(run.range)}`;
  return run.fullRefresh ? `${asked}, as a full refresh` : asked;
}

/** What cancelling a pipeline run does, said before it is done. */
export const CANCEL_PIPELINE_RUN =
  "Models still waiting do not run. One that is running is stopped, and its table keeps the rows it had, unless its new rows are already being saved.";

/** A model run's statuses that end it. */
export const MODEL_RUN_ENDED: readonly string[] = [
  "succeeded",
  "failed",
  "tests_failed",
  "blocked",
  "skipped",
  "cancelled",
];

/** The statuses a retry of what failed runs again: as the server chooses them. */
export const MODEL_RUN_RETRIED: readonly string[] = [
  "failed",
  "tests_failed",
  "blocked",
  "cancelled",
];

/**
 * The models a retry of what failed runs again, in the order they ran: every place names these. In
 * a backfill, a model once, with its slices: "daily (22 slices)".
 */
export const retriedModels = (modelRuns: Pick<ModelRun, "path" | "status" | "slice">[]): string[] =>
  modelRunsNamed(modelRuns.filter((one) => MODEL_RUN_RETRIED.includes(one.status)));

/** Where a backfill's slices stand, counted: what its page says above its strip (#530). */
export interface SliceCounts {
  total: number;
  done: number;
  failed: number;
  running: number;
  waiting: number;
  /** Blocked by a slice before that did not succeed, canceled, or skipped for a pause. */
  notRun: number;
}

/** A backfill's slices counted by where they stand. Model runs of no slice are not counted. */
export function sliceCounts(modelRuns: Pick<ModelRun, "status" | "slice">[]): SliceCounts {
  const counts: SliceCounts = { total: 0, done: 0, failed: 0, running: 0, waiting: 0, notRun: 0 };
  for (const one of modelRuns) {
    if (!one.slice) continue;
    counts.total += 1;
    if (one.status === "succeeded") counts.done += 1;
    else if (one.status === "failed" || one.status === "tests_failed") counts.failed += 1;
    else if (one.status === "running") counts.running += 1;
    else if (one.status === "waiting" || one.status === "queued") counts.waiting += 1;
    else counts.notRun += 1;
  }
  return counts;
}

/** "12 of 31 slices done, 1 failed, 1 running, 17 waiting": each count that is not 0. */
export function sliceCountWords(counts: SliceCounts): string {
  const n = count;
  return [
    `${n(counts.done)} of ${n(counts.total)} ${counts.total === 1 ? "slice" : "slices"} done`,
    counts.failed > 0 ? `${n(counts.failed)} failed` : "",
    counts.running > 0 ? `${n(counts.running)} running` : "",
    counts.waiting > 0 ? `${n(counts.waiting)} waiting` : "",
    counts.notRun > 0 ? `${n(counts.notRun)} not run` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** Model runs as a list of models: each once, with how many of its slices, or which one. */
export function modelRunsNamed(modelRuns: Pick<ModelRun, "path" | "slice">[]): string[] {
  const byPath = new Map<string, Pick<ModelRun, "path" | "slice">[]>();
  for (const one of modelRuns) byPath.set(one.path, [...(byPath.get(one.path) ?? []), one]);
  return [...byPath.values()].map((runs) => {
    const [first] = runs as [Pick<ModelRun, "path" | "slice">];
    if (!first.slice) return first.path;
    return runs.length === 1 ? modelRunName(first) : `${first.path} (${runs.length} slices)`;
  });
}
