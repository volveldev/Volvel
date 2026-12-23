import { sql } from "@volvel/db";
import { MODEL_KIND, type ModelBody, type ModelTest, type ModelWriteMode } from "@volvel/manifest";
import type { Kernel } from "../kernel.js";
import { workspaceModelGraph } from "../models.js";
import { modelInputsChanged, startsOnInputs } from "../pipelines.js";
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
  /**
   * For a run that read by a column (decision 0019 §7): the window it read, from (included) to (not
   * included), both null for every row, and the highest value its table held after.
   */
  window: { by: string; from: string | null; to: string | null; watermark: string | null } | null;
  /** It was a full refresh: it read every row. */
  fullRefresh: boolean;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface DerivedTableFacts {
  writeMode: ModelWriteMode;
  mergeKey: string[];
  /** How the model reads only new rows, when it does (decision 0019). */
  incremental?: { by: string; lookback?: string | number };
  /** For a history: its current versions and its closed ones (decision 0020 §9). */
  versions?: { current: number; closed: number };
  /** The grain of its partitions, and how many it keeps, when it is partitioned (decision 0021). */
  partition?: "day" | "week" | "month";
  keep?: string;
  /** For an extract: the data source's table it copies (decision 0018; #527). */
  extract?: { source: string; table: string };
  tests: ModelTest[];
  /** Where the model is kept, in the words every screen uses (#489). */
  keptIn: "repository" | "console";
  /** It has not run in this workspace: its rows came with a copy, an import or a clone (#1182). */
  copied: boolean;
  /** An input changed after its last good run read it. */
  inputsChanged: boolean;
  /** That change does not start it: it is not known if it was read before the copy was made. */
  heldSinceCopy: boolean;
  /** The same, after an input was renamed (#1335). */
  heldAfterRename: boolean;
  /** Its table had rows before its first run, and a run would add them again (#1340). */
  heldForRows: boolean;
  /** The newest runs of the model, newest first: at most `RUNS_SHOWN`. */
  runs: DerivedRun[];
}

/** How many runs a table's page lists. The run log has every one. */
export const RUNS_SHOWN = 20;

/**
 * The resource of the model at a path, in SQL: its runs are found by it, so a renamed model keeps
 * those it ran under its old path. For a model that is gone, that of the last to run at the path.
 */
export const modelAt = (workspaceId: string, path: string) => sql<string | null>`coalesce(
  (select r.id from resource r
    where r.workspace_id = ${workspaceId} and r.kind = ${MODEL_KIND} and r.path = ${path}),
  (select g.resource_id from model_run g
    where g.workspace_id = ${workspaceId} and g.model_path = ${path} order by g.id desc limit 1))`;

/**
 * In SQL: whether the rows of the model's table came with a copy of its workspace, an import or a
 * clone, and the model has not run since (#1182). Such a table is not one that was never built.
 */
export const cameWithCopy = (id: ReturnType<typeof sql>) => sql<boolean>`(
  exists (select 1 from model_copied c where c.resource_id = ${id} and c.built)
  and not exists (select 1 from model_run g where g.resource_id = ${id}
    and g.status in ('succeeded', 'failed', 'tests_failed', 'blocked', 'cancelled')))`;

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
      "model_run.window_by",
      "model_run.window_from",
      "model_run.window_to",
      "model_run.watermark",
      "pipeline_run.full_refresh",
      "model_run.error",
      "model_run.created_at",
      "model_run.started_at",
      "model_run.finished_at",
      "pipeline_run.trigger_type",
      "pipeline_run.started_from",
    ])
    .where("model_run.workspace_id", "=", workspaceId)
    .where("model_run.resource_id", "=", modelAt(workspaceId, model))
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
      window: row.window_by
        ? {
            by: row.window_by,
            from: row.window_from,
            to: row.window_to,
            watermark: row.watermark,
          }
        : null,
      fullRefresh: row.full_refresh ?? false,
      error: row.error?.message ?? null,
      createdAt: new Date(row.created_at).toISOString(),
      startedAt: at(row.started_at),
      finishedAt: at(row.finished_at),
    };
  });
}

/** What a table's page says of its model's inputs. Nothing changed, when they cannot be read. */
async function inputsSaid(
  kernel: Kernel,
  workspaceId: string,
  path: string,
  body: Partial<ModelBody>,
) {
  // By the exact path: it is the model's own, and the caller followed the table's renames already.
  const found = await kernel.db
    .selectFrom("resource")
    .select(["id", "tenant_id"])
    .where("workspace_id", "=", workspaceId)
    .where("kind", "=", MODEL_KIND)
    .where("path", "=", path)
    .executeTakeFirst();
  const graph = found ? await workspaceModelGraph(kernel.db, workspaceId) : undefined;
  const inputs = graph?.models.find((one) => one.path === path)?.inputs.map((one) => one.name);
  const fact =
    found && inputs
      ? (
          await modelInputsChanged(kernel, workspaceId, found.tenant_id, [
            { id: found.id, path, inputs, appends: body.writeMode === "append" },
          ]).catch(() => undefined)
        )?.get(found.id)
      : undefined;
  return {
    inputsChanged: (fact?.changed.length ?? 0) > 0,
    heldSinceCopy: (fact?.heldSinceCopy ?? false) && startsOnInputs(body),
    heldAfterRename: (fact?.heldAfterRename ?? false) && startsOnInputs(body),
    heldForRows: (fact?.heldForRows ?? false) && startsOnInputs(body),
  };
}

/** The facts of the model at `model`, from its deployed body. */
export async function derivedTableFacts(
  kernel: Kernel,
  workspaceId: string,
  model: string,
  resource: { ownership: string; body: unknown; meta?: unknown } | undefined,
  /** For a history's table: its versions, counted by the caller in the data store. */
  versions?: (() => Promise<{ current: number; closed: number }>) | undefined,
): Promise<DerivedTableFacts> {
  const defined = (resource?.body ?? {}) as Partial<ModelBody>;
  const writeMode = defined.writeMode ?? "replace";
  return {
    writeMode,
    mergeKey: writeMode === "merge" || writeMode === "history" ? (defined.mergeKey ?? []) : [],
    ...(defined.incremental?.by
      ? {
          incremental: {
            by: defined.incremental.by,
            ...(defined.incremental.lookback !== undefined
              ? { lookback: defined.incremental.lookback }
              : {}),
          },
        }
      : {}),
    ...(writeMode === "history" && versions ? { versions: await versions() } : {}),
    // Partitions are cut on `incremental.by`: without it, a model has none (decision 0021 §1).
    ...(defined.incremental?.by && defined.partition
      ? { partition: defined.partition, ...(defined.keep ? { keep: defined.keep } : {}) }
      : {}),
    ...(defined.extract
      ? { extract: { source: defined.extract.source, table: defined.extract.table } }
      : {}),
    tests: defined.tests ?? [],
    // Where the model is kept: where it was last deployed from (#489).
    keptIn: resource
      ? keptInOf({
          ownership: resource.ownership,
          meta: (resource.meta ?? null) as { keptIn?: string } | null,
        })
      : "console",
    ...(await inputsSaid(kernel, workspaceId, model, defined)),
    copied:
      (
        await sql<{ copied: boolean }>`
          select ${cameWithCopy(sql`r.id`)} as copied from resource r
          where r.workspace_id = ${workspaceId} and r.kind = ${MODEL_KIND} and r.path = ${model}
        `.execute(kernel.db)
      ).rows[0]?.copied ?? false,
    runs: await modelRunsOf(kernel, workspaceId, model),
  };
}
