import type { ModelBody, ModelTest, ModelWriteMode } from "@volvel/manifest";
import type { Kernel } from "../kernel.js";
import { keptInOf } from "../resources.js";

/**
 * What a derived table's page says about the model that builds it (#408): how it writes, the
 * tests its runs hold the rows to, and the runs that wrote it. Read beside the table's detail,
 * so the page needs one request for its header and its tabs.
 */

/** One of a run's tests, as the runner records it (decision 0014, section 1). */
export interface DerivedTestResult {
  /** The test as the model declared it when the run started. */
  test: ModelTest;
  passed: boolean;
  /** How many rows failed it. */
  failing: number;
  /** A few of the rows that failed it, as they were written. */
  sample: Record<string, unknown>[];
}

/** One run of the model, as the table's history lists it (decision 0014, section 1). */
export interface DerivedRun {
  id: string;
  /** The pipeline run it is part of; null for one started on its own. */
  pipelineRunId: string | null;
  /** `waiting`, `queued`, `running`, `succeeded`, `failed`, `tests_failed`, `blocked`, `skipped`, `cancelled`. */
  status: string;
  /** `manual`, `schedule`, `inputs` or `retry`: its pipeline run's (#401). Null for a run with none. */
  trigger: string | null;
  /** `console`, `cli`, `api`, `assistant`, or `trigger` for a schedule or inputs changed. */
  from: string | null;
  writeMode: ModelWriteMode;
  /** What it wrote, by kind. Null for a run that wrote nothing. */
  rows: {
    inserted: number;
    updated: number;
    deleted: number;
    /** A history's versions closed for a change, and for a key no longer given (decision 0020 §8). */
    closed?: number;
    gone?: number;
  } | null;
  tests: DerivedTestResult[];
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface DerivedTableFacts {
  writeMode: ModelWriteMode;
  mergeKey: string[];
  tests: ModelTest[];
  /** Where the model is kept, in the words every screen uses (#489). */
  keptIn: "repository" | "console";
  /** The newest runs of the model, newest first: at most `RUNS_SHOWN`. */
  runs: DerivedRun[];
}

/** How many runs a table's page lists. The run log has every one. */
export const RUNS_SHOWN = 20;

/**
 * The runs of a model, newest first, from the runner's records (`model_run`, decision 0014):
 * the one place a derived table's page reads them from. The trigger and where a run came from
 * are its pipeline run's (#401): `trigger` is what started it (`manual`, `schedule`, `inputs`,
 * `retry`), and `from` where it was asked from (`console`, `cli`, `api`, `assistant`, `trigger`).
 */
export async function modelRunsOf(
  kernel: Kernel,
  workspaceId: string,
  model: string,
  limit = RUNS_SHOWN,
): Promise<DerivedRun[]> {
  const rows = await kernel.db
    .selectFrom("model_run")
    .leftJoin("pipeline_run", "pipeline_run.id", "model_run.pipeline_run_id")
    .select([
      "model_run.id",
      "model_run.pipeline_run_id",
      "model_run.status",
      "model_run.write_mode",
      "model_run.rows_inserted",
      "model_run.rows_updated",
      "model_run.rows_deleted",
      "model_run.rows_closed",
      "model_run.rows_gone",
      "model_run.tests",
      "model_run.error",
      "model_run.created_at",
      "model_run.started_at",
      "model_run.finished_at",
      "pipeline_run.trigger_type",
      "pipeline_run.started_from",
    ])
    .where("model_run.workspace_id", "=", workspaceId)
    .where("model_run.model_path", "=", model)
    // IDs are time-ordered (UUIDv7): newest first, as the index has them.
    .orderBy("model_run.id", "desc")
    .limit(limit)
    .execute();
  const at = (value: Date | null) => (value ? new Date(value).toISOString() : null);
  return rows.map((row) => {
    const wrote =
      row.rows_inserted !== null || row.rows_updated !== null || row.rows_deleted !== null;
    return {
      id: row.id,
      pipelineRunId: row.pipeline_run_id,
      status: row.status,
      trigger: row.trigger_type ?? null,
      from: row.started_from ?? null,
      writeMode: row.write_mode,
      rows: wrote
        ? {
            inserted: Number(row.rows_inserted ?? 0),
            updated: Number(row.rows_updated ?? 0),
            deleted: Number(row.rows_deleted ?? 0),
            ...(row.write_mode === "history"
              ? { closed: Number(row.rows_closed ?? 0), gone: Number(row.rows_gone ?? 0) }
              : {}),
          }
        : null,
      tests: (Array.isArray(row.tests) ? row.tests : []) as DerivedTestResult[],
      error: row.error?.message ?? null,
      createdAt: new Date(row.created_at).toISOString(),
      startedAt: at(row.started_at),
      finishedAt: at(row.finished_at),
    };
  });
}

/** The facts of the model at `model`, from its deployed body. */
export async function derivedTableFacts(
  kernel: Kernel,
  workspaceId: string,
  model: string,
  resource: { ownership: string; body: unknown; meta?: unknown } | undefined,
): Promise<DerivedTableFacts> {
  const defined = (resource?.body ?? {}) as Partial<ModelBody>;
  const writeMode = defined.writeMode ?? "replace";
  return {
    writeMode,
    mergeKey: writeMode === "merge" || writeMode === "history" ? (defined.mergeKey ?? []) : [],
    tests: defined.tests ?? [],
    // Where the model is kept: where it was last deployed from (#489).
    keptIn: resource
      ? keptInOf({
          ownership: resource.ownership,
          meta: (resource.meta ?? null) as { keptIn?: string } | null,
        })
      : "console",
    runs: await modelRunsOf(kernel, workspaceId, model),
  };
}
