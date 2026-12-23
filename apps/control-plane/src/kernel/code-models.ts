import { newId, sql } from "@volvel/db";
import type { ModelBody } from "@volvel/manifest";
import { type Principal, type Trx, writeAudit } from "./audit.js";
import { loadCatalog } from "./data/apply.js";
import { afterLandingAttempt } from "./data/landing.js";
import { type RunMarks, runMarks } from "./data/marks.js";
import {
  announceCanceled,
  cancelRun,
  type EndedRun,
  LIMIT_GRACE_SECONDS,
  modelAsScript,
  PREVIEW_TRIGGER,
  queueName,
  type RunFailure,
  takeCanceled,
} from "./execution/runs.js";
import { failureLocation } from "./execution/sourcemap.js";
import { busyWords, noTaker, workerHeardSince } from "./execution/workers.js";
import type { Kernel } from "./kernel.js";
import { traceFor } from "./trace.js";

/**
 * A code model's run (decision 0017 §4, #517): the model's code runs on the tenant's worker as a
 * `run` bound to the model run (`run.model_run_id`, `model_run.run_id`), on its pool's queue. The
 * worker checks each row against the declared output and lands the rows (decision 0016); the
 * landing's commit queues the platform's write on `models`, as a SQL model's run is queued. The
 * run's logs, served values masked, caps, heartbeat, cancel, retries and dead-letter path are a
 * run's. When the run ends without its rows being committed, the model run ends with it, in the
 * run's words.
 */

/** How long a code model's run waits for a worker before its model run fails (decision 0017 §4). */
export const NO_WORKER_MS = 10 * 60_000;

/** The queue group that holds a workspace's code models to its model limit, beside its SQL writes. */
export const codeModelGroup = (workspaceId: string) => `models:${workspaceId}`;

/** The trigger a code model's run is recorded with. */
export const MODEL_TRIGGER = "model";

/**
 * Marks a code model's run again as a worker takes it, before its code reads anything: what was
 * written while it waited is read by it. When the marks cannot be read, those of when it was queued
 * stay, which count less: at worst, one run more.
 */
export async function markTakenModelRun(
  kernel: Kernel,
  run: { tenant_id: string; workspace_id: string; model_run_id: string | null; attempt: number },
): Promise<void> {
  // A later attempt keeps the marks of the first. Rows that the first one landed are the run's, and
  // this one then runs no code: what was written since was read by neither.
  if (!run.model_run_id || run.attempt > 1) return;
  try {
    const before = await kernel.db
      .selectFrom("model_run")
      .select(["input_marks", "table_marks"])
      .where("id", "=", run.model_run_id)
      .executeTakeFirst();
    // By their tables: one may have been renamed while the run waited.
    const ids = Object.keys(before?.table_marks ?? {});
    const names = before?.table_marks ? [] : Object.keys(before?.input_marks ?? {});
    if (ids.length === 0 && names.length === 0) return;
    const marks = await inputMarks(
      kernel,
      run.tenant_id,
      run.workspace_id,
      (one) => ids.includes(one.id) || names.includes(one.name),
    );
    await kernel.db
      .updateTable("model_run")
      .set(marks)
      .where("id", "=", run.model_run_id)
      .where("status", "=", "running")
      .execute();
  } catch (error) {
    kernel.log.warn({ err: error }, "a code model's inputs could not be marked as it started");
  }
}

/** Each input's change mark now: what "inputs changed" compares with (decision 0014 §5). */
async function inputMarks(
  kernel: Kernel,
  tenantId: string,
  workspaceId: string,
  reads: (table: { id: string; name: string }) => boolean,
): Promise<RunMarks> {
  const store = await kernel.data.forTenant(tenantId);
  const catalog = await loadCatalog(store.owner, workspaceId);
  return runMarks(
    store.owner,
    catalog.filter((one) => one.status === "active" && reads(one)),
  );
}

/**
 * Puts a code model's run on its pool's worker queue, in the caller's transaction (the pipeline
 * run's, under the model's queue lock), and marks the model run queued: "Waiting for a worker"
 * until one takes it. Counted in a group per workspace at the workspace's model limit.
 */
export async function queueCodeModelRun(
  kernel: Kernel,
  trx: Trx,
  start: {
    pipelineRun: {
      id: string;
      tenant_id: string;
      workspace_id: string;
      started_by_type: string;
      started_by_id: string | null;
      tags: string[];
    };
    modelRun: { id: string; model_path: string };
    resourceId: string;
    /** The version of the model `body` is. */
    version: number;
    body: ModelBody;
    limit: number;
  },
): Promise<string> {
  const { pipelineRun, modelRun, body } = start;
  const workspace = await trx
    .selectFrom("workspace")
    .select("active_bundle_id")
    .where("id", "=", pipelineRun.workspace_id)
    .executeTakeFirstOrThrow();
  const bundleId = workspace.active_bundle_id;
  if (!bundleId) throw new Error("The workspace has nothing deployed.");
  const script = modelAsScript(body);
  const marks = await inputMarks(
    kernel,
    pipelineRun.tenant_id,
    pipelineRun.workspace_id,
    (one) => !!body.reads?.includes(one.name),
  );
  const id = newId();
  const jobId = await kernel.queue.enqueue(
    queueName(pipelineRun.workspace_id, script.worker),
    { runId: id, limitSeconds: script.timeoutSeconds },
    {
      retryLimit: script.retries.limit,
      retryDelaySeconds: script.retries.delaySeconds,
      backoff: script.retries.backoff,
      // As a script's: the worker ends the code at its limit and says so; the queue gives up later.
      timeoutSeconds: script.timeoutSeconds + LIMIT_GRACE_SECONDS,
      group: { id: codeModelGroup(pipelineRun.workspace_id), limit: start.limit },
    },
    trx,
  );
  await trx
    .insertInto("run")
    .values({
      id,
      tenant_id: pipelineRun.tenant_id,
      workspace_id: pipelineRun.workspace_id,
      resource_id: start.resourceId,
      pool: script.worker ?? null,
      script_path: modelRun.model_path,
      bundle_id: bundleId,
      flow_run_id: null,
      model_run_id: modelRun.id,
      step_node: null,
      step_item: null,
      status: "queued",
      max_attempts: script.retries.limit + 1,
      queue_job_id: jobId,
      priority: 0,
      trigger_type: MODEL_TRIGGER,
      trigger_detail: JSON.stringify({ pipelineRun: pipelineRun.id, modelRun: modelRun.id }),
      started_by_type: pipelineRun.started_by_type,
      started_by_id: pipelineRun.started_by_id,
      idempotency_key: id,
      input: JSON.stringify({}),
      input_ref: null,
      scheduled_for: null,
      tags: pipelineRun.tags,
      ...traceFor(undefined),
    })
    .execute();
  await trx
    .updateTable("model_run")
    .set({
      status: "queued",
      run_id: id,
      job_id: null,
      waiting_for: null,
      ...marks,
      model_version: start.version,
    })
    .where("id", "=", modelRun.id)
    .where("status", "=", "waiting")
    .execute();
  return id;
}

/** What the dead-letter path stores on a run (`reapDeadRuns`): nobody reported how it ended. */
const LOST_RUN = "The run timed out, or its worker stopped responding, and it had no retries left.";

/** The worker's words for how a run ended, said of a model's code. */
export function codeFailure(
  error: RunFailure,
  lost = false,
): { code: string; message: string; stack?: string } {
  const message = error.message.trim();
  const stack = trimmedStack(error.stack, message);
  const limit = /^The run took longer than its limit of (\d+) seconds\.$/.exec(message);
  if (limit) {
    return {
      code: "timed_out",
      message: `The code took longer than its limit of ${limit[1]} seconds (\`timeoutSeconds\`). Nothing was written.`,
    };
  }
  const memory = /^The script ran out of memory \((\d+) MB\)\.$/.exec(message);
  if (memory) {
    return {
      code: "out_of_memory",
      message: `The code ran out of memory (${memory[1]} MB, \`memoryMb\`). Nothing was written.`,
    };
  }
  if (/^The script was stopped: the machine ran low on memory\.$/.test(message)) {
    return {
      code: "out_of_memory",
      message: "The code was stopped: its worker's machine ran low on memory. Nothing was written.",
    };
  }
  if (lost || message === LOST_RUN) {
    return {
      code: "lost",
      message:
        "The code's worker stopped responding, or the code ran past its time limit, and it had no retries left. Nothing was written.",
    };
  }
  const ended = /^The script's process ended unexpectedly (\(.+\))\.$/.exec(message);
  if (ended) {
    return {
      code: "code_failed",
      message: `The code's process ended unexpectedly ${ended[1]}. Nothing was written.`,
      ...(stack ? { stack } : {}),
    };
  }
  // The runner's check of a row against the declared output (decision 0017 §6).
  if (/^Row \d+ does not match the model's output/.test(message)) {
    return { code: "output", message };
  }
  return {
    code: "code_failed",
    message: `The code failed: ${message}`,
    ...(stack ? { stack } : {}),
  };
}

/** The first lines of a stack, without its first line when that is the message again. */
function trimmedStack(stack: string | undefined, message: string): string | undefined {
  if (!stack) return undefined;
  const lines = stack.split("\n");
  if (lines[0]?.includes(message)) lines.shift();
  const kept = lines
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "")
    .slice(0, 8)
    .join("\n");
  return kept ? kept.slice(0, 2000) : undefined;
}

/**
 * What follows a code model's work reaching its end (completed, failed for good, canceled, or
 * failed by the dead-letter path). A model run's: unless its rows were committed, its model run
 * ends now, in the run's words, and the attempt's landing session is dropped; a model run whose
 * rows were committed is left to its write. A preview's: it is audited, with how it ended.
 */
export async function afterModelWork(
  kernel: Kernel,
  run: Pick<EndedRun, "id"> & {
    model_run_id?: string | null;
    attempt?: number;
    trigger_type?: string;
  },
  ended: "succeeded" | "failed" | "cancelled",
  error?: RunFailure,
  lost = false,
): Promise<void> {
  if (run.trigger_type === PREVIEW_TRIGGER) {
    await auditPreview(kernel, run.id, ended).catch((failure) =>
      kernel.log.error({ err: failure, run: run.id }, "a preview could not be audited"),
    );
    return;
  }
  if (!run.model_run_id) return;
  const { endLandedModelRun } = await import("./pipelines.js");
  if (ended === "cancelled") {
    await endLandedModelRun(kernel, run.model_run_id, "cancelled", {
      code: "cancelled",
      message: "The run was canceled while its code was running. Nothing was written.",
    });
  } else if (ended === "failed") {
    const failure = codeFailure(error ?? { message: "The code failed without saying why." }, lost);
    // Where in the model's own file, as a script's failure is placed (`runs/:id/insight`).
    const location =
      failure.stack && error?.stack
        ? await kernel.db
            .selectFrom("run")
            .select("bundle_id")
            .where("id", "=", run.id)
            .executeTakeFirst()
            .then((found) =>
              found ? failureLocation(kernel, found.bundle_id, error.stack as string) : undefined,
            )
            .catch(() => undefined)
        : undefined;
    await endLandedModelRun(kernel, run.model_run_id, "failed", {
      ...failure,
      ...(location ? { location } : {}),
    });
  }
  const attempt =
    run.attempt ??
    (
      await kernel.db
        .selectFrom("run")
        .select("attempt")
        .where("id", "=", run.id)
        .executeTakeFirst()
    )?.attempt;
  if (attempt !== undefined) {
    await afterLandingAttempt(kernel, { kind: "run", id: run.id, attempt }).catch((failure) =>
      kernel.log.warn({ err: failure, run: run.id }, "a model run's landing could not be settled"),
    );
  }
  if (ended === "succeeded") {
    // The code ended without committing its rows: a runner older than this, or one that never
    // opened a session. Nothing of it will be written.
    await endLandedModelRun(kernel, run.model_run_id, "failed", {
      code: "not_landed",
      message: "The code ended without handing its rows to Volvel. Nothing was written.",
    });
  }
}

/** How long a worker's run or task has been over before its model run counts as left behind. */
const LEFT_MS = 60_000;

/**
 * The background step `left model runs`: ends the model runs whose work on a worker is over and
 * that nothing ended with it (#1239). The work's end is stored first and the model run's after it,
 * so a replica that stops between the two, or loses its database, leaves the model run under way,
 * and every later run of the model waits behind it. One whose rows were committed is its write's,
 * and one whose rows may be saved (`asking`) is its database's to end: both are left.
 */
export async function endLeftModelRuns(kernel: Kernel, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - LEFT_MS);
  const left = await sql<{ model_run_id: string; run_id: string | null; task_id: string | null }>`
    select m.id as model_run_id, r.id as run_id, t.id as task_id
    from model_run m
    left join run r on r.id = m.run_id
    left join lateral (
      select id, status, finished_at from task
      where m.run_id is null and tenant_id = m.tenant_id and kind = 'extract'
        and subject = m.id::text
      order by id desc limit 1
    ) t on true
    where m.status in ('queued', 'running') and m.backend_pid is null
      and coalesce(m.error ->> 'code', '') <> 'asking'
      and (
        (r.status in ('succeeded', 'failed', 'cancelled') and r.finished_at < ${before})
        or (t.status in ('succeeded', 'failed') and t.finished_at < ${before})
        -- One that hung for so long that retention took its worker's run.
        or (m.run_id is not null and r.id is null)
      )
      and not exists (
        select 1 from landing_session s
        where s.model_run_id = m.id and s.job_id is not null
      )
    order by m.id limit 100
  `.execute(kernel.db);
  const end = async (one: (typeof left.rows)[number]) => {
    kernel.log.warn({ modelRun: one.model_run_id }, "a model run was left behind by its work");
    if (one.task_id) {
      const { endLeftExtract } = await import("./data/extract-run.js");
      await endLeftExtract(kernel, one.model_run_id, one.task_id);
      return;
    }
    const run = one.run_id
      ? await kernel.db
          .selectFrom("run")
          .select(["id", "model_run_id", "attempt", "status", "error"])
          .where("id", "=", one.run_id)
          .executeTakeFirst()
      : undefined;
    if (!run) {
      const { endLandedModelRun } = await import("./pipelines.js");
      const failure = codeFailure({ message: LOST_RUN });
      await endLandedModelRun(kernel, one.model_run_id, "failed", failure);
      return;
    }
    await afterModelWork(
      kernel,
      run,
      run.status as "succeeded" | "failed" | "cancelled",
      (run.error as RunFailure | null) ?? undefined,
    );
  };
  for (const one of left.rows) {
    // One whose database does not answer is tried again in a minute, and keeps no other waiting.
    await end(one).catch((error) =>
      kernel.log.error(
        { err: error, modelRun: one.model_run_id },
        "a model run could not be ended",
      ),
    );
  }
  return left.rows.length;
}

/** How long a preview waits for a worker before it is canceled: a person is watching (§8). */
export const PREVIEW_NO_WORKER_MS = 30_000;
/** A preview's time limit, or the model's own if that is lower (decision 0017 §8). */
export const PREVIEW_SECONDS = 60;

/**
 * The background step `waiting for workers`: a code model's run that no worker has taken in ten
 * minutes, with no worker that takes such work heard from in that time, is canceled, and its model
 * run fails, saying so (decision 0017 §4); its downstream models are then Blocked, as for any
 * failure. A preview no worker took in thirty seconds is
 * canceled, saying so (§8).
 */
export async function failUntakenModelRuns(kernel: Kernel, now = new Date()): Promise<number> {
  const due = await kernel.db
    .selectFrom("run")
    .select(["id", "tenant_id", "workspace_id", "pool", "model_run_id", "trigger_type"])
    .select(workerHeardSince("run", new Date(now.getTime() - PREVIEW_NO_WORKER_MS)).as("heard"))
    .where("status", "=", "queued")
    .where("started_at", "is", null)
    .where((eb) =>
      eb.or([
        eb.and([
          eb("model_run_id", "is not", null),
          eb("created_at", "<", new Date(now.getTime() - NO_WORKER_MS)),
          // With one there, it waits for its turn: behind the workspace's limit, or a busy worker.
          eb.not(workerHeardSince("run", new Date(now.getTime() - NO_WORKER_MS))),
        ]),
        eb.and([
          eb("trigger_type", "=", PREVIEW_TRIGGER),
          eb("created_at", "<", new Date(now.getTime() - PREVIEW_NO_WORKER_MS)),
        ]),
      ]),
    )
    .orderBy("id")
    .limit(100)
    .execute();
  let ended = 0;
  for (const one of due) {
    const preview = one.trigger_type === PREVIEW_TRIGGER;
    const at = { tenantId: one.tenant_id, workspaceId: one.workspace_id, pool: one.pool };
    const said = !preview
      ? ((await noTaker(kernel.db, at, "run")) ?? noWorkerWords(one.pool))
      : one.heard
        ? previewBusyWords(one.pool)
        : previewNoWorkerWords(one.pool);
    // `cancelRun` takes the job, then the run, as a claim does; one taken meanwhile is left be.
    const canceled = await kernel.db
      .transaction()
      .execute(async (trx) => {
        const run = await cancelRun(kernel, trx, one.workspace_id, one.id);
        if (run.started_at) throw new Error("taken meanwhile");
        await trx
          .updateTable("run")
          .set({ error: JSON.stringify({ message: said }) })
          .where("id", "=", one.id)
          .execute();
        return takeCanceled(trx);
      })
      .catch(() => undefined);
    if (!canceled) continue;
    ended += 1;
    if (preview) {
      await announceCanceled(kernel, canceled);
      continue;
    }
    const { endLandedModelRun } = await import("./pipelines.js");
    await endLandedModelRun(kernel, one.model_run_id as string, "failed", {
      code: "no_worker",
      message: said,
    });
  }
  return ended;
}

/** How long a model waits for a worker that is there before a person is told (#1206). */
const WAIT_TOLD_MS = 30 * 60_000;

/**
 * Tells a person, once for each pipeline run, that a model of it still waits for a worker: workers
 * of the pool are there, so the run does not fail, and its table gets old. A run that nobody will
 * take fails instead, with its own alert.
 */
export async function tellOfWaits(kernel: Kernel, now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - WAIT_TOLD_MS);
  const owed = await sql<{ id: string; model_path: string; pool: string | null }>`
    with waits as (
      select distinct on (m.pipeline_run_id) m.pipeline_run_id, m.model_path, w.pool
      from (
        select model_run_id, pool from run
        where status = 'queued' and started_at is null and model_run_id is not null
          and created_at <= ${since}
        union all
        select subject::uuid, pool from task
        where status = 'queued' and kind = 'extract' and subject is not null
          and created_at <= ${since}
      ) w join model_run m on m.id = w.model_run_id
      order by m.pipeline_run_id, m.position
    )
    select p.id, waits.model_path, waits.pool from pipeline_run p
    join waits on waits.pipeline_run_id = p.id
    where p.status = 'running' and not p.wait_told
  `.execute(kernel.db);
  const { alertPipelineRunGoing } = await import("./execution/alerts.js");
  let told = 0;
  for (const one of owed.rows) {
    const message = `"${one.model_path}" has waited ${WAIT_TOLD_MS / 60_000} minutes for a worker. ${busyWords(one.pool)} It starts when one of them can take it. If this happens often, start another worker.`;
    if (!(await alertPipelineRunGoing(kernel, one.id, message, "waiting"))) continue;
    // Marked once it is sent: a replica that stops before this leaves it to the next look.
    const marked = await sql`
      update pipeline_run set wait_told = true where id = ${one.id} and not wait_told
    `.execute(kernel.db);
    told += Number(marked.numAffectedRows ?? 0);
  }
  return told;
}

/** What a code model's run says when no worker took it (decision 0017 §4). */
export const noWorkerWords = (pool: string | null) =>
  `No worker of the ${pool ? `"${pool}"` : "default"} pool took this run in 10 minutes. Start a worker, or check the pool's name.`;

/** What a preview says when no worker is there to run it (decision 0017 §8). */
export const previewNoWorkerWords = (pool: string | null) =>
  `No worker of the ${pool ? `"${pool}"` : "default"} pool is running, so the preview cannot run.`;

/** What a preview says when workers are there and none took it: they were busy, or it is over a limit. */
const previewBusyWords = (pool: string | null) =>
  `The workers of the ${pool ? `"${pool}"` : "default"} pool did not take the preview in ${PREVIEW_NO_WORKER_MS / 1000} seconds, because they are busy or a limit on runs is reached. Try again when other runs have ended.`;

/** Why a preview ended without its rows, in the editor's words (decision 0017 §8; #526). */
export interface PreviewEnding {
  /**
   * `no_worker`, `busy` (workers are there, and none took it), `replaced` (a newer preview of the model by the same person), `cancelled`,
   * `timed_out`, `out_of_memory`, `output` (a row that does not match), `code_failed` or `lost`.
   */
  code: string;
  message: string;
  stack?: string;
  /** Where in the model's code it was thrown, when the stack leads there. */
  location?: { file: string; line: number; column: number };
}

/**
 * How a preview that did not give its rows ended: the words its run's error has, as a model run
 * says them (`codeFailure`), and for a canceled one whether no worker took it or a newer preview
 * took its place. Nothing for one still going, or one that succeeded.
 */
export async function previewEnding(
  kernel: Kernel,
  run: {
    id: string;
    workspace_id: string;
    status: string;
    pool: string | null;
    script_path: string;
    bundle_id: string;
    started_by_type: string;
    started_by_id: string | null;
    created_at: Date;
    error: RunFailure | null;
  },
): Promise<PreviewEnding | null> {
  if (run.status === "cancelled") {
    const noWorker = previewNoWorkerWords(run.pool);
    if (run.error?.message === noWorker) return { code: "no_worker", message: noWorker };
    const busy = previewBusyWords(run.pool);
    if (run.error?.message === busy) return { code: "busy", message: busy };
    const newer = await kernel.db
      .selectFrom("run")
      .select("id")
      .where("workspace_id", "=", run.workspace_id)
      .where("trigger_type", "=", PREVIEW_TRIGGER)
      .where("script_path", "=", run.script_path)
      .where("started_by_type", "=", run.started_by_type)
      // A run started by no one's ID is nobody's to compare with: it matches nothing.
      .where(sql<boolean>`started_by_id = ${run.started_by_id}`)
      .where("created_at", ">", run.created_at)
      .executeTakeFirst();
    return newer
      ? {
          code: "replaced",
          message: "A newer preview of this model was started, so this one was canceled.",
        }
      : { code: "cancelled", message: "This preview was canceled before it ended." };
  }
  if (run.status !== "failed") return null;
  const error = run.error ?? { message: "The code failed without saying why." };
  const failure = codeFailure(error);
  if (failure.code === "timed_out") {
    // A preview's limit is its own sixty seconds, or the model's when that is lower.
    const seconds = Number(/(\d+) seconds/.exec(failure.message)?.[1] ?? PREVIEW_SECONDS);
    return {
      code: "timed_out",
      message:
        seconds < PREVIEW_SECONDS
          ? `The code took longer than the model's limit of ${seconds} seconds (\`timeoutSeconds\`), so the preview stopped.`
          : `The code took longer than a preview's limit of ${PREVIEW_SECONDS} seconds, so the preview stopped. A run may take up to the model's \`timeoutSeconds\`.`,
    };
  }
  const location =
    failure.stack && error.stack
      ? await failureLocation(kernel, run.bundle_id, error.stack).catch(() => undefined)
      : undefined;
  return {
    code: failure.code,
    // A preview writes nothing ever: "Nothing was written" says nothing here.
    message: failure.message.replace(/ Nothing was written\.$/, ""),
    ...(failure.stack ? { stack: failure.stack } : {}),
    ...(location ? { location } : {}),
  };
}

/**
 * Starts a preview of a code model's draft (decision 0017 §8), in the caller's transaction: a run
 * of the draft's code from a preview bundle, bound to no model run, on a worker of the model's
 * pool. Its rows come back as its output; nothing is landed or written. No retries, and at most
 * sixty seconds, or the model's own limit if lower. The person's last preview of the model, if
 * it is still going, is canceled: one at a time per person per model.
 */
export async function startModelPreview(
  kernel: Kernel,
  trx: Trx,
  preview: {
    workspace: { id: string; tenantId: string };
    startedBy: { type: string; id: string | null };
    path: string;
    revision: number;
    bundleId: string;
    body: ModelBody;
  },
): Promise<{ runId: string; replaced: string[] }> {
  const { workspace, startedBy, path } = preview;
  const earlier = await trx
    .selectFrom("run")
    .select("id")
    .where("workspace_id", "=", workspace.id)
    .where("trigger_type", "=", PREVIEW_TRIGGER)
    .where("script_path", "=", path)
    .where("started_by_type", "=", startedBy.type)
    // A preview started by no one's ID is nobody's earlier one: it matches nothing.
    .where(sql<boolean>`started_by_id = ${startedBy.id}`)
    .where("status", "in", ["queued", "running"])
    .execute();
  for (const one of earlier) await cancelRun(kernel, trx, workspace.id, one.id);
  const script = modelAsScript(preview.body);
  const limitSeconds = Math.min(PREVIEW_SECONDS, script.timeoutSeconds);
  const id = newId();
  const jobId = await kernel.queue.enqueue(
    queueName(workspace.id, script.worker),
    { runId: id, limitSeconds },
    { retryLimit: 0, timeoutSeconds: limitSeconds + LIMIT_GRACE_SECONDS },
    trx,
  );
  await trx
    .insertInto("run")
    .values({
      id,
      tenant_id: workspace.tenantId,
      workspace_id: workspace.id,
      resource_id: null,
      pool: script.worker ?? null,
      script_path: path,
      bundle_id: preview.bundleId,
      flow_run_id: null,
      step_node: null,
      step_item: null,
      status: "queued",
      max_attempts: 1,
      queue_job_id: jobId,
      priority: 0,
      trigger_type: PREVIEW_TRIGGER,
      trigger_detail: JSON.stringify({ draft: { path, revision: preview.revision } }),
      started_by_type: startedBy.type,
      started_by_id: startedBy.id,
      idempotency_key: id,
      input: JSON.stringify({}),
      input_ref: null,
      scheduled_for: null,
      tags: [],
      ...traceFor(undefined),
    })
    .execute();
  return { runId: id, replaced: earlier.map((one) => one.id) };
}

/** `model.previewed`: the model's path, the draft's revision, who, the run, and how it ended. */
async function auditPreview(kernel: Kernel, runId: string, ended: string) {
  const run = await kernel.db
    .selectFrom("run")
    .select([
      "tenant_id",
      "workspace_id",
      "script_path",
      "trigger_detail",
      "started_by_type",
      "started_by_id",
      "error",
      "started_at",
    ])
    .where("id", "=", runId)
    .executeTakeFirst();
  if (!run) return;
  const draft = (run.trigger_detail as { draft?: { revision?: number } }).draft;
  const output = await kernel.db
    .selectFrom("run")
    .select(sql<number | null>`jsonb_array_length(output -> 'rows')`.as("rows"))
    .where("id", "=", runId)
    .executeTakeFirst();
  await writeAudit(
    kernel.db,
    { principal: { type: run.started_by_type, id: run.started_by_id } as Principal },
    {
      action: "model.previewed",
      targetType: "model",
      targetId: run.script_path,
      tenantId: run.tenant_id,
      workspaceId: run.workspace_id,
      details: {
        model: run.script_path,
        revision: draft?.revision ?? null,
        runId,
        ended,
        // How many rows came back: never the rows.
        ...(ended === "succeeded" && output?.rows !== null && output?.rows !== undefined
          ? { rows: Number(output.rows) }
          : {}),
        ...(ended !== "succeeded" && run.error?.message ? { error: run.error.message } : {}),
      },
    },
  );
}
