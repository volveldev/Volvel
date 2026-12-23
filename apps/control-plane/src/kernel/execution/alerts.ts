import type { FailureAlert } from "@volvel/db";
import { sql } from "@volvel/db";
import { mutate, SYSTEM, type Trx } from "../audit.js";
import type { Kernel } from "../kernel.js";
import { observe } from "../metrics.js";
import { pipelineRunTitleText } from "../run-title.js";
import { readConnection } from "./bindings.js";
import { type ScriptBody, startRun } from "./runs.js";
import { onTaskEnded, poolOfConnection, queueTask } from "./tasks.js";

/**
 * A notification is posted by one of the tenant's workers, not by the control
 * plane (decision 0001): the alert says `notified` once the worker has.
 */
onTaskEnded("deliver", async (kernel, task, outcome, db) => {
  const [table, id, about] = (task.subject ?? "").split(":") as [string, string?, string?];
  if (!id || !(ALERTED as readonly string[]).includes(table)) return;
  const result =
    "result" in outcome
      ? { notified: true }
      : { notified: false, notifyError: outcome.error.message };
  observe.alert(kernel.metrics, "result" in outcome ? "delivered" : "failed");
  await sql`
    update ${sql.table(table)} set alert = coalesce(alert, '{}'::jsonb) || ${JSON.stringify(result)}::jsonb
    where id = ${id} and tenant_id = ${task.tenant_id} and ${stillItsAlert(about as Going | undefined)}
  `.execute(db);
});

/** Why a run that goes on is told of. It marks the message: the one about a failure is another. */
export type Going = "no-answer" | "waiting";

const GOING_TITLE: Record<Going, string> = {
  "no-answer": "No answer from the database",
  waiting: "Still waiting for a worker",
};

/**
 * Whether a run's `alert` is still the one that is written to. A run that goes on can be told of for
 * both reasons, and then fail: its `alert` is that of the last message.
 */
const stillItsAlert = (going: Going | undefined) =>
  going ? sql`status <> 'failed' and alert->>'going' = ${going}` : sql`true`;

/** The records an alert is kept on: each says, in its `alert`, what was sent. */
const ALERTED = [
  "run",
  "flow_run",
  "pipeline_run",
  "model_freshness",
  "data_source_finding",
] as const;
type Alerted = (typeof ALERTED)[number];

/** How a notification names what it is about. */
const ALERT_TITLE: Record<Alerted, string> = {
  run: "Run failed",
  flow_run: "Run failed",
  pipeline_run: "Model run failed",
  model_freshness: "Table stale",
  data_source_finding: "Data source changed",
};

/** Kept as the alert of a failure that nobody asked to be told of: it is settled, and not shown. */
const NOT_ASKED = { none: true };

/** What a failure's `alert` shows: nothing when none was asked for. */
export const shownAlert = (alert: Record<string, unknown> | null | undefined) =>
  alert && !alert.none ? alert : null;

/**
 * Whether a failure's record does not say what became of its alert: it was not begun, or the
 * replica sending it stopped (#1162).
 */
export const NOT_SETTLED = sql<boolean>`(alert is null or not alert ?| array['none', 'suppressed', 'handlerRunId', 'handlerError', 'notified'])`;

/** The handler was started for this failure before: nothing changes, so there is nothing to audit. */
class AlreadyStarted extends Error {
  constructor(readonly runId: string) {
    super("The failure handler was started before.");
  }
}

/** One at a time tells of a failure: the replica that ended the run, or one that found it owed. */
const oneTeller = (trx: Trx, id: string) =>
  sql`select pg_advisory_xact_lock(hashtextextended(${`vx_alert:${id}`}, 0))`.execute(trx);

interface FailedRun {
  id: string;
  tenant_id: string;
  workspace_id: string;
  resource_id: string | null;
  script_path: string;
  attempt: number;
  trigger_type: string;
  error: { message: string } | null;
  /** The pool the run waited for: its failure is posted from there. */
  pool?: string | null;
}

interface Failure {
  tenantId: string;
  workspaceId: string;
  /** The run or flow run that failed. */
  id: string;
  /** The script's or flow's path, or the model a pipeline run asked for first: what alerts are counted by. */
  name: string;
  /** What the alert calls it, when not its path: a pipeline run's title (#812). */
  title?: string | undefined;
  attempt: number;
  error: string;
  /** It has not ended, and this is why a person is told. Its failure, if it comes, is another alert. */
  going?: Going | undefined;
  /** What the failed thing asks for itself. Wins over the workspace's default. */
  own?: FailureAlert | undefined;
  /** The pool of the run that failed. A flow has none of its own. */
  pool?: string | null | undefined;
}

/**
 * Tells people about a run that failed for the last time: starts the handler
 * script, posts to the notification connection, or both. The script's own
 * `onFailure` wins over the workspace's default.
 */
export async function sendAlerts(kernel: Kernel, run: FailedRun): Promise<void> {
  // A failing handler must not start another handler.
  if (run.trigger_type === "alert") return;
  const script = run.resource_id
    ? await kernel.db
        .selectFrom("resource")
        .select("body")
        .where("id", "=", run.resource_id)
        .executeTakeFirst()
    : undefined;
  const outcome = await alert(kernel, "run", {
    tenantId: run.tenant_id,
    workspaceId: run.workspace_id,
    id: run.id,
    name: run.script_path,
    attempt: run.attempt,
    error: run.error?.message ?? "The run failed.",
    own: (script?.body as unknown as ScriptBody | undefined)?.onFailure,
    pool:
      (await kernel.db.selectFrom("run").select("pool").where("id", "=", run.id).executeTakeFirst())
        ?.pool ?? null,
  });
  await keep(kernel, "run", run.id, outcome);
}

/** The same for a flow run that failed. A flow uses the workspace's alert. */
export async function alertFlowFailure(
  kernel: Kernel,
  flowRun: { id: string; tenant_id: string; workspace_id: string; flow_path: string },
  error: string,
): Promise<void> {
  const outcome = await alert(kernel, "flow_run", {
    tenantId: flowRun.tenant_id,
    workspaceId: flowRun.workspace_id,
    id: flowRun.id,
    name: flowRun.flow_path,
    attempt: 1,
    error,
  });
  await keep(kernel, "flow_run", flowRun.id, outcome);
}

/**
 * The same for a pipeline run that failed (#401): the workspace's alert, as for a flow. With
 * `going`, for one that goes on: its database has not said for minutes if it kept a model's rows
 * (decision 0014 §3), or a model of it still waits for a worker (#1206).
 */
export async function alertPipelineFailure(
  kernel: Kernel,
  run: {
    id: string;
    tenant_id: string;
    workspace_id: string;
    model_path: string;
    pipeline: string | null;
    trigger_detail: Record<string, unknown> | null;
    error: { message: string } | null;
  },
  going?: Going,
): Promise<void> {
  // A run of a whole pipeline is called by the pipeline, as every place calls it (#812).
  const title = pipelineRunTitleText(run);
  await keep(
    kernel,
    "pipeline_run",
    run.id,
    await alert(kernel, "pipeline_run", {
      tenantId: run.tenant_id,
      workspaceId: run.workspace_id,
      id: run.id,
      name: run.model_path,
      ...(title !== run.model_path ? { title } : {}),
      attempt: 1,
      error: run.error?.message ?? "The pipeline run failed.",
      going,
    }),
    going,
  );
}

/** A model's table past its freshness (#401), through the same alert as a failure. */
export async function alertModelStale(
  kernel: Kernel,
  stale: {
    id: string;
    tenant_id: string;
    workspace_id: string;
    model_path: string;
    message: string;
  },
): Promise<void> {
  await keep(
    kernel,
    "model_freshness",
    stale.id,
    await alert(kernel, "model_freshness", {
      tenantId: stale.tenant_id,
      workspaceId: stale.workspace_id,
      id: stale.id,
      name: stale.model_path,
      attempt: 1,
      error: stale.message,
    }),
  );
}

/**
 * A change in a data source that breaks an extract (decision 0026 §6): sent once, when the finding
 * is made, through the workspace's failure alert, and kept on the finding.
 */
export async function alertSourceFinding(
  kernel: Kernel,
  finding: {
    id: string;
    tenant_id: string;
    workspace_id: string;
    model_path: string;
    message: string;
  },
): Promise<void> {
  await keep(
    kernel,
    "data_source_finding",
    finding.id,
    await alert(kernel, "data_source_finding", {
      tenantId: finding.tenant_id,
      workspaceId: finding.workspace_id,
      id: finding.id,
      name: finding.model_path,
      attempt: 1,
      error: finding.message,
    }),
  );
}

async function keep(
  kernel: Kernel,
  table: Alerted,
  id: string,
  outcome: Record<string, unknown> | undefined,
  going?: Going,
) {
  if (!outcome) {
    if (table === "model_freshness" || table === "data_source_finding") return;
    await sql`update ${sql.table(table)} set alert = ${JSON.stringify(NOT_ASKED)}::jsonb where id = ${id} and alert is null${going ? sql` and status <> 'failed'` : sql``}`.execute(
      kernel.db,
    );
    return;
  }
  // A worker may have delivered already; what it said stands.
  await sql`update ${sql.table(table)} set alert = ${JSON.stringify(outcome)}::jsonb || coalesce(alert, '{}'::jsonb) where id = ${id} and ${stillItsAlert(going)}`.execute(
    kernel.db,
  );
}

async function alert(
  kernel: Kernel,
  table: Alerted,
  failure: Failure,
): Promise<Record<string, unknown> | undefined> {
  const workspace = await kernel.db
    .selectFrom("workspace")
    .select(["failure_alert", "slug"])
    .where("id", "=", failure.workspaceId)
    .executeTakeFirstOrThrow();
  // A script's own `onFailure` replaces the workspace's default; it is not added to it. One that
  // names nothing (an empty object) asks for nothing of its own, so the default stands.
  const wanted: FailureAlert =
    failure.own && (failure.own.script || failure.own.notify)
      ? failure.own
      : (workspace.failure_alert ?? {});
  if (!wanted.script && !wanted.notify) return undefined;

  // One alert per script or flow per window: the rest are counted on it, not sent.
  // A run that goes on is told of once by itself, and a person has to act: it is always sent.
  const gated = failure.going
    ? await beginGoing(kernel, failure.id, failure.going)
    : await gate(kernel, table, failure);
  if (gated.suppressed) {
    observe.alert(kernel.metrics, "suppressed");
    return { suppressed: true, sameAs: gated.sameAs };
  }

  const summary = {
    id: failure.id,
    script: failure.name,
    ...(failure.title ? { title: failure.title } : {}),
    attempt: failure.attempt,
    error:
      gated.missed > 0
        ? `${failure.error} (and ${gated.missed} more failure${gated.missed === 1 ? "" : "s"} since the last alert)`
        : failure.error,
  };
  const outcome: Record<string, unknown> = { alertedAt: new Date().toISOString() };

  if (wanted.script) {
    try {
      const handler = await mutate(kernel.db, { principal: SYSTEM }, async (trx, audit) => {
        await oneTeller(trx, failure.id);
        const started = await startRun(kernel, trx, {
          tenantId: failure.tenantId,
          workspaceId: failure.workspaceId,
          script: wanted.script as string,
          input: { run: summary },
          trigger: { type: "alert", detail: { failedRunId: failure.id } },
          startedBy: { type: "system", id: null },
          idempotencyKey: `alert:${failure.going ? `${failure.going}:` : ""}${failure.id}`,
        });
        if (!started.created) throw new AlreadyStarted(started.run.id);
        await audit({
          action: "run.alert_started",
          targetType: "run",
          targetId: started.run.id,
          tenantId: failure.tenantId,
          workspaceId: failure.workspaceId,
          details: { failedRunId: failure.id, script: wanted.script },
        });
        return started.run;
      });
      outcome.handlerRunId = handler.id;
    } catch (error) {
      if (error instanceof AlreadyStarted) outcome.handlerRunId = error.runId;
      else outcome.handlerError = (error as Error).message;
    }
  }

  if (wanted.notify) {
    try {
      const connection = await readConnection(kernel, kernel.db, {
        tenantId: failure.tenantId,
        workspaceId: failure.workspaceId,
        path: wanted.notify,
      });
      if (!connection)
        throw new Error(`The connection "${wanted.notify}" is not set up in this workspace.`);
      const subject = `${table}:${failure.id}${failure.going ? `:${failure.going}` : ""}`;
      const task: Parameters<typeof queueTask>[1] = {
        tenantId: failure.tenantId,
        workspaceId: failure.workspaceId,
        // The run's own pool; a flow has none, so where a script that uses the connection runs.
        pool:
          failure.pool ?? (await poolOfConnection(kernel.db, failure.workspaceId, wanted.notify)),
        kind: "deliver",
        subject,
        request: {
          connection: wanted.notify,
          payload: {
            text: `${failure.going ? GOING_TITLE[failure.going] : ALERT_TITLE[table]}: ${failure.title ?? summary.script} in ${workspace.slug}. ${summary.error}`,
            run: { ...summary, workspace: workspace.slug },
          },
        },
      };
      await kernel.db.transaction().execute(async (trx) => {
        await oneTeller(trx, failure.id);
        const queued = await trx
          .selectFrom("task")
          .select("id")
          .where("tenant_id", "=", failure.tenantId)
          .where("kind", "=", "deliver")
          .where("subject", "=", subject)
          .executeTakeFirst();
        if (!queued) await queueTask(trx, task);
      });
      // Said once a worker has posted it.
      outcome.notified = null;
    } catch (error) {
      outcome.notified = false;
      outcome.notifyError = (error as Error).message;
    }
  }
  return outcome;
}

/** How long one alert stands for a script or a flow: failures within it are counted on it. */
export const ALERT_WINDOW_MS = 10 * 60_000;

/**
 * Whether a failure is alerted, or counted on an alert already sent for the
 * same script or flow in the window. Decided under a lock per script or flow,
 * so that replicas agree; the failure's own record says it was alerted before
 * the lock is let go. `missed` is how many were counted on the alert before
 * this one, for its message to say.
 */
async function gate(
  kernel: Kernel,
  table: Alerted,
  failure: Failure,
): Promise<{ suppressed: true; sameAs: string } | { suppressed: false; missed: number }> {
  const column =
    table === "run" ? sql`script_path` : table === "flow_run" ? sql`flow_path` : sql`model_path`;
  return kernel.db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtext(${`alert:${failure.workspaceId}:${table}:${failure.name}`}))`.execute(
      trx,
    );
    // A pipeline run that has not failed was told of as it goes on: no failure is counted on that.
    const last = await sql<{ id: string; alert: Record<string, unknown>; recent: boolean }>`
      select id, alert,
        (alert->>'alertedAt')::timestamptz > now() - make_interval(secs => ${ALERT_WINDOW_MS / 1000}) as recent
      from ${sql.table(table)}
      where workspace_id = ${failure.workspaceId} and ${column} = ${failure.name}
        and id <> ${failure.id} and alert ? 'alertedAt'
        ${table === "pipeline_run" ? sql`and status = 'failed'` : sql``}
      order by (alert->>'alertedAt')::timestamptz desc
      limit 1
    `.execute(trx);
    const previous = last.rows[0];
    // Begun by a replica that stopped, or by one that is slow: it was let through then.
    const own = await sql<{ alert: Record<string, unknown> | null }>`
      select alert from ${sql.table(table)} where id = ${failure.id}
    `.execute(trx);
    const had = own.rows[0]?.alert;
    if (had?.suppressed) return { suppressed: true as const, sameAs: String(had.sameAs) };
    if (!had?.alertedAt && previous?.recent) {
      const counted = JSON.stringify({ suppressed: true, sameAs: previous.id });
      await sql`
        update ${sql.table(table)} set alert = ${counted}::jsonb where id = ${failure.id}
      `.execute(trx);
      await sql`
        update ${sql.table(table)} set alert = alert || jsonb_build_object(
          'repeats', coalesce((alert->>'repeats')::int, 0) + 1,
          'lastRepeatAt', ${new Date().toISOString()}::text)
        where id = ${previous.id}
      `.execute(trx);
      return { suppressed: true as const, sameAs: previous.id };
    }
    // This one is the alert now; a failure that comes while it is being sent is counted on it.
    await sql`
      update ${sql.table(table)}
      set alert = jsonb_build_object('alertedAt', ${new Date().toISOString()}::text) || coalesce(alert, '{}'::jsonb)
      where id = ${failure.id}
    `.execute(trx);
    return { suppressed: false as const, missed: Number(previous?.alert.repeats ?? 0) };
  });
}

/** Its `alert` is this message's now, so that what became of an earlier one is not taken for it. */
async function beginGoing(kernel: Kernel, id: string, going: Going) {
  await sql`
    update pipeline_run set alert = ${JSON.stringify({ alertedAt: new Date().toISOString(), going })}::jsonb
    where id = ${id} and status <> 'failed' and alert->>'going' is distinct from ${going}
  `.execute(kernel.db);
  return { suppressed: false as const, missed: 0 };
}

/**
 * The alert of a pipeline run that goes on, by its ID. Safe to call twice: it is sent once. Says
 * whether it was sent. One that cannot be is logged, and is still owed.
 */
export async function alertPipelineRunGoing(
  kernel: Kernel,
  pipelineRunId: string,
  message: string,
  going: Going,
): Promise<boolean> {
  const run = await kernel.db
    .selectFrom("pipeline_run")
    .selectAll()
    .where("id", "=", pipelineRunId)
    .executeTakeFirst();
  if (!run) return false;
  try {
    await alertPipelineFailure(kernel, { ...run, error: { message } }, going);
    return true;
  } catch (error) {
    kernel.log.error({ err: error, pipelineRun: pipelineRunId }, "an alert could not be sent");
    return false;
  }
}
