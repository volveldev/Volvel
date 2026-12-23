import { isId, sql } from "@volvel/db";
import {
  isExtractModel,
  lastLineHas,
  MODEL_KIND,
  type ModelBody,
  type ModelExtract,
  noSnapshotWords,
  noSourceReaderWords,
  type SqlServerIsolation,
  sourceChanged,
} from "@volvel/manifest";
import { extractShape } from "@volvel/sql";
import type { Trx } from "../audit.js";
import { rangeOf, slicesOf } from "../backfill.js";
import { onTaskEnded, queueTask, type TaskOutcome, type TaskRow } from "../execution/tasks.js";
import { noTakerWords } from "../execution/workers.js";
import type { Kernel } from "../kernel.js";
import { afterLandingAttempt, failLanding, type LandedRows } from "./landing.js";
import {
  boundsOf,
  interrupted,
  lookbackOf,
  modelTarget,
  RunStopped,
  runReadsOf,
  sliceBounds,
  upperBound,
} from "./model-run.js";
import {
  builtFrom,
  describedTable,
  lastDescriptions,
  poolOf,
  refKey,
  sourceBound,
} from "./source-descriptions.js";
import { keepRead, reviewFindings } from "./source-versions.js";

/**
 * An extract model's run (decision 0018 §1, #521). Its job on the `models` queue does not write:
 * it asks the tenant's worker to read the source table, as an `extract` task whose subject is the
 * model run, on the pool the data source names. The model run stays queued, waiting for a worker,
 * until one takes the task. The worker reads the table in one snapshot and lands its rows in the
 * run's session (decision 0016); the commit queues the write, which is a model's write like any
 * other (decision 0012). An incremental extract is given the bounds of its window as a SQL
 * model's run reads it (decision 0019 §9, decision 0034): its table's highest value of `by` less
 * the lookback, and the moment it was asked for.
 */

/** What the worker reports when its rows are committed. */
interface ExtractSummary {
  rows: number;
  at: string;
  highMark: string | null;
  /**
   * How much the read was one moment: `none` for a MySQL table that keeps no snapshot; SQL
   * Server's `snapshot`, `read committed snapshot` or `read committed` (decision 0023 §5).
   */
  isolation?: string;
}

/** The isolations a run record keeps (decision 0023 §5): MySQL's `none`, and SQL Server's. */
const ISOLATIONS: readonly (SqlServerIsolation | "none")[] = [
  "none",
  "snapshot",
  "read committed snapshot",
  "read committed",
];

/** The database a source is bound to in a workspace, for the words that name it. */
async function sourceDatabase(
  db: Trx,
  workspaceId: string,
  path: string,
): Promise<string | undefined> {
  const binding = await db
    .selectFrom("data_source_binding")
    .select("config")
    .where("workspace_id", "=", workspaceId)
    .where("path", "=", path)
    .executeTakeFirst();
  const database = (binding?.config as { database?: unknown } | undefined)?.database;
  return typeof database === "string" ? database : undefined;
}

/** Why it stopped, in words that end the same way: the derived table was not touched. */
const KEPT = "Nothing was written: the table keeps the rows it had.";

/** Why an extract's run did not read its source: the source is not set up in its workspace. */
export const unsetSourceRun = (source: string) =>
  `The data source "${source}" is not set up in this workspace, so a worker has nothing to read. Set up its connection under Data, Data sources, then run it again. ${KEPT}`;

/** The model run an extract's job is for, if its model is an extract and it has not started. */
async function extractRun(kernel: Kernel, modelRunId: string) {
  const run = await kernel.db
    .selectFrom("model_run")
    .selectAll()
    .where("id", "=", modelRunId)
    .executeTakeFirst();
  if (!run?.resource_id) return undefined;
  const resource = await kernel.db
    .selectFrom("resource")
    .select("body")
    .where("id", "=", run.resource_id)
    .where("kind", "=", MODEL_KIND)
    .executeTakeFirst();
  const body = resource?.body as unknown as ModelBody | undefined;
  return body && isExtractModel(body) ? { run, body } : undefined;
}

/**
 * Asks a worker to read an extract's source table, for a model run its job has taken. Returns
 * nothing for a model run that is not an extract's. For one that is, the model run has been
 * handed to a worker, or has ended (it was canceled, or could not be asked for): the latter is
 * returned, to move its pipeline run on.
 */
export async function startExtract(
  kernel: Kernel,
  modelRunId: string,
): Promise<{ ended?: { id: string; pipeline_run_id: string | null } } | undefined> {
  const found = await extractRun(kernel, modelRunId);
  if (!found) return undefined;
  const { run } = found;
  if (!["waiting", "queued"].includes(run.status)) return {};
  try {
    const at = { tenantId: run.tenant_id, workspaceId: run.workspace_id };
    // A dev workspace deploys an extract whose source is not set up, without its table (#574):
    // its runs fail, saying so, before anything else is asked of it.
    const named = (found.body.extract as ModelExtract).source;
    if (!(await sourceBound(kernel.db, at, named))) {
      throw new RunStopped("failed", "source_not_set_up", unsetSourceRun(named));
    }
    const store = await kernel.data.forTenant(run.tenant_id);
    const target = await modelTarget(kernel, store, run);
    const body = target.body as ModelBody & { extract: ModelExtract };
    const { source, table } = body.extract;
    // As its deploy read the table, never as a newer read says (#606): the extract editor reads it
    // again between deploys. A table built before that was kept reads the last description.
    const described =
      (await builtFrom(kernel.db, run.resource_id as string, { source, table })) ??
      (await lastDescriptions(kernel.db, at, [{ source, table }])).get(refKey({ source, table }))
        ?.table;
    if (!described) {
      throw new RunStopped(
        "failed",
        "not_described",
        `No worker has read the columns of ${source}.${table}, or the source no longer has that table. Deploy the model again while a worker is running. ${KEPT}`,
      );
    }
    const shape = extractShape(body.extract, described);
    if (shape.problems.length > 0) {
      throw new RunStopped(
        "failed",
        "source_changed",
        `The table ${table} of the data source "${source}" changed since the last deploy: ${shape.problems.map((one) => one.message).join(" ")} Deploy again to read its columns. ${KEPT}`,
      );
    }
    const sourceOf = new Map(shape.columns.map((column) => [column.name, column]));
    // A full refresh reads every row (decision 0019 §5); so does the first run of an empty table.
    // A backfill's slice reads its days alone (§6).
    const pipeline = run.pipeline_run_id
      ? await kernel.db
          .selectFrom("pipeline_run")
          .select(["full_refresh", "range_from", "range_to", "slice"])
          .where("id", "=", run.pipeline_run_id)
          .executeTakeFirst()
      : undefined;
    const full = pipeline?.full_refresh ?? false;
    const range = pipeline && run.slice !== null ? rangeOf(pipeline) : undefined;
    const slice = range ? slicesOf(range)[run.slice as number] : undefined;
    if (run.slice !== null && !slice) {
      throw new RunStopped(
        "failed",
        "no_slice",
        `Its pipeline run has no range for the slice it was to read. Start the backfill again. ${KEPT}`,
      );
    }
    let window:
      | {
          by: string;
          from: string | null;
          to: string | null;
          past?: { column: string; after: string; before?: string; zone?: string };
        }
      | undefined;
    if (body.incremental) {
      const { by, lookback } = lookbackOf(body, target.columns);
      const read = sourceOf.get(by.name);
      if (!read) {
        throw new RunStopped(
          "failed",
          "no_by",
          `The extract no longer copies a column "${by.name}" to read new rows by: deploy the model again. ${KEPT}`,
        );
      }
      if (slice && lookback.type === "integer") {
        throw new RunStopped(
          "failed",
          "not_sliced",
          `The model "${target.path}" reads new rows by "${by.name}", an integer, which has no days to cut a range into. Run it whole instead. ${KEPT}`,
        );
      }
      const bounds = slice
        ? await sliceBounds(store.owner, slice, by)
        : full
          ? { from: null, to: await upperBound(store.owner, by) }
          : await boundsOf(store.owner, run.workspace_id, target.table.physicalName, by, lookback);
      window = {
        by: by.name,
        from: bounds.from,
        // Fixed before the snapshot, so that a row past it is read by a later run (decision 0034).
        // An integer's is the snapshot's highest value, once read.
        to: bounds.to,
        // A read of every row takes no bound: its write leaves out the rows that wait, and keeps
        // those with no `by`, which a comparison at the source would drop.
        ...(bounds.from !== null
          ? {
              past: {
                column: read.source,
                after: bounds.from,
                ...(bounds.to ? { before: bounds.to } : {}),
                ...(read.conversion === "zone" ? { zone: read.zone ?? "UTC" } : {}),
              },
            }
          : {}),
      };
    } else if (slice) {
      throw new RunStopped(
        "failed",
        "not_incremental",
        `The model "${target.path}" is no longer incremental, so it has no slice of a range to read. Run it whole instead. ${KEPT}`,
      );
    }
    // The key a refused value's row is named by: the merge key, else the source's own key.
    const keyed = (body.mergeKey ?? [])
      .map((name) => sourceOf.get(name)?.source)
      .filter((name): name is string => !!name);
    const key =
      keyed.length > 0
        ? keyed
        : shape.columns.some((column) => column.source === described.key)
          ? [described.key as string]
          : [];
    const request = {
      source,
      model: target.path,
      table,
      columns: shape.columns.map((column) => ({
        name: column.source,
        as: column.name,
        ...(column.conversion === "zone"
          ? { conversion: { zone: column.zone ?? "UTC" } }
          : column.conversion
            ? { conversion: column.conversion }
            : {}),
      })),
      // Checked in the snapshot in the platform's terms (#606): a column is as the deploy read it
      // while the one type map gives it the same column type and conversion. `type` is for a
      // worker of 0.11, which compares the source's own name for the type.
      expect: shape.columns.map((column) => ({
        name: column.source,
        type: column.sourceType,
        column: column.type,
        conversion: column.conversion ?? null,
      })),
      ...(key.length > 0 ? { key } : {}),
      ...(window?.past ? { past: window.past } : {}),
    };
    const pool = await poolOf(kernel.db, run.workspace_id, source);
    await kernel.db.transaction().execute(async (trx) => {
      const marked = await trx
        .updateTable("model_run")
        .set({
          snapshot: JSON.stringify({ source, table, at: null, rows: null }),
          // How its worker reads, as the extract says now (#625): its page says what it did.
          reads: JSON.stringify(runReadsOf(body, run.write_mode)),
          ...(window
            ? {
                window_by: window.by,
                window_from: window.from,
                window_to: window.to,
                watermark: null,
              }
            : {}),
        })
        .where("id", "=", run.id)
        .where("status", "in", ["waiting", "queued"])
        .returning("id")
        .executeTakeFirst();
      // Canceled meanwhile: nothing is asked.
      if (!marked) return;
      await queueTask(trx, {
        tenantId: run.tenant_id,
        workspaceId: run.workspace_id,
        pool,
        kind: "extract",
        subject: run.id,
        request,
      });
    });
    return {};
  } catch (error) {
    const stopped =
      error instanceof RunStopped
        ? error
        : (interrupted(error) ??
          new RunStopped(
            "failed",
            "internal",
            `The read could not be asked of a worker, on an error of Volvel's own: ${(error as Error).message}`,
          ));
    if (!(error instanceof RunStopped)) {
      kernel.log.error({ err: error, modelRun: run.id }, "an extract could not be started");
    }
    const ended = await kernel.db
      .updateTable("model_run")
      .set({
        status: stopped.status,
        started_at: sql`coalesce(started_at, now())`,
        finished_at: new Date(),
        error: JSON.stringify({ code: stopped.code, message: stopped.message }),
      })
      .where("id", "=", run.id)
      .where("status", "in", ["waiting", "queued"])
      .returning(["id", "pipeline_run_id"])
      .executeTakeFirst();
    return ended ? { ended } : {};
  }
}

/** A length of time, as a run's message says it. */
const duration = (seconds: number) =>
  seconds % 60 === 0
    ? `${seconds / 60} minute${seconds === 60 ? "" : "s"}`
    : `${seconds} second${seconds === 1 ? "" : "s"}`;

/** Why an extract's task ended without its rows, in words for the model run. */
async function failureOf(
  kernel: Kernel,
  task: TaskRow,
  message: string,
): Promise<{ code: string; message: string }> {
  const label = `${String(task.request.source)}.${String(task.request.table)}`;
  if (task.started_at === null) {
    // Workers of its pool were there, and none reads the source's connector (decision 0023 §9), or
    // none copies tables (#1206).
    if (
      (task.connector && message === noSourceReaderWords(task.pool, task.connector)) ||
      message === noTakerWords(task.pool, "extract")
    ) {
      return { code: "no_worker", message: `${message} ${KEPT}` };
    }
    // No worker took it in its wait: the words a task, and a queued script run, use.
    const pool = await poolOf(kernel.db, task.workspace_id, String(task.request.source));
    return {
      code: "no_worker",
      message: `No worker took the read of ${label} in time. ${pool ? `Start a worker for the pool "${pool}"` : "Start a worker for this workspace, or let the instance start one"}, then run it again. ${KEPT}`,
    };
  }
  if (message === "Its worker stopped responding.") {
    return {
      code: "worker_lost",
      message: `The worker reading ${label} stopped responding, and a read is not resumed. ${KEPT} Run it again.`,
    };
  }
  const limit = /^The task took longer than its limit of (\d+) seconds/.exec(message);
  if (limit) {
    return {
      code: "timeout",
      message: `Reading ${label} took longer than ${duration(Number(limit[1]))}, the most one run may take (MODEL_STATEMENT_TIMEOUT_MS), and was stopped. ${KEPT}`,
    };
  }
  const said = message.trim().replace(/\.?$/, ".");
  // The worker found a column gone or changed since the deploy, in the snapshot: said as the run
  // says it when the control plane finds it, so a deploy knows to read the table again (#606).
  const changed = sourceChanged(String(task.request.source), String(task.request.table)).message;
  if (said.startsWith(changed)) {
    return { code: "source_changed", message: `${changed} ${KEPT}` };
  }
  return {
    code: "source",
    message: /Nothing was written/.test(said) ? said : `${said} ${KEPT}`,
  };
}

/**
 * Ends the model run of a read that is over and did not end it (`endLeftModelRuns`), in the words
 * its end would have used, and then the read's landing session.
 */
export async function endLeftExtract(kernel: Kernel, runId: string, taskId: string) {
  const task = (await kernel.db
    .selectFrom("task")
    .selectAll()
    .where("id", "=", taskId)
    .executeTakeFirstOrThrow()) as TaskRow;
  const { endLandedModelRun } = await import("../pipelines.js");
  await endLandedModelRun(
    kernel,
    runId,
    "failed",
    task.error
      ? await failureOf(kernel, task, task.error.message)
      : {
          code: "not_landed",
          message: `The read ended without handing its rows to Volvel. ${KEPT}`,
        },
  );
  await afterLandingAttempt(kernel, { kind: "task", id: task.id, attempt: task.attempt });
}

// The task's end ends what it started: its rows' session, and its model run when its rows never
// reached their write, in the source's words.
onTaskEnded("extract", async (kernel, task, outcome, db) => {
  const runId = task.subject;
  if (!runId || !isId(runId)) return;
  const holder = { kind: "task" as const, id: task.id, attempt: task.attempt };
  // What the run's check read of its table in the snapshot, kept in the source's history at no
  // cost to the source (decision 0026 §3), and checked once committed.
  const review = await keepRunRead(db, task, outcome);
  const ended = await extractEnded(kernel, task, outcome, db, runId, holder);
  if (!review) return ended;
  return async () => {
    await ended?.();
    await review(kernel);
  };
});

/** Keeps the table as an extract's run read it, if the worker said; returns the check to run after. */
async function keepRunRead(db: Trx, task: TaskRow, outcome: TaskOutcome) {
  const said =
    "result" in outcome
      ? (outcome.result as { described?: unknown } | null)?.described
      : outcome.error.described;
  const source = task.request.source;
  const table = task.request.table;
  if (said === undefined || typeof source !== "string" || typeof table !== "string") return;
  const described = said === null ? null : describedTable(said);
  if (described === undefined || (described !== null && described.name !== table)) return;
  const by = {
    tenantId: task.tenant_id,
    workspaceId: task.workspace_id,
    source,
    taskId: task.id,
    asked: "run" as const,
  };
  if (!(await keepRead(db, by, table, described, new Date()))) return;
  return (kernel: Kernel) => reviewFindings(kernel, by, source, [table]);
}

async function extractEnded(
  kernel: Kernel,
  task: TaskRow,
  outcome: TaskOutcome,
  db: Trx,
  runId: string,
  holder: { kind: "task"; id: string; attempt: number },
): Promise<void | (() => Promise<void>)> {
  if ("result" in outcome) {
    const found = (outcome.result ?? {}) as Partial<ExtractSummary>;
    const rows = typeof found.rows === "number" ? found.rows : null;
    const at = typeof found.at === "string" ? found.at : null;
    const high = typeof found.highMark === "string" ? found.highMark : null;
    // How the read was one moment, where the database chose (decision 0023 §5): one of the words
    // the run record knows, never what a worker made up. A MySQL table that keeps no snapshot is
    // `none`.
    const isolation = ISOLATIONS.find((one) => one === found.isolation);
    // A SQL Server copy that was not one moment says so on its run, with what to ask of the
    // database's owner.
    const note =
      isolation === "read committed" || isolation === "read committed snapshot"
        ? noSnapshotWords(
            await sourceDatabase(db, task.workspace_id, String(task.request.source ?? "")),
          )
        : undefined;
    // The snapshot, and the upper bound of an incremental read by an integer: the highest value in
    // it, included. A time's or a day's was fixed as the read was asked for.
    await db
      .updateTable("model_run")
      .set({
        snapshot: sql`coalesce(snapshot, '{}'::jsonb) || ${JSON.stringify({ at, rows, ...(isolation ? { isolation } : {}), ...(note ? { note } : {}) })}::jsonb`,
        window_to: sql`case when window_from is not null and slice is null and window_to is null then ${high}::text else window_to end`,
      })
      .where("id", "=", runId)
      .execute();
    // A task that ended without committing its rows: its session lapses, and its run fails.
    return () => afterLandingAttempt(kernel, holder);
  }
  const failure = await failureOf(kernel, task, outcome.error.message);
  return async () => {
    const session = (await kernel.db
      .selectFrom("landing_session")
      .selectAll()
      .where("holder_kind", "=", "task")
      .where("holder_id", "=", task.id)
      .where("attempt", "=", task.attempt)
      .executeTakeFirst()) as LandedRows | undefined;
    // Rows committed are the write's: it ends the run.
    if (session && session.status !== "open" && session.status !== "failed") return;
    if (session?.status === "failed") {
      // A value the platform refused failed the run already, in the landing's words; the worker
      // says them again with the row's key.
      if (lastLineHas(failure.message, "whose ", ". Nothing was written.", 1)) {
        await kernel.db
          .updateTable("model_run")
          .set({ error: JSON.stringify({ code: "bad_value", message: failure.message }) })
          .where("id", "=", runId)
          .where("status", "=", "failed")
          .where(sql<boolean>`error->>'code' = 'bad_value'`)
          .execute();
      }
      return;
    }
    if (session) {
      await failLanding(kernel, session, failure);
      return;
    }
    const { endLandedModelRun } = await import("../pipelines.js");
    await endLandedModelRun(kernel, runId, "failed", failure);
  };
}
