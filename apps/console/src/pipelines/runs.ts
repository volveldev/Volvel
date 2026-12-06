/**
 * A pipeline run and its model runs as `GET …/pipeline-runs/:id` answers (decision 0014, #401),
 * and the words every place that shows one says the same: the run log's inspector and row menu
 * (`Runs.tsx`) and the run's own page (`PipelineRunPage.tsx`, #406).
 */
import { listOf } from "../kit/format.ts";
import type { WriteMode } from "../kit/pipelines.tsx";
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
  trigger: string;
  triggerDetail?: Record<string, unknown>;
  from: string;
  startedBy?: { type: string; id: string | null };
  retryOf: string | null;
  /** It read every row, and replaced each table whole (decision 0019 §5). */
  fullRefresh?: boolean;
  error: string | null;
  bundleVersion: number | null;
  counts?: Record<string, number>;
  createdAt: string;
  finishedAt: string | null;
}

/** One model's run in a pipeline run. */
export interface ModelRun {
  id: string;
  pipelineRunId: string | null;
  path: string;
  table: string;
  position: number;
  status: string;
  /** The model runs of the same pipeline run whose tables it reads. */
  after: string[];
  /** Another run of the same model it waits behind. */
  waitingFor: string | null;
  writeMode: WriteMode;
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

/** The rows an incremental model's run read, as Postgres writes its column's type. */
export interface ModelRunWindow {
  by: string;
  from: string | null;
  to: string | null;
  watermark: string | null;
}

/**
 * A bound or a watermark as Postgres wrote it, for a person: a time (`2026-12-05 19:58:00+00`) as
 * an instant to show in the reader's zone; a day (`2026-12-05`) or a number as it is.
 */
export function windowValue(value: string): { time: string } | { text: string } {
  const found = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)([+-]\d{2})(?::?(\d{2}))?$/.exec(
    value,
  );
  if (!found) return { text: value };
  const [, date, time, hours, minutes] = found;
  return { time: `${date}T${time}${hours}:${minutes ?? "00"}` };
}
/** The pool a code model's work goes to, in words. */
export const poolWords = (pool: string | null) =>
  pool ? `the "${pool}" pool` : "the default pool";

export interface PipelineRunDetail {
  pipelineRun: PipelineRun;
  modelRuns: ModelRun[];
}

/** What the run asked for, in words. */
export function askedFor(
  run: Pick<PipelineRun, "model" | "models" | "downstream" | "to" | "fullRefresh">,
): string {
  const asked =
    run.to.length > 0
      ? `${run.model}, to ${run.to.join(", ")}`
      : run.downstream
        ? `${run.model}, and every model that reads it`
        : run.models.length > 1
          ? listOf(run.models)
          : run.model;
  // Every row read, and each table replaced whole (decision 0019 §5).
  return run.fullRefresh ? `${asked}, as a full refresh` : asked;
}

/** What cancelling a pipeline run does, said before it is done. */
export const CANCEL_PIPELINE_RUN =
  "Models still waiting do not run. One that is running has its statement canceled, and its table keeps the rows it had.";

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

/** The models a retry of what failed runs again, in the order they ran: every place names these. */
export const retriedModels = (modelRuns: Pick<ModelRun, "path" | "status">[]): string[] =>
  modelRuns.filter((one) => MODEL_RUN_RETRIED.includes(one.status)).map((one) => one.path);
