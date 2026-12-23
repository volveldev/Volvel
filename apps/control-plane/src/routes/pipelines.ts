import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { sql } from "@volvel/db";
import { MODEL_KIND, type ModelBody, type ModelWriteMode, PATH_PATTERN } from "@volvel/manifest";
import { Type } from "typebox";
import { dayOf, type Slice, type SliceGrain, sliceOf, slicesOf } from "../kernel/backfill.js";
import { loadCatalog } from "../kernel/data/apply.js";
import { cameWithCopy, modelAt } from "../kernel/data/derived-facts.js";
import { rowEstimates } from "../kernel/data/enter.js";
import { badRequest, notFound } from "../kernel/errors.js";
import { instanceTriggersPaused } from "../kernel/execution/control.js";
import { findRun, runLogLines } from "../kernel/execution/run-view.js";
import { callerKey } from "../kernel/execution/runs.js";
import {
  checkedSchedule,
  mergedNextRuns,
  NEXT_RUNS_MOST,
  type ScheduleConfig,
  scheduleSeed,
} from "../kernel/execution/triggers.js";
import { type ModelWork, waitsForWorker } from "../kernel/execution/workers.js";
import { access, findWorkspace, type RequestContext } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { workspaceModelGraph, workspacePipelines } from "../kernel/models.js";
import { modelPartitions, PARTITIONS_MOST } from "../kernel/partitions.js";
import {
  cancelPipelineRun,
  checkPipelineRun,
  coveredBy,
  heldBy,
  type InputsFact,
  lastGoodRun,
  modelInputsChanged,
  retryPipelineRun,
  runModels,
  type StartedFrom,
  startsOnInputs,
} from "../kernel/pipelines.js";
import { pipelineTitleOf } from "../kernel/run-title.js";
import { PipelineSchema } from "./models.js";
import { PREVIEW_LIMIT } from "./preview-limit.js";
import {
  Id,
  iso,
  isoOrNull,
  NoContent,
  NullableString,
  NullableTime,
  pageArgs,
  Time,
  toPage,
  WorkspaceParams,
  WriteMode,
} from "./shared.js";

const ModelRunStatus = Type.Union(
  [
    Type.Literal("waiting"),
    Type.Literal("queued"),
    Type.Literal("running"),
    Type.Literal("succeeded"),
    Type.Literal("failed"),
    Type.Literal("tests_failed"),
    Type.Literal("blocked"),
    Type.Literal("skipped"),
    Type.Literal("cancelled"),
  ],
  {
    description:
      "`waiting` for the models it reads or for another run of itself, `queued`, `running`, " +
      "`succeeded`, `failed`, `tests_failed` (its rows were not kept), `blocked` (a model it " +
      "reads did not succeed), `skipped` (paused) or `cancelled`.",
  },
);
const PipelineStatus = Type.Union([
  Type.Literal("running"),
  Type.Literal("succeeded"),
  Type.Literal("failed"),
  Type.Literal("cancelled"),
]);
const RunError = Type.Union([
  Type.Object({
    code: Type.String(),
    message: Type.String(),
    stack: Type.Optional(
      Type.String({ description: "A code model's: the first lines of its code's stack." }),
    ),
    location: Type.Optional(
      Type.Object(
        { file: Type.String(), line: Type.Integer(), column: Type.Integer() },
        {
          description:
            "A code model's: where in its own file the failure was thrown, when the bundle carries its sources.",
        },
      ),
    ),
  }),
  Type.Null(),
]);

const Day = Type.String({
  pattern: "^\\d{4}-\\d{2}-\\d{2}$",
  description: "A day, `YYYY-MM-DD`.",
});
const Grain = Type.Union([Type.Literal("day"), Type.Literal("week"), Type.Literal("month")], {
  description: "`day`, `week` (Monday to Sunday) or `month`, cut at midnight UTC.",
});
const Range = Type.Object({ from: Day, to: Day, slice: Grain });

/** What a run would run, answered to a check (`check: true`) with nothing started (#530). */
const PlanSchema = Type.Object({
  range: Type.Union([Range, Type.Null()], {
    description:
      "A backfill's range as it would run: a partitioned model's widened to whole partitions. Null for a run that is not a backfill.",
  }),
  slices: Type.Integer({ description: "How many slices the range is cut into; 0 for no range." }),
  most: Type.Integer({
    description: "The most slices one backfill may have on this instance (`BACKFILL_SLICES_MOST`).",
  }),
  modelRuns: Type.Integer({
    description:
      "The model runs it would make, every slice counted, without the models that a pause holds or that it leaves out (`skips`).",
  }),
  words: Type.Union([Type.String(), Type.Null()], {
    description:
      "A backfill in words, as the assistant says it before one starts: paths and days are set in backticks. Null for a run that is not a backfill.",
  }),
  models: Type.Array(
    Type.Object({
      path: Type.String(),
      slices: Type.Union([Type.Integer(), Type.Null()], {
        description: "How many of its slices run; null for a model that runs once, whole.",
      }),
      pipeline: Type.String({
        description:
          "The pipeline it is in: its folder, empty at the top. A run of a pipeline runs its sub-pipelines' models too, so each says which it is in.",
      }),
      paused: Type.Boolean({ description: "A pause holds it, so it would be skipped." }),
      heldBy: Type.Union([Type.String(), Type.Null()], {
        description:
          "The pause that holds it: its own path, or the paused folder above it (a parent pipeline's pause holds its sub-pipelines). Null when none does.",
      }),
      skips: Type.Union([Type.String(), Type.Null()], {
        description:
          "Why the run leaves this model out, for a reason other than a pause: it adds rows, and its table had rows before its first run. Null when it runs.",
      }),
      window: Type.Union(
        [
          Type.Object({
            by: Type.String({ description: "The column it reads by." }),
            from: Type.String({ description: "The lowest value it reads, included." }),
            to: NullableString,
          }),
          Type.Null(),
        ],
        {
          description:
            "What a run of it now would read, and so rewrite: the rows whose `by` is from `from` (its table's highest value less the lookback; a partitioned model's, the start of that partition) to `to`, not included (now), each written as Postgres writes the column's type, by the same code the run reads its window with. `to` is null for an integer, and for an extract, which reads to its source snapshot's highest value. Null for a model that reads every row: one that is not incremental, a code model, a full refresh, or a first run. Null too for a backfill's slices, which `range` says.",
        },
      ),
      whole: Type.Boolean({
        description: "It reads every row and replaces its table whole: a replace with no window.",
      }),
      running: Type.Union([Type.Object({ pipelineRunId: Id, since: Time }), Type.Null()], {
        description:
          "A run of it queued or running now, and since when. One run of a model runs at a time, so this one would wait for it.",
      }),
      last: Type.Union(
        [
          Type.Object({
            written: Type.Integer({ description: "Rows it added, changed and removed." }),
            given: Type.Integer({ description: "Rows its SELECT gave." }),
            slice: Type.Union([Type.Object({ from: Day, to: Day }), Type.Null()]),
            grain: Type.Union([Grain, Type.Null()]),
            finishedAt: NullableTime,
          }),
          Type.Null(),
        ],
        {
          description:
            "Its last comparable run, as a guide: its last slice of the same grain, or else its last run that succeeded. Null when it has none.",
        },
      ),
      rowsReplaced: Type.Union([Type.Integer(), Type.Null()], {
        description:
          "For a full refresh of a model that adds rows on each run (`append`): about how many rows its table has now. The run replaces them all with what the SELECT gives, so a row that the SELECT no longer gives is deleted for good. Null for every other run: its table can be made again from what it reads.",
      }),
    }),
  ),
  running: Type.Boolean({
    description:
      "The model asked for, or a model of the pipeline, has a run queued or running now. A start is not refused: it waits for that run.",
  }),
  runningRun: Type.Union([Type.Object({ id: Id, since: Time }), Type.Null()], {
    description: "That run's pipeline run, and since when it has run.",
  }),
  pipelines: Type.Array(
    Type.Object({
      path: Type.String({ description: "Its folder, which is its path." }),
      title: Type.Union([Type.String(), Type.Null()], {
        description: "The title its `folder.yaml` gives it, or null.",
      }),
      parent: Type.Union([Type.String(), Type.Null()], {
        description: "The pipeline it is a sub-pipeline of, or null at the top.",
      }),
    }),
    {
      description:
        "Each pipeline the run's models are in, and every pipeline above them, in the order of the tree: the console groups the models by them.",
    },
  ),
});

export const PipelineRunSchema = Type.Object({
  id: Id,
  status: PipelineStatus,
  model: Type.String({
    description: "The model asked for: the run log's target. A pipeline's run: its first model.",
  }),
  models: Type.Array(Type.String(), {
    description: "The models asked for. A pipeline's run: each of its models, in run order.",
  }),
  downstream: Type.Boolean(),
  to: Type.Array(Type.String(), { description: "The models a run from here went to." }),
  upstream: Type.Boolean({
    description: "Every model the model asked for reads, directly or not, ran first.",
  }),
  pipeline: Type.Union([Type.String(), Type.Null()], {
    description:
      "A run of a whole pipeline: the folder whose models it ran, with the models of every folder under it (its sub-pipelines). A retry of it runs the models in that folder and under it then. Null for a run of models.",
  }),
  pipelineTitle: Type.Union([Type.String(), Type.Null()], {
    description:
      "A run of a whole pipeline: the title its folder's `folder.yaml` gave when the run started. The run is titled by it, with the pipeline's path beside it. Null for a run of models, and for a pipeline with no title.",
  }),
  trigger: Type.Union([
    Type.Literal("manual"),
    Type.Literal("schedule"),
    Type.Literal("inputs"),
    Type.Literal("retry"),
  ]),
  triggerDetail: Type.Record(Type.String(), Type.Unknown()),
  startedBy: Type.Object({ type: Type.String(), id: Type.Union([Type.String(), Type.Null()]) }),
  from: Type.Union(
    [
      Type.Literal("console"),
      Type.Literal("cli"),
      Type.Literal("api"),
      Type.Literal("assistant"),
      Type.Literal("trigger"),
    ],
    { description: "Where it was asked from." },
  ),
  retryOf: Type.Union([Id, Type.Null()]),
  fullRefresh: Type.Boolean({
    description:
      "It read every row of what each model reads, and replaced each table whole, whatever the model's write mode.",
  }),
  range: Type.Union([Range, Type.Null()], {
    description:
      "A backfill's range: its first and last days, both included, and the slice it was cut into. Each slice of an incremental model is a model run of its own. Null for a run that is not a backfill.",
  }),
  error: NullableString,
  bundleVersion: Type.Union([Type.Integer(), Type.Null()]),
  counts: Type.Record(Type.String(), Type.Integer(), {
    description: "Its model runs, per status.",
  }),
  createdAt: Time,
  finishedAt: NullableTime,
});

/** Null when nothing was kept: the run's tests failed and its write was rolled back. */
const Written = (description: string) =>
  Type.Union([Type.Integer(), Type.Null()], {
    description: `${description} Null when nothing was kept: its tests failed and the write was rolled back.`,
  });

const Rows = Type.Object({
  given: Type.Integer({ description: "Rows the SELECT gave, or a code model's code." }),
  inserted: Written("Rows added."),
  updated: Written("Rows changed."),
  deleted: Written("Rows removed."),
  closed: Type.Optional(
    Written("For a history: versions closed because their tracked values changed."),
  ),
  gone: Type.Optional(
    Written("For a history: versions closed because the SELECT no longer gave their key."),
  ),
  read: Type.Record(Type.String(), Type.Integer(), {
    description:
      "How many rows of each input the run read, by its path. A row read more than once is counted once.",
  }),
});

/** For an incremental model's run: the window it read (decision 0019). */
const RunWindow = Type.Union(
  [
    Type.Object({
      by: Type.String({ description: "The column it read by." }),
      from: NullableString,
      to: NullableString,
      watermark: NullableString,
    }),
    Type.Null(),
  ],
  {
    description:
      "For an incremental model: the rows it read, those whose `by` is from `from` (included) to `to` (not included), each written as Postgres writes the column's type. `from` is null when it read every row up to `to`: its first run, or a full refresh. `to` is null for an integer, read to the newest row. For an extract by an integer, `to` is the highest value in the source's snapshot, included, and null until its worker has read it. `watermark` is the highest value of `by` its table held after the write. Null for a model that is not incremental, and for a run that did not get as far as reading.",
  },
);

/** For an extract's run: the source table its worker read, and how (decision 0018, 0023 §5). */
const RunSnapshot = Type.Union(
  [
    Type.Object({
      source: Type.String({ description: "The data source's path." }),
      table: Type.String({ description: "The table read, by its name in the source's schema." }),
      at: NullableString,
      rows: Type.Union([Type.Integer(), Type.Null()]),
      isolation: Type.Optional(
        Type.String({
          description:
            "How the read was one moment, where the database chose (decision 0023 §5): SQL Server's `snapshot`, `read committed snapshot` or `read committed`. Absent for Postgres, whose read is always one snapshot.",
        }),
      ),
      note: Type.Optional(
        Type.String({
          description:
            "What the run says of its read, when it was not one moment: a SQL Server database that allows no snapshot read, with what to ask of its administrator.",
        }),
      ),
    }),
    Type.Null(),
  ],
  {
    description:
      "For an extract: the source table its worker read, the source's clock when the snapshot was taken (`at`, as the source wrote it) and the rows it gave. `at` and `rows` are null until the worker has read them. Null for a model that is not an extract.",
  },
);

export const ModelRunSchema = Type.Object({
  id: Id,
  pipelineRunId: Type.Union([Id, Type.Null()]),
  path: Type.String({ description: "The model's path when it ran." }),
  table: Type.String({ description: "Its derived table's path." }),
  position: Type.Integer(),
  slice: Type.Union(
    [
      Type.Object({
        at: Type.Integer({ description: "Its place in the range, from 0, oldest first." }),
        from: Day,
        to: { ...Day, description: "Its last day, included." },
      }),
      Type.Null(),
    ],
    {
      description:
        "In a backfill, the slice of the range it read: its window is these days, with no lookback. Null for a run of the whole model.",
    },
  ),
  status: ModelRunStatus,
  after: Type.Array(Id, {
    description: "The model runs of its pipeline run whose tables it reads.",
  }),
  waitingFor: Type.Union([Id, Type.Null()], {
    description: "Another run of the same model it waits behind.",
  }),
  waitsForWorker: Type.Optional(
    Type.String({
      description:
        "On one run, while the model waits for a worker to read its data source or run its code: why none has taken it yet, in words.",
    }),
  ),
  writeMode: WriteMode,
  reads: Type.Union(
    [
      Type.Object({
        key: Type.Array(Type.String(), {
          description:
            "The key it merged on, or a history's key; empty for a replace or an append.",
        }),
        by: Type.Union([Type.String(), Type.Null()], {
          description:
            "The column an incremental model read new rows by; null for one that reads every row.",
        }),
        lookback: Type.Union([Type.String(), Type.Number(), Type.Null()], {
          description:
            "Its lookback as the model said it (`2 days`, `1000`); null when it is not incremental or said none (a day, for a time or a day).",
        }),
        partition: Type.Union(
          [Type.Literal("day"), Type.Literal("week"), Type.Literal("month"), Type.Null()],
          {
            description:
              "A partitioned model's grain (decision 0021): its window covers whole partitions. Null for one that is not partitioned.",
          },
        ),
      }),
      Type.Null(),
    ],
    {
      description:
        "How the run read and wrote, as its model said when it started (#625): said as it happened, not as the model says now. Null for a run made before 0.12.",
    },
  ),
  statement: NullableString,
  rows: Type.Union([Rows, Type.Null()]),
  tests: Type.Union([Type.Array(Type.Unknown()), Type.Null()]),
  inputMarks: Type.Union([Type.Record(Type.String(), Type.Integer()), Type.Null()]),
  window: RunWindow,
  snapshot: RunSnapshot,
  error: RunError,
  work: Type.Union(
    [
      Type.Object({
        runId: Id,
        status: Type.String({
          description:
            "`queued` while no worker has taken it (Waiting for a worker), `running`, `succeeded`, `failed` or `cancelled`.",
        }),
        pool: NullableString,
        attempt: Type.Integer(),
        maxAttempts: Type.Integer(),
      }),
      Type.Null(),
    ],
    {
      description:
        "A code model's: the run its code runs in on a worker of `pool` (decision 0017). Its log is `…/models/:modelRunId/logs`. Null for a SQL model.",
    },
  ),
  createdAt: Time,
  startedAt: NullableTime,
  finishedAt: NullableTime,
});

/** How many next runs a model's status lists. */
const NEXT_RUNS_COUNT = 5;

/**
 * A model's next runs from its registered schedules: each from the time it holds, then as the
 * scheduler goes on from there, so the first is the soonest a schedule holds.
 */
function registeredNextRuns(
  rows: { resource_id: string; node_id: string; next_fire_at: Date | null; config: unknown }[],
): Date[] {
  const schedules = rows.flatMap((row) => {
    const config = (typeof row.config === "string" ? JSON.parse(row.config) : row.config) as
      | (Partial<ScheduleConfig> & { key?: string })
      | null;
    if (!row.next_fire_at || typeof config?.cron !== "string") return [];
    return [
      {
        cron: config.cron,
        ...(config.timezone ? { timezone: config.timezone } : {}),
        // Its `H` as the scheduler fixes it.
        seed: scheduleSeed(row.resource_id, config.key || row.node_id),
        from: row.next_fire_at,
      },
    ];
  });
  try {
    return mergedNextRuns(schedules, NEXT_RUNS_COUNT);
  } catch {
    // A registered schedule was usable when it was deployed; if one no longer is, the times held.
    return rows
      .flatMap((row) => (row.next_fire_at ? [row.next_fire_at] : []))
      .sort((a, b) => a.getTime() - b.getTime())
      .slice(0, 1);
  }
}

/** Where a request came from: the CLI says so, the console comes with its session. */
function fromOf(ctx: RequestContext, headers: Record<string, unknown>): StartedFrom {
  if (headers["x-volvel-client"] === "cli") return "cli";
  if (ctx.principal.memberSessionId) return "console";
  return "api";
}

interface PipelineRow {
  id: string;
  status: string;
  model_path: string;
  models: string[];
  downstream: boolean;
  to_models: string[];
  upstream: boolean;
  pipeline: string | null;
  trigger_type: string;
  trigger_detail: Record<string, unknown>;
  started_by_type: string;
  started_by_id: string | null;
  started_from: string;
  retry_of: string | null;
  full_refresh: boolean;
  range_from: Date | string | null;
  range_to: Date | string | null;
  slice: SliceGrain | null;
  error: { message: string } | null;
  version: number | null;
  counts: Record<string, number> | null;
  created_at: Date;
  finished_at: Date | null;
}

const toPipelineRun = (row: PipelineRow) => ({
  id: row.id,
  status: row.status as "running",
  model: row.model_path,
  models: row.models,
  downstream: row.downstream,
  to: row.to_models,
  upstream: row.upstream,
  pipeline: row.pipeline,
  pipelineTitle: pipelineTitleOf(row),
  trigger: row.trigger_type as "manual",
  triggerDetail: row.trigger_detail,
  startedBy: { type: row.started_by_type, id: row.started_by_id },
  from: row.started_from as StartedFrom,
  retryOf: row.retry_of,
  fullRefresh: row.full_refresh,
  range:
    row.range_from && row.range_to && row.slice
      ? { from: dayOf(row.range_from), to: dayOf(row.range_to), slice: row.slice }
      : null,
  error: row.error?.message ?? null,
  bundleVersion: row.version === null ? null : Number(row.version),
  counts: Object.fromEntries(
    Object.entries(row.counts ?? {}).map(([key, value]) => [key, Number(value)]),
  ),
  createdAt: iso(row.created_at),
  finishedAt: isoOrNull(row.finished_at),
});

const toModelRun =
  (slices: Slice[]) =>
  (row: {
    id: string;
    pipeline_run_id: string | null;
    model_path: string;
    table_path: string;
    position: number;
    slice: number | null;
    status: string;
    after: string[];
    waiting_for: string | null;
    write_mode: string;
    statement: string | null;
    rows_given: string | null;
    rows_inserted: string | null;
    rows_updated: string | null;
    rows_deleted: string | null;
    rows_closed: string | null;
    rows_gone: string | null;
    rows_read: Record<string, number> | null;
    tests: unknown;
    input_marks: Record<string, number> | null;
    window_from: string | null;
    window_to: string | null;
    watermark: string | null;
    window_by: string | null;
    reads: {
      key: string[];
      by: string | null;
      lookback: string | number | null;
      partition: "day" | "week" | "month" | null;
    } | null;
    snapshot: {
      source: string;
      table: string;
      at: string | null;
      rows: number | null;
      isolation?: string;
      note?: string;
    } | null;
    error: {
      code: string;
      message: string;
      stack?: string;
      location?: { file: string; line: number; column: number };
    } | null;
    run_id: string | null;
    work_status: string | null;
    work_pool: string | null;
    work_attempt: number | null;
    work_max_attempts: number | null;
    created_at: Date;
    started_at: Date | null;
    finished_at: Date | null;
  }) => ({
    id: row.id,
    pipelineRunId: row.pipeline_run_id,
    path: row.model_path,
    table: row.table_path,
    position: Number(row.position),
    slice: sliceOf(slices, row.slice),
    status: row.status as "waiting",
    after: row.after,
    waitingFor: row.waiting_for,
    writeMode: row.write_mode as ModelWriteMode,
    reads: row.reads
      ? {
          key: row.reads.key ?? [],
          by: row.reads.by ?? null,
          lookback: row.reads.lookback ?? null,
          partition: row.reads.partition ?? null,
        }
      : null,
    statement: row.statement,
    rows:
      row.rows_given === null
        ? null
        : {
            given: Number(row.rows_given),
            ...(row.rows_inserted === null && row.rows_updated === null && row.rows_deleted === null
              ? { inserted: null, updated: null, deleted: null }
              : {
                  inserted: Number(row.rows_inserted ?? 0),
                  updated: Number(row.rows_updated ?? 0),
                  deleted: Number(row.rows_deleted ?? 0),
                }),
            // A history's closes (decision 0020 §8): opened is `inserted`, changed in place `updated`.
            ...(row.write_mode === "history"
              ? {
                  closed: row.rows_closed === null ? null : Number(row.rows_closed),
                  gone: row.rows_gone === null ? null : Number(row.rows_gone),
                }
              : {}),
            read: row.rows_read ?? {},
          },
    tests: Array.isArray(row.tests) ? row.tests : null,
    inputMarks: row.input_marks,
    window: row.window_by
      ? { by: row.window_by, from: row.window_from, to: row.window_to, watermark: row.watermark }
      : null,
    snapshot: row.snapshot
      ? {
          source: row.snapshot.source,
          table: row.snapshot.table,
          at: row.snapshot.at ?? null,
          rows: row.snapshot.rows ?? null,
          ...(row.snapshot.isolation ? { isolation: row.snapshot.isolation } : {}),
          ...(row.snapshot.note ? { note: row.snapshot.note } : {}),
        }
      : null,
    error: row.error,
    work:
      row.run_id && row.work_status
        ? {
            runId: row.run_id,
            status: row.work_status,
            pool: row.work_pool,
            attempt: Number(row.work_attempt ?? 0),
            maxAttempts: Number(row.work_max_attempts ?? 1),
          }
        : null,
    createdAt: iso(row.created_at),
    startedAt: isoOrNull(row.started_at),
    finishedAt: isoOrNull(row.finished_at),
  });

/** The model runs of a pipeline run that wait for a worker, each with why none has taken it. */
async function workerWaits(db: Kernel["db"], pipelineRunId: string): Promise<Map<string, string>> {
  const waiting = await sql<{
    id: string;
    tenant_id: string;
    workspace_id: string;
    pool: string | null;
    connector: string | null;
    work: ModelWork;
  }>`
    select m.id, m.tenant_id, m.workspace_id, r.pool, null as connector, 'run' as work
    from model_run m join run r on r.model_run_id = m.id
    where m.pipeline_run_id = ${pipelineRunId} and r.status = 'queued' and r.started_at is null
    union all
    select m.id, m.tenant_id, m.workspace_id, t.pool, t.connector, 'extract'
    from model_run m join task t on t.subject = m.id::text and t.kind = 'extract'
    where m.pipeline_run_id = ${pipelineRunId} and t.status = 'queued'
  `.execute(db);
  // Many models of a run wait for the same: each question is asked once.
  const said = new Map<string, Promise<string>>();
  const words = waiting.rows.map(async (one) => {
    const key = JSON.stringify([one.pool, one.connector, one.work]);
    const at = {
      tenantId: one.tenant_id,
      workspaceId: one.workspace_id,
      pool: one.pool,
      connector: one.connector,
    };
    const asked = said.get(key) ?? waitsForWorker(db, at, one.work);
    said.set(key, asked);
    return [one.id, await asked] as const;
  });
  return new Map(await Promise.all(words));
}

/** Model runs, each with the worker run a code model's code runs in (decision 0017 §4). */
const modelRunRows = (db: Kernel["db"]) =>
  db
    .selectFrom("model_run")
    .leftJoin("run as work", "work.id", "model_run.run_id")
    .selectAll("model_run")
    .select([
      "work.status as work_status",
      "work.pool as work_pool",
      "work.attempt as work_attempt",
      "work.max_attempts as work_max_attempts",
    ]);

/**
 * Running models (decision 0014, #401): a run by hand, with what reads it or to chosen models;
 * the pipeline runs and their model runs; cancel and retry; pausing a model or a folder; and each
 * model's status for the graph, Build › Pipelines and the editor.
 */
export const pipelineRoutes =
  (kernel: Kernel): FastifyPluginAsyncTypebox =>
  async (app) => {
    const db = kernel.db;
    const base = "/tenants/:t/workspaces/:w";

    /** Pipeline runs of a workspace, with their version and their model runs counted. */
    const pipelineRows = (w: string) =>
      sql<PipelineRow>`
        select p.*, b.version,
          (select jsonb_object_agg(status, n) from (
            select m.status, count(*) as n from model_run m where m.pipeline_run_id = p.id group by m.status
          ) c) as counts
        from pipeline_run p left join bundle b on b.id = p.bundle_id
        where p.workspace_id = ${w}`;

    /**
     * The pipelines a check's models are in, and those above them, with their titles: the
     * console's confirmation groups the models by them (decision 0031 §7).
     */
    const planPipelines = async (w: string, models: readonly { pipeline: string }[]) => {
      const folders = [...new Set(models.map((one) => one.pipeline))];
      const all = await workspacePipelines(db, w, folders);
      return all
        .filter((one) => folders.some((folder) => coveredBy(folder, one.path)))
        .map((one) => ({ path: one.path, title: one.title, parent: one.parent }));
    };

    const onePipelineRun = async (w: string, id: string) => {
      const found = await sql<PipelineRow>`${pipelineRows(w)} and p.id = ${id}`.execute(db);
      const row = found.rows[0];
      if (!row) throw notFound("The pipeline run");
      return toPipelineRun(row);
    };

    /** About how many rows the table of each append model among these holds, by the model's path. */
    const rowsOfAppends = async (at: { t: string; w: string }, paths: string[]) => {
      const appends = await kernel.db
        .selectFrom("resource")
        .select("path")
        .where("workspace_id", "=", at.w)
        .where("kind", "=", MODEL_KIND)
        .where("path", "in", paths.length > 0 ? paths : [""])
        .where(sql<string>`body->>'writeMode'`, "=", "append")
        .execute();
      if (appends.length === 0) return new Map<string, number>();
      const store = await kernel.data.forTenant(at.t);
      const tables = (await loadCatalog(store.owner, at.w)).filter(
        (table) => table.status === "active" && appends.some((one) => one.path === table.name),
      );
      const rows = await rowEstimates(
        kernel,
        at,
        tables.map((table) => table.physicalName),
      );
      return new Map(tables.map((table) => [table.name, rows.get(table.physicalName) ?? 0]));
    };

    app.post(
      `${base}/models/run`,
      {
        config: { access: access.workspace("model_run:write") },
        schema: {
          summary:
            "Run a model, with what it reads or what reads it, or to chosen models; run a pipeline; or backfill a range",
          description:
            "Starts a pipeline run of a deployed model. With `downstream`, every model that reads " +
            "it, directly or not, runs after it. With `upstream`, every model it reads, directly " +
            "or not, extracts included, runs before it (tables that are not models are read as " +
            "they are); with both, the whole line through it. With `to`, only the models on a " +
            "path from it to those named; it goes with neither `downstream` nor `upstream`.\n\n" +
            "With `pipeline` (a folder's path) in place of `model`, every deployed model in that " +
            "folder and in every folder under it (its sub-pipelines) runs, in one pipeline run, " +
            "in the order they read each other across all of them: a parent's model that reads " +
            "a sub-pipeline's model runs after it, and the other way round. A model of it that " +
            "reads a model outside the folder does not run that one: it reads its table as it " +
            "is. With `downstream`, the models outside it that read its models run after them. " +
            "A paused model of the pipeline, or a model of a paused sub-pipeline, is skipped, " +
            "and a check says so, with the pause that holds it (`heldBy`). A pipeline takes no " +
            "`upstream` or `to`. With `range`, a backfill of the pipeline and its " +
            "sub-pipelines, in one pipeline run: each of their models that reads by a time or a " +
            "day runs the range's slices, in the order they read each other, and the rest run " +
            "once, after the last slice of what they read. A pipeline with no such model is " +
            "refused.\n\n" +
            "Each model runs once the models it reads in the same run have " +
            "succeeded; one that reads a model that did not is Blocked. A run started by a " +
            "person always runs, even when one is waiting or the model is paused. The CLI says " +
            "it is the CLI in the `x-volvel-client` header, and the run records it.\n\n" +
            "The same request with the same `idempotencyKey` answers 200 with the first pipeline run. The " +
            "key counts for all models and pipelines of the workspace: a different request with " +
            "it is refused with 409, and nothing starts.\n\n" +
            "With `range`, a backfill: `range.from` and `range.to` are days, both included, and the range is " +
            "cut into `slice`s (a day unless it says `week` or `month`). Only an incremental " +
            "model that reads by a timestamp or a date is backfilled. Each slice is a model run " +
            "whose window is the slice, with no lookback, oldest first, one after another; a " +
            "slice that does not succeed blocks the slices after it. With `downstream`, an " +
            "incremental model that reads it runs the same slices, and one that is not runs once " +
            "after the last. A range with more slices than `BACKFILL_SLICES_MOST` (366 unless " +
            "the instance says otherwise) is refused.\n\n" +
            "A partitioned model is backfilled by its partitions (decision 0021): its slice is " +
            "its grain, which `slice` may leave out and may not change, and the range is widened " +
            "to whole partitions. A range before what its `keep` keeps is refused.\n\n" +
            "With `check`, nothing starts: the request is checked as a start would be, refused " +
            "in the same words, and answered (200) with what it would run: the range as it " +
            "would run, its slices, each model with how many of its slices run, and the rows " +
            "the model's last comparable run wrote, as a guide. Each model says what a run of it " +
            "now would rewrite: its `window`, worked out as the run works it out, or `whole` for " +
            "a table replaced whole. A model with a run queued or running says so in `running`: " +
            "one run of a model runs at a time, so a start waits for it. Each model says the " +
            "pipeline it is in (`pipeline`), and `pipelines` lists those pipelines and the ones " +
            "above them, with their titles, so a run of a pipeline is shown by sub-pipeline.",
          tags: ["pipelines"],
          params: WorkspaceParams,
          body: Type.Object({
            model: Type.Optional(
              Type.String({
                pattern: PATH_PATTERN,
                maxLength: 255,
                description: "The model to run, by path. Not with `pipeline`.",
              }),
            ),
            pipeline: Type.Optional(
              Type.String({
                pattern: PATH_PATTERN,
                maxLength: 255,
                description:
                  "A pipeline to run whole, by its folder's path: each of its models and its sub-pipelines' models, in run order. With `range`, a backfill of them all. Not with `model`.",
              }),
            ),
            downstream: Type.Optional(
              Type.Boolean({
                description: "Also every model that reads it, directly or not, after it.",
              }),
            ),
            upstream: Type.Optional(
              Type.Boolean({
                description:
                  "Also every model it reads, directly or not, extracts included, before it. Not with `to`, `range` or `pipeline`.",
              }),
            ),
            to: Type.Optional(
              Type.Array(Type.String({ pattern: PATH_PATTERN, maxLength: 255 }), {
                minItems: 1,
                maxItems: 50,
                description: "The models to run to, by path.",
              }),
            ),
            range: Type.Optional(
              Type.Object(
                {
                  from: { ...Day, description: "The range's first day, `YYYY-MM-DD`." },
                  to: { ...Day, description: "The range's last day, `YYYY-MM-DD`, included." },
                },
                { description: "A backfill's range: its first and last days, both included." },
              ),
            ),
            slice: Type.Optional(Grain),
            idempotencyKey: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
            full: Type.Optional(
              Type.Boolean({
                description:
                  "A full refresh: each model reads every row, and its table is replaced whole, whatever its write mode. For an incremental model after a change to its SQL; past `MODEL_ROWS_MOST` rows it fails, and the model is backfilled instead.",
              }),
            ),
            check: Type.Optional(
              Type.Boolean({
                description:
                  "Start nothing: check the request, and say what it would run. The console's backfill dialog says it before a backfill starts.",
              }),
            ),
          }),
          response: {
            200: Type.Union([
              Type.Object({ plan: PlanSchema }, { description: "A check." }),
              Type.Object(
                { pipelineRun: PipelineRunSchema },
                { description: "A repeat: the first run of its `idempotencyKey`." },
              ),
            ]),
            201: Type.Object({ pipelineRun: PipelineRunSchema }),
          },
        },
      },
      async ({ ctx, params, body, headers }, reply) => {
        await findWorkspace(kernel, params.t, params.w);
        const from = fromOf(ctx, headers);
        if (!body.range && body.slice) {
          throw badRequest("`slice` is for a backfill, which gives its days in `range`.");
        }
        // Left out, the slice is a partitioned model's grain, or a day (decision 0021 §3).
        const range = body.range
          ? {
              from: body.range.from,
              to: body.range.to,
              ...(body.slice ? { slice: body.slice } : {}),
            }
          : undefined;
        const toModels = body.to;
        // A model, or a pipeline: the kernel refuses both, or neither, in words (#673).
        const asked = {
          models: body.model !== undefined ? [body.model] : [],
          ...(body.pipeline !== undefined ? { pipeline: body.pipeline } : {}),
          ...(body.upstream ? { upstream: true } : {}),
        };
        if (body.check) {
          const plan = await checkPipelineRun(kernel, {
            workspaceId: params.w,
            ...asked,
            ...(body.downstream ? { downstream: true } : {}),
            ...(toModels ? { to: toModels } : {}),
            ...(range ? { range } : {}),
            trigger: { type: "manual" },
            startedBy: { type: ctx.principal.type, id: ctx.principal.id },
            from,
            ...(body.full ? { fullRefresh: true } : {}),
          });
          const replaced = body.full
            ? await rowsOfAppends(
                { t: params.t, w: params.w },
                plan.models.filter((one) => !one.paused).map((one) => one.path),
              )
            : new Map<string, number>();
          // A check is asked with a body, so it is a POST, and it leaves nothing behind.
          ctx.mutated = true;
          return reply.code(200).send({
            plan: {
              ...plan,
              models: plan.models.map((one) => ({
                ...one,
                running: one.running
                  ? { pipelineRunId: one.running.pipelineRunId, since: iso(one.running.since) }
                  : null,
                last: one.last ? { ...one.last, finishedAt: isoOrNull(one.last.finishedAt) } : null,
                rowsReplaced: replaced.get(one.path) ?? null,
              })),
              runningRun: plan.runningRun
                ? { id: plan.runningRun.id, since: iso(plan.runningRun.since) }
                : null,
              pipelines: await planPipelines(params.w, plan.models),
            },
          });
        }
        let id = "";
        // The caller's key, kept apart from everyone else's and from a schedule's own.
        const idempotencyKey = callerKey(
          "api",
          ctx.principal.id ?? ctx.principal.type,
          body.idempotencyKey,
        );
        let repeated = false;
        await ctx.mutate(async (_trx, audit) => {
          const run = await runModels(kernel, {
            workspaceId: params.w,
            ...asked,
            ...(body.downstream ? { downstream: true } : {}),
            ...(toModels ? { to: toModels } : {}),
            ...(range ? { range } : {}),
            trigger: { type: "manual" },
            startedBy: { type: ctx.principal.type, id: ctx.principal.id },
            from,
            idempotencyKey,
            ...(body.full ? { fullRefresh: true } : {}),
          });
          id = run.id;
          repeated = run.existing;
          await audit({
            action: "pipeline_run.started",
            targetType: "pipeline_run",
            targetId: id,
            tenantId: params.t,
            workspaceId: params.w,
            details: {
              ...(body.model !== undefined ? { model: body.model } : {}),
              ...(body.pipeline !== undefined ? { pipeline: body.pipeline } : {}),
              ...(body.upstream ? { upstream: true } : {}),
              ...(body.downstream ? { downstream: true } : {}),
              ...(toModels ? { to: toModels } : {}),
              ...(range ? { range } : {}),
              ...(body.full ? { full: true } : {}),
              from,
              repeated,
            },
          });
        });
        return reply
          .code(repeated ? 200 : 201)
          .send({ pipelineRun: await onePipelineRun(params.w, id) });
      },
    );

    app.get(
      `${base}/pipeline-runs`,
      {
        config: { access: access.workspace("model_run:read") },
        schema: {
          summary: "Pipeline runs, newest first",
          description:
            "One for each start of one or more models. `model`, `table` and `folder` match a " +
            "pipeline run any of whose model runs is of that model, wrote that derived table, or " +
            "is of a model in that folder. `backfill: true` keeps only backfills (a run with a " +
            "`range`): the backfill sheet's last backfill is the first of these.",
          tags: ["pipelines"],
          params: WorkspaceParams,
          querystring: Type.Object({
            model: Type.Optional(Type.String({ maxLength: 255 })),
            table: Type.Optional(Type.String({ maxLength: 255 })),
            folder: Type.Optional(Type.String({ maxLength: 255 })),
            status: Type.Optional(PipelineStatus),
            backfill: Type.Optional(
              Type.Boolean({ description: "Only backfills: runs with a `range`." }),
            ),
            limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
            cursor: Type.Optional(Type.String()),
          }),
          response: {
            200: Type.Object({
              items: Type.Array(PipelineRunSchema),
              nextCursor: NullableString,
            }),
          },
        },
      },
      async ({ params, query }) => {
        await findWorkspace(kernel, params.t, params.w);
        const args = pageArgs(query);
        const of = (condition: ReturnType<typeof sql>) =>
          sql`and exists (select 1 from model_run m where m.pipeline_run_id = p.id and ${condition})`;
        const rows = await sql<PipelineRow>`${pipelineRows(params.w)}
          ${query.model ? of(sql`m.resource_id = ${modelAt(params.w, query.model)}`) : sql``}
          ${query.table ? of(sql`m.table_path = ${query.table}`) : sql``}
          ${query.folder ? of(sql`starts_with(m.model_path, ${`${query.folder}/`})`) : sql``}
          ${query.status ? sql`and p.status = ${query.status}` : sql``}
          ${query.backfill ? sql`and p.range_from is not null` : sql``}
          ${args.after ? sql`and p.id < ${args.after}` : sql``}
          order by p.id desc limit ${args.limit + 1}`.execute(db);
        return toPage(rows.rows, args, (row) => row.id, toPipelineRun);
      },
    );

    app.get(
      `${base}/pipeline-runs/:id`,
      {
        config: { access: access.workspace("model_run:read") },
        schema: {
          summary: "A pipeline run and each model's run in it",
          description: "Its model runs in the order they run.",
          tags: ["pipelines"],
          params: Type.Object({ t: Id, w: Id, id: Id }),
          response: {
            200: Type.Object({
              pipelineRun: PipelineRunSchema,
              modelRuns: Type.Array(ModelRunSchema),
            }),
          },
        },
      },
      async ({ params }) => {
        const pipelineRun = await onePipelineRun(params.w, params.id);
        const models = await modelRunRows(db)
          .where("model_run.pipeline_run_id", "=", params.id)
          .orderBy("model_run.position")
          .execute();
        const range = pipelineRun.range;
        const slices = range ? slicesOf(range) : [];
        const waits = await workerWaits(kernel.db, params.id);
        const shown = models.map(toModelRun(slices));
        return {
          pipelineRun,
          modelRuns: shown.map((one) => {
            const waitsForWorker = waits.get(one.id);
            return waitsForWorker ? { ...one, waitsForWorker } : one;
          }),
        };
      },
    );

    app.get(
      `${base}/pipeline-runs/:id/models/:modelRunId/logs`,
      {
        config: { access: access.workspace("model_run:read") },
        schema: {
          summary: "A code model run's log lines, oldest first",
          description:
            "What its code logged on the worker, each attempt's, with what it was served masked " +
            "(decision 0017). Pass the last `seq` you have as `after` to read only what is new. A " +
            "SQL model's run has none.",
          tags: ["pipelines"],
          params: Type.Object({ t: Id, w: Id, id: Id, modelRunId: Id }),
          querystring: Type.Object({
            after: Type.Optional(Type.Integer({ minimum: 0 })),
            limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000, default: 500 })),
          }),
          response: {
            200: Type.Object(
              {
                items: Type.Array(
                  Type.Object({
                    seq: Type.Integer(),
                    attempt: Type.Integer(),
                    time: Time,
                    level: Type.String(),
                    message: Type.String(),
                    fields: Type.Record(Type.String(), Type.Unknown()),
                  }),
                ),
                done: Type.Boolean({
                  description: "True when its code has ended and nothing more will come.",
                }),
              },
              {
                description:
                  "At most `limit` lines, after `after`. The list has no cursor: pass the last `seq` you have as `after` to read the lines past it.",
              },
            ),
          },
        },
      },
      async ({ params, query }) => {
        await findWorkspace(kernel, params.t, params.w);
        const found = await db
          .selectFrom("model_run")
          .select("run_id")
          .where("id", "=", params.modelRunId)
          .where("pipeline_run_id", "=", params.id)
          .where("workspace_id", "=", params.w)
          .executeTakeFirst();
        if (!found) throw notFound("The model run");
        if (!found.run_id) return { items: [], done: true };
        const run = await findRun(kernel, params.w, found.run_id).catch(() => undefined);
        // Its run was let go by retention before its model run: nothing more is kept.
        if (!run) return { items: [], done: true };
        return runLogLines(kernel, run, { after: query.after, limit: query.limit ?? 500 });
      },
    );

    app.post(
      `${base}/pipeline-runs/:id/cancel`,
      {
        config: { access: access.workspace("model_run:write") },
        schema: {
          summary: "Cancel a pipeline run",
          description:
            "Its model runs that wait or are queued are canceled now. A running one has its " +
            "statement canceled: its transaction rolls back, and its table keeps the rows it had. " +
            "One that has ended is left as it is.",
          tags: ["pipelines"],
          params: Type.Object({ t: Id, w: Id, id: Id }),
          response: { 200: Type.Object({ pipelineRun: PipelineRunSchema }) },
        },
      },
      async ({ ctx, params }) => {
        await onePipelineRun(params.w, params.id);
        // The entry is written with the cancel, before anything is waited for. One that had ended is
        // left as it was: nothing changed and nothing is recorded, which the one write path refuses
        // as a change with no entry (#786), so that transaction is given up.
        const hadEnded = new Error("The pipeline run had ended.");
        await cancelPipelineRun(kernel, params.id, (change) =>
          ctx.mutate(async (trx, audit) => {
            const done = await change(trx);
            if (done === undefined) throw hadEnded;
            await audit({
              action: "pipeline_run.cancelled",
              targetType: "pipeline_run",
              targetId: params.id,
              tenantId: params.t,
              workspaceId: params.w,
            });
            return done;
          }),
        ).catch((error) => {
          if (error !== hadEnded) throw error;
          ctx.mutated = true;
        });
        return { pipelineRun: await onePipelineRun(params.w, params.id) };
      },
    );

    app.post(
      `${base}/pipeline-runs/:id/retry`,
      {
        config: { access: access.workspace("model_run:write") },
        schema: {
          summary: "Run a pipeline run's models again",
          description:
            "Starts a new pipeline run that says which run it retries. With no body, the same " +
            'models, asked for the same way. With `only: "failed"`, the models of the run that ' +
            "failed, failed their tests, were blocked or were canceled. With `model`, that model " +
            "of the run alone, or with `downstream` every model of the run that reads it, " +
            "directly or not; with `slice` too, that slice of a backfill alone, or with " +
            "`downstream` the same slice of the models that read it. A backfill's retry keeps " +
            'its range and slice: with `only: "failed"` it runs only the slices that did not ' +
            "succeed. Nothing is copied from the run: each model reads its inputs again. " +
            "Refused for one that has not ended.",
          tags: ["pipelines"],
          params: Type.Object({ t: Id, w: Id, id: Id }),
          body: Type.Optional(
            Type.Object({
              only: Type.Optional(Type.Literal("failed")),
              model: Type.Optional(Type.String({ pattern: PATH_PATTERN, maxLength: 255 })),
              downstream: Type.Optional(Type.Boolean()),
              slice: Type.Optional(
                Type.Integer({
                  minimum: 0,
                  description: "With `model`: one slice of a backfill, as its model run says it.",
                }),
              ),
            }),
          ),
          response: { 201: Type.Object({ pipelineRun: PipelineRunSchema }) },
        },
      },
      async ({ ctx, params, headers, body }, reply) => {
        await onePipelineRun(params.w, params.id);
        if (body?.downstream && !body.model) {
          throw badRequest("A retry goes downstream from one model of the run: name it.");
        }
        let id = "";
        await ctx.mutate(async (_trx, audit) => {
          id = await retryPipelineRun(
            kernel,
            params.id,
            {
              startedBy: { type: ctx.principal.type, id: ctx.principal.id },
              from: fromOf(ctx, headers),
            },
            body ?? {},
          );
          await audit({
            action: "pipeline_run.retried",
            targetType: "pipeline_run",
            targetId: id,
            tenantId: params.t,
            workspaceId: params.w,
            details: {
              retryOf: params.id,
              ...(body?.only ? { only: body.only } : {}),
              ...(body?.model ? { model: body.model, downstream: Boolean(body.downstream) } : {}),
            },
          });
        });
        return reply.code(201).send({ pipelineRun: await onePipelineRun(params.w, id) });
      },
    );

    const Facts = Type.Object({
      path: Type.String(),
      folder: Type.String(),
      current: Type.Union([
        Type.Object({
          id: Id,
          pipelineRunId: Type.Union([Id, Type.Null()]),
          status: ModelRunStatus,
          startedAt: NullableTime,
        }),
        Type.Null(),
      ]),
      last: Type.Union([
        Type.Object({
          id: Id,
          pipelineRunId: Type.Union([Id, Type.Null()]),
          status: ModelRunStatus,
          startedAt: NullableTime,
          finishedAt: NullableTime,
          error: RunError,
          rows: Type.Union([
            Type.Object({
              inserted: Type.Integer(),
              updated: Type.Integer(),
              deleted: Type.Integer(),
              closed: Type.Optional(
                Type.Integer({ description: "For a history: versions closed for a change." }),
              ),
              gone: Type.Optional(
                Type.Integer({
                  description: "For a history: versions closed for a key no longer given.",
                }),
              ),
            }),
            Type.Null(),
          ]),
          // What a data source's page says of an extract's last copy (#599).
          window: Type.Optional(RunWindow),
          snapshot: Type.Optional(RunSnapshot),
        }),
        Type.Null(),
      ]),
      kept: Type.Union(
        [
          Type.Object({
            by: Type.String({ description: "The column it read by." }),
            watermark: NullableString,
            at: Time,
          }),
          Type.Null(),
        ],
        {
          description:
            "For a model that read by a column (decision 0019): the highest value of `by` its table held after its last run that succeeded, as Postgres writes the column's type, and when that run ended. A run reads from it, less the lookback. Null when no run that read by a column has succeeded.",
        },
      ),
      lastSucceededAt: NullableTime,
      copied: Type.Boolean({
        description:
          "It has not run in this workspace: its table's rows came with a copy of the workspace, an import or a clone.",
      }),
      inputsChanged: Type.Boolean({
        description:
          "An input changed after its last successful run read it. In a copy of a workspace, also when it is not known if a run had read it.",
      }),
      heldSinceCopy: Type.Boolean({
        description:
          "An input changed before this workspace was copied, and it is not known if the model had read the change. That change does not start the model by itself. A new change, a schedule or a person does.",
      }),
      heldAfterRename: Type.Boolean({
        description:
          "An input was renamed, and it is not known if the model's last good run, which is older than Volvel 0.15, had read its newest rows. They do not start the model by themselves. A new change, a schedule or a person does.",
      }),
      heldForRows: Type.Boolean({
        description:
          "It adds rows on each run, it has no successful run, and its table has rows already, as when a model was deleted and made again. A change of an input does not start it, because a run would add all its rows again. A full refresh makes the table again.",
      }),
      stale: Type.Boolean({ description: "Its last successful run is older than its freshness." }),
      freshnessSeconds: Type.Union([Type.Integer(), Type.Null()]),
      paused: Type.Boolean({
        description:
          "Its schedule or inputs changed is held by a pause. False for a model that has neither.",
      }),
      pausedBy: Type.Union(
        [
          Type.Literal("model"),
          Type.Literal("folder"),
          Type.Literal("workspace"),
          Type.Literal("instance"),
          Type.Null(),
        ],
        { description: "What holds it, widest first." },
      ),
      pausedByFolder: Type.Union([Type.String(), Type.Null()], {
        description:
          'With `pausedBy: "folder"`: the paused folder that holds it, the nearest above it. A pause of a pipeline holds its sub-pipelines, so this may be a parent\'s folder. Null otherwise.',
      }),
      nextRunAt: {
        ...NullableTime,
        description:
          "When a schedule of its starts it next, in UTC: the first of `nextRuns`. Null when paused or with no schedule.",
      },
      nextRuns: Type.Array(Time, {
        maxItems: NEXT_RUNS_COUNT,
        description: `Its next ${NEXT_RUNS_COUNT} runs, in UTC, merged across its schedules: sorted, a time two schedules share given once. Each schedule fires in its own \`timezone\`, or UTC. Empty when paused or with no schedule. Runs its inputs changing would start are not in it: see \`waitsForInputs\`.`,
      }),
      waitsForInputs: Type.Boolean({
        description:
          "An `inputs` trigger is set: it also runs on the next change to what it reads.",
      }),
      triggers: Type.Array(
        Type.Union([Type.Literal("schedule"), Type.Literal("inputs"), Type.Literal("manual")]),
      ),
    });

    app.get(
      `${base}/models/status`,
      {
        config: { access: access.workspace("model_run:read") },
        schema: {
          summary: "Each deployed model's status: its run going, its last run, and what holds it",
          description:
            "For the graph, Build › Pipelines and the model editor. A skipped run is no model's " +
            "last run: it wrote nothing.",
          tags: ["pipelines"],
          params: WorkspaceParams,
          querystring: Type.Object({
            model: Type.Optional(Type.String({ maxLength: 255, description: "Only this model." })),
          }),
          response: {
            200: Type.Object({
              runsAtOnce: Type.Integer({
                description: "How many model runs the workspace runs at once.",
              }),
              pausedFolders: Type.Array(Type.String(), {
                description: "Folders paused as a whole.",
              }),
              pipelinePauses: Type.Array(
                Type.Object({
                  path: Type.String({ description: "The pipeline's folder." }),
                  at: Time,
                  byName: Type.Union([Type.String(), Type.Null()], {
                    description:
                      "Who paused it: the member's name or email. Null when it was not a member, such as an API key.",
                  }),
                  reason: Type.String({
                    description: "Why, as it was given; empty when none was.",
                  }),
                }),
                {
                  description:
                    "Each folder in `pausedFolders`, with who paused it and when, for the pipeline's page (#676).",
                },
              ),
              models: Type.Array(Facts),
              pipelines: Type.Array(PipelineSchema, {
                description:
                  "Each pipeline, with what its `folder.yaml` says, its parent and its sub-pipelines. With `model`, the one it is in and those above it.",
              }),
            }),
          },
        },
      },
      async ({ params, query }) => {
        const workspace = await findWorkspace(kernel, params.t, params.w);
        const graph = await workspaceModelGraph(db, params.w);
        const nodes = graph.models.filter((one) => !query.model || one.path === query.model);
        const paths = nodes.map((one) => one.path);
        const settings = await db
          .selectFrom("workspace")
          .select(["model_runs_at_once", "triggers_paused"])
          .where("id", "=", params.w)
          .executeTakeFirstOrThrow();
        const pauses = await db
          .selectFrom("trigger_pause")
          .select(["path", "node_id", "paused_at", "paused_by", "reason"])
          .where("workspace_id", "=", params.w)
          .execute();
        const folderRows = pauses.filter(
          (one) => one.node_id === "" && !graph.models.some((m) => m.path === one.path),
        );
        const folderPauses = folderRows.map((one) => one.path);
        const pausers = folderRows.flatMap((one) => (one.paused_by ? [one.paused_by] : []));
        const pauserNames = new Map(
          pausers.length === 0
            ? []
            : (
                await db
                  .selectFrom("member")
                  .select(["id", "name", "email"])
                  .where("id", "in", pausers)
                  .execute()
              ).map((one) => [one.id, one.name || one.email] as const),
        );
        const pipelinePauses = folderRows.map((one) => ({
          path: one.path,
          at: iso(one.paused_at),
          byName: one.paused_by ? (pauserNames.get(one.paused_by) ?? null) : null,
          reason: one.reason,
        }));
        const pipelines = await workspacePipelines(
          db,
          params.w,
          nodes.map((one) => one.folder),
        );
        const empty = {
          runsAtOnce: settings.model_runs_at_once ?? kernel.config.limits.modelRunsAtOnce,
          pausedFolders: folderPauses,
          pipelinePauses,
          models: [],
          // With `model`, the pipeline it is in and those above it; without, every one.
          pipelines: query.model
            ? pipelines.filter((one) => nodes.some((node) => coveredBy(node.folder, one.path)))
            : pipelines,
        };
        if (paths.length === 0) return empty;
        const resources = await db
          .selectFrom("resource")
          .select(["id", "path", "body"])
          .where("workspace_id", "=", params.w)
          .where("kind", "=", MODEL_KIND)
          .where("path", "in", paths)
          .execute();
        const ids = resources.map((one) => one.id);
        const current = await sql<{
          id: string;
          pipeline_run_id: string | null;
          resource_id: string;
          status: string;
          started_at: Date | null;
        }>`
          select distinct on (resource_id) id, pipeline_run_id, resource_id, status, started_at
          from model_run where workspace_id = ${params.w} and resource_id = any(${ids}::uuid[])
            and status in ('waiting', 'queued', 'running')
          order by resource_id, (status = 'running') desc, id
        `.execute(db);
        const last = await sql<{
          id: string;
          pipeline_run_id: string | null;
          resource_id: string;
          status: string;
          started_at: Date | null;
          finished_at: Date | null;
          error: { code: string; message: string } | null;
          rows_inserted: string | null;
          rows_updated: string | null;
          rows_deleted: string | null;
          write_mode: string;
          rows_closed: string | null;
          rows_gone: string | null;
          window_by: string | null;
          window_from: string | null;
          window_to: string | null;
          watermark: string | null;
          snapshot: {
            source: string;
            table: string;
            at: string | null;
            rows: number | null;
            isolation?: string;
            note?: string;
          } | null;
        }>`
          select distinct on (resource_id) id, pipeline_run_id, resource_id, status, started_at,
            finished_at, error, rows_inserted, rows_updated, rows_deleted, write_mode, rows_closed,
            rows_gone, window_by, window_from, window_to, watermark, snapshot
          from model_run where workspace_id = ${params.w} and resource_id = any(${ids}::uuid[])
            and status in ('succeeded', 'failed', 'tests_failed', 'blocked', 'cancelled')
          order by resource_id, id desc
        `.execute(db);
        const succeeded = await sql<{
          id: string;
          at: Date | null;
          fresh: Date | null;
          copied: boolean;
        }>`
          select r.id, ${lastGoodRun(sql`r.id`)} as fresh, ${cameWithCopy(sql`r.id`)} as copied,
            (select max(m.finished_at) from model_run m
              where m.resource_id = r.id and m.status = 'succeeded') as at
          from resource r where r.id = any(${ids}::uuid[])
        `.execute(db);
        // The highest value each model's table held after its last good run that read by a column.
        const kept = await sql<{
          resource_id: string;
          window_by: string;
          watermark: string | null;
          finished_at: Date;
        }>`
          select distinct on (resource_id) resource_id, window_by, watermark, finished_at
          from model_run where workspace_id = ${params.w} and resource_id = any(${ids}::uuid[])
            and status = 'succeeded' and window_by is not null and finished_at is not null
          order by resource_id, id desc
        `.execute(db);
        const schedules = await db
          .selectFrom("trigger_state")
          .innerJoin("resource", "resource.id", "trigger_state.resource_id")
          .select([
            "resource.path",
            "trigger_state.resource_id",
            "trigger_state.node_id",
            "trigger_state.next_fire_at",
            "trigger_state.config",
          ])
          .where("trigger_state.workspace_id", "=", params.w)
          .where("trigger_state.target_kind", "=", "model")
          .where("trigger_state.type", "=", "schedule")
          .execute();
        const changed = await modelInputsChanged(
          kernel,
          params.w,
          workspace.tenantId,
          resources.map((one) => ({
            id: one.id,
            path: one.path,
            appends: (one.body as Partial<ModelBody>).writeMode === "append",
            inputs:
              nodes.find((node) => node.path === one.path)?.inputs.map((read) => read.name) ?? [],
          })),
        ).catch(
          () =>
            new Map<
              string,
              Pick<InputsFact, "changed" | "heldSinceCopy" | "heldAfterRename" | "heldForRows">
            >(),
        );
        const instance = await instanceTriggersPaused(kernel);
        const now = Date.now();
        return {
          ...empty,
          models: nodes.map((node) => {
            const resource = resources.find((one) => one.path === node.path);
            const body = resource?.body as ModelBody | undefined;
            const id = resource?.id ?? "";
            const going = current.rows.find((one) => one.resource_id === id);
            const ended = last.rows.find((one) => one.resource_id === id);
            const {
              at: good = null,
              fresh = null,
              copied = false,
            } = succeeded.rows.find((one) => one.id === id) ?? {};
            const within = body?.freshness?.withinSeconds ?? null;
            const own = pauses.some((one) => one.node_id === "" && one.path === node.path);
            const holding = heldBy([node.path], folderPauses).get(node.path);
            const folder = holding !== undefined;
            const pausedBy = instance
              ? ("instance" as const)
              : settings.triggers_paused
                ? ("workspace" as const)
                : folder
                  ? ("folder" as const)
                  : own
                    ? ("model" as const)
                    : null;
            const nextRuns = pausedBy
              ? []
              : registeredNextRuns(
                  schedules.filter((one) => one.path === node.path && one.next_fire_at),
                );
            const triggers = [...new Set((body?.triggers ?? []).map((one) => one.type))] as (
              | "schedule"
              | "inputs"
              | "manual"
            )[];
            return {
              path: node.path,
              folder: node.folder,
              current: going
                ? {
                    id: going.id,
                    pipelineRunId: going.pipeline_run_id,
                    status: going.status as "running",
                    startedAt: isoOrNull(going.started_at),
                  }
                : null,
              last: ended
                ? {
                    id: ended.id,
                    pipelineRunId: ended.pipeline_run_id,
                    status: ended.status as "succeeded",
                    startedAt: isoOrNull(ended.started_at),
                    finishedAt: isoOrNull(ended.finished_at),
                    error: ended.error,
                    rows:
                      ended.rows_inserted === null
                        ? null
                        : {
                            inserted: Number(ended.rows_inserted),
                            updated: Number(ended.rows_updated ?? 0),
                            deleted: Number(ended.rows_deleted ?? 0),
                            // A history's closes (decision 0020 §8), for its sentence.
                            ...(ended.write_mode === "history"
                              ? {
                                  closed: Number(ended.rows_closed ?? 0),
                                  gone: Number(ended.rows_gone ?? 0),
                                }
                              : {}),
                          },
                    window: ended.window_by
                      ? {
                          by: ended.window_by,
                          from: ended.window_from,
                          to: ended.window_to,
                          watermark: ended.watermark,
                        }
                      : null,
                    snapshot: ended.snapshot
                      ? {
                          source: ended.snapshot.source,
                          table: ended.snapshot.table,
                          at: ended.snapshot.at ?? null,
                          rows: ended.snapshot.rows ?? null,
                          ...(ended.snapshot.isolation
                            ? { isolation: ended.snapshot.isolation }
                            : {}),
                          ...(ended.snapshot.note ? { note: ended.snapshot.note } : {}),
                        }
                      : null,
                  }
                : null,
              kept: (() => {
                const one = kept.rows.find((row) => row.resource_id === id);
                return one
                  ? { by: one.window_by, watermark: one.watermark, at: iso(one.finished_at) }
                  : null;
              })(),
              lastSucceededAt: good ? iso(new Date(good)) : null,
              copied,
              inputsChanged: (changed.get(id)?.changed.length ?? 0) > 0,
              heldSinceCopy: (changed.get(id)?.heldSinceCopy ?? false) && startsOnInputs(body),
              heldAfterRename: (changed.get(id)?.heldAfterRename ?? false) && startsOnInputs(body),
              heldForRows: (changed.get(id)?.heldForRows ?? false) && startsOnInputs(body),
              stale: !!fresh && within !== null && now - new Date(fresh).getTime() > within * 1000,
              freshnessSeconds: within,
              // A pause holds what starts a model by itself: one with no schedule and no inputs
              // trigger has nothing held, though `pausedBy` says what would hold it.
              paused: pausedBy !== null && triggers.some((one) => one !== "manual"),
              pausedBy,
              pausedByFolder: pausedBy === "folder" ? (holding ?? null) : null,
              nextRunAt: nextRuns[0] ? iso(nextRuns[0]) : null,
              nextRuns: nextRuns.map(iso),
              waitsForInputs: triggers.includes("inputs"),
              triggers,
            };
          }),
        };
      },
    );

    app.post(
      `${base}/models/next-runs`,
      {
        // Asked for as the triggers are edited, as the schedule preview is.
        config: { access: access.workspace("model_run:read"), rateLimit: PREVIEW_LIMIT },
        schema: {
          summary: "When a model's triggers, as they are being edited, would start it next",
          description:
            "The next runs of a model's `triggers` before they are deployed, merged across its " +
            "schedules: sorted, a time two schedules share given once. Worked out as the " +
            "scheduler works them out, with each schedule's `timezone`, or UTC when it has none, " +
            "as a deploy registers it. The times are in UTC. A schedule the scheduler refuses " +
            "has a problem, in the words a deploy would use, and the others still give their " +
            "times. `inputs` and `manual` triggers give no times. Nothing is stored, and pauses " +
            "are not applied: see the model's status for what holds it.",
          tags: ["pipelines"],
          params: WorkspaceParams,
          body: Type.Object({
            triggers: Type.Array(
              Type.Object(
                {
                  type: Type.String({ maxLength: 20 }),
                  cron: Type.Optional(Type.String({ maxLength: 120 })),
                  timezone: Type.Optional(Type.String({ maxLength: 64 })),
                },
                { description: "A trigger as a model's `triggers` holds it." },
              ),
              { maxItems: 10 },
            ),
            count: Type.Optional(
              Type.Integer({
                minimum: 1,
                maximum: NEXT_RUNS_MOST,
                description: `How many times. Default ${NEXT_RUNS_COUNT}, at most ${NEXT_RUNS_MOST}.`,
              }),
            ),
          }),
          response: {
            200: Type.Object({
              nextRuns: Type.Array(Time, { description: "The next runs, in UTC, soonest first." }),
              problems: Type.Array(
                Type.Object({
                  index: Type.Integer({ description: "The trigger's place in `triggers`." }),
                  message: Type.String(),
                }),
              ),
            }),
          },
        },
      },
      async ({ ctx, params, body }) => {
        // Working times out changes nothing: nothing is written, and nothing is audited.
        ctx.mutated = true;
        await findWorkspace(kernel, params.t, params.w);
        const problems: { index: number; message: string }[] = [];
        const schedules: ScheduleConfig[] = [];
        body.triggers.forEach((trigger, index) => {
          if (trigger.type !== "schedule") return;
          const schedule = {
            cron: trigger.cron ?? "",
            ...(trigger.timezone ? { timezone: trigger.timezone } : {}),
          };
          const problem = checkedSchedule(schedule);
          if (problem) problems.push({ index, message: problem });
          else schedules.push(schedule);
        });
        return {
          nextRuns: mergedNextRuns(schedules, body.count ?? NEXT_RUNS_COUNT).map(iso),
          problems,
        };
      },
    );

    const PartitionCell = Type.Object({
      starts: { ...Day, description: "The partition's first day." },
      last: { ...Day, description: "Its last day, included." },
      state: Type.Union(
        [
          Type.Literal("succeeded"),
          Type.Literal("failed"),
          Type.Literal("tests_failed"),
          Type.Literal("cancelled"),
          Type.Literal("waiting"),
          Type.Literal("running"),
          Type.Literal("built_no_record"),
          Type.Literal("never_run"),
        ],
        {
          description:
            "How the last run that wrote it ended; `waiting` or `running` while a run goes over " +
            'it; `built_no_record` ("Built, no record") for rows no run recorded, written before ' +
            "`partition` was set, by a full refresh, or copied by a clone or an import; " +
            "`never_run` for neither rows nor a record.",
        },
      ),
      rows: Type.Union([Type.Integer(), Type.Null()], {
        description:
          "Its rows after its last successful write; for `built_no_record`, counted from the table now.",
      }),
      modelRunId: Type.Union([Type.String(), Type.Null()], {
        description: "The last run that wrote it, or the run going over it. Null once pruned.",
      }),
      pipelineRunId: Type.Union([Type.String(), Type.Null()]),
      succeededAt: NullableTime,
      finishedAt: NullableTime,
    });

    app.get(
      `${base}/models/*`,
      {
        config: { access: access.workspace("model_run:read") },
        schema: {
          summary: "The partitions of a partitioned model, and the last run that wrote each",
          description:
            "`…/models/<path>/partitions`. For the partition grid (decision 0021). `from` and " +
            "`to` are days, each widened to its partition; left out, `to` is today and `from` " +
            "the first day of its month for a model partitioned by day, two years before for one " +
            `by week or month. At most ${PARTITIONS_MOST} partitions a request, newest first. A ` +
            "partition is never stale: `inputsChanged` lists the inputs that changed after the " +
            "model's last run read them. Refused, 409, for a model that is not partitioned.",
          tags: ["pipelines"],
          params: Type.Object({ t: Id, w: Id, "*": Type.String({ minLength: 1 }) }),
          querystring: Type.Object({
            from: Type.Optional(Day),
            to: Type.Optional(Day),
          }),
          response: {
            200: Type.Object({
              model: Type.String(),
              grain: Grain,
              keep: Type.Union([Type.String(), Type.Null()]),
              firstKept: Type.Union([Day, Type.Null()], {
                description: "With `keep`: the first day kept. A backfill before it is refused.",
              }),
              from: { ...Day, description: "The first day of the oldest partition read." },
              to: { ...Day, description: "The last day of the newest partition read." },
              inputsChanged: Type.Array(Type.String(), {
                description: "The inputs that changed after the model's last run read them.",
              }),
              partitions: Type.Array(PartitionCell),
            }),
          },
        },
      },
      async ({ params, query }) => {
        const workspace = await findWorkspace(kernel, params.t, params.w);
        const rest = params["*"];
        if (!rest.endsWith("/partitions")) throw notFound(`"models/${rest}"`);
        const path = rest.slice(0, -"/partitions".length);
        const found = await modelPartitions(
          kernel,
          { id: params.w, tenantId: workspace.tenantId },
          path,
          query,
        );
        return {
          ...found,
          partitions: found.partitions.map((one) => ({
            ...one,
            succeededAt: isoOrNull(one.succeededAt),
            finishedAt: isoOrNull(one.finishedAt),
          })),
        };
      },
    );

    /** A model's path, or a folder's that holds at least one model. */
    const pausable = async (w: string, path: string) => {
      const graph = await workspaceModelGraph(db, w);
      if (!graph.models.some((one) => coveredBy(one.path, path))) {
        throw notFound(`A model or a folder of models at "${path}"`);
      }
      return graph.models.some((one) => one.path === path) ? "model" : "folder";
    };

    app.put(
      `${base}/models/pauses/*`,
      {
        config: { access: access.workspace("trigger:write") },
        schema: {
          summary: "Pause a model, or every model in a folder",
          description:
            "Holds what starts the model by itself: its schedule, its inputs changed, and a run " +
            "of a model it reads that would run it after. A run asked for by a person, the CLI or " +
            "the API still runs it.",
          tags: ["pipelines"],
          params: Type.Object({ t: Id, w: Id, "*": Type.String({ minLength: 1 }) }),
          body: Type.Optional(
            Type.Object({ reason: Type.Optional(Type.String({ maxLength: 500 })) }),
          ),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params, body }, reply) => {
        await findWorkspace(kernel, params.t, params.w);
        const path = params["*"];
        if (!new RegExp(PATH_PATTERN).test(path)) throw badRequest("The path is not valid.");
        const what = await pausable(params.w, path);
        const by = ctx.principal.type === "member" ? ctx.principal.id : null;
        await ctx.mutate(async (trx, audit) => {
          await trx
            .insertInto("trigger_pause")
            .values({
              workspace_id: params.w,
              tenant_id: params.t,
              path,
              node_id: "",
              reason: body?.reason ?? "",
              paused_by: by,
            })
            .onConflict((oc) =>
              oc
                .columns(["workspace_id", "path", "node_id"])
                .doUpdateSet({ reason: body?.reason ?? "" }),
            )
            .execute();
          await audit({
            action: "model.paused",
            targetType: what,
            targetId: path,
            tenantId: params.t,
            workspaceId: params.w,
            details: { ...(body?.reason ? { reason: body.reason } : {}) },
          });
        });
        return reply.code(204).send(null);
      },
    );

    app.delete(
      `${base}/models/pauses/*`,
      {
        config: { access: access.workspace("trigger:write") },
        schema: {
          summary: "Resume a model, or a folder",
          description:
            "Lets its schedule and inputs changed start it again. A folder's pause and a " +
            "model's own are separate: resuming one leaves the other. Answers 404 when there is " +
            "no pause at the path.",
          tags: ["pipelines"],
          params: Type.Object({ t: Id, w: Id, "*": Type.String({ minLength: 1 }) }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params }, reply) => {
        await findWorkspace(kernel, params.t, params.w);
        const path = params["*"];
        await ctx.mutate(async (trx, audit) => {
          const gone = await trx
            .deleteFrom("trigger_pause")
            .where("workspace_id", "=", params.w)
            .where("path", "=", path)
            .where("node_id", "=", "")
            .executeTakeFirst();
          if (Number(gone.numDeletedRows) === 0) throw notFound(`A pause on "${path}"`);
          await audit({
            action: "model.resumed",
            targetType: "model",
            targetId: path,
            tenantId: params.t,
            workspaceId: params.w,
          });
        });
        return reply.code(204).send(null);
      },
    );
  };
