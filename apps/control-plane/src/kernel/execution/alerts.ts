import type { FailureAlert } from "@volvel/db";
import { sql } from "@volvel/db";
import { mutate, SYSTEM } from "../audit.js";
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
  const [table, id] = (task.subject ?? "").split(":") as [string, string | undefined];
  if (!id || !(ALERTED as readonly string[]).includes(table)) return;
  const result =
    "result" in outcome
      ? { notified: true }
      : { notified: false, notifyError: outcome.error.message };
  observe.alert(kernel.metrics, "result" in outcome ? "delivered" : "failed");
  await sql`
    update ${sql.table(table)} set alert = coalesce(alert, '{}'::jsonb) || ${JSON.stringify(result)}::jsonb
    where id = ${id} and tenant_id = ${task.tenant_id}
  `.execute(db);
});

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

/** Why a run that goes on is told of. */
export type Going = "no-answer" | "waiting";

const GOING_TITLE: Record<Going, string> = {
  "no-answer": "No answer from the database",
  waiting: "Still waiting for a worker",
};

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
  if (outcome) {
    await kernel.db
      .updateTable("run")
      // A worker may have delivered already; what it said stands.
      .set({ alert: sql`${JSON.stringify(outcome)}::jsonb || coalesce(alert, '{}'::jsonb)` })
      .where("id", "=", run.id)
      .execute();
  }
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
  if (outcome) {
    await kernel.db
      .updateTable("flow_run")
      // A worker may have delivered already; what it said stands.
      .set({ alert: sql`${JSON.stringify(outcome)}::jsonb || coalesce(alert, '{}'::jsonb)` })
      .where("id", "=", flowRun.id)
      .execute();
  }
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
) {
  if (!outcome) return;
  // A worker may have delivered already; what it said stands.
  await sql`update ${sql.table(table)} set alert = ${JSON.stringify(outcome)}::jsonb || coalesce(alert, '{}'::jsonb) where id = ${id}`.execute(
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
    ? { suppressed: false as const, missed: 0 }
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
        const started = await startRun(kernel, trx, {
          tenantId: failure.tenantId,
          workspaceId: failure.workspaceId,
          script: wanted.script as string,
          input: { run: summary },
          trigger: { type: "alert", detail: { failedRunId: failure.id } },
          startedBy: { type: "system", id: null },
          idempotencyKey: `alert:${failure.going ? `${failure.going}:` : ""}${failure.id}`,
        });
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
      outcome.handlerError = (error as Error).message;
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
      await queueTask(kernel.db, {
        tenantId: failure.tenantId,
        workspaceId: failure.workspaceId,
        // The run's own pool; a flow has none, so where a script that uses the connection runs.
        pool:
          failure.pool ?? (await poolOfConnection(kernel.db, failure.workspaceId, wanted.notify)),
        kind: "deliver",
        subject: `${table}:${failure.id}`,
        request: {
          connection: wanted.notify,
          payload: {
            text: `${failure.going ? GOING_TITLE[failure.going] : ALERT_TITLE[table]}: ${failure.title ?? summary.script} in ${workspace.slug}. ${summary.error}`,
            run: { ...summary, workspace: workspace.slug },
          },
        },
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
    const last = await sql<{ id: string; alert: Record<string, unknown>; recent: boolean }>`
      select id, alert,
        (alert->>'alertedAt')::timestamptz > now() - make_interval(secs => ${ALERT_WINDOW_MS / 1000}) as recent
      from ${sql.table(table)}
      where workspace_id = ${failure.workspaceId} and ${column} = ${failure.name}
        and id <> ${failure.id} and alert ? 'alertedAt'
      order by (alert->>'alertedAt')::timestamptz desc
      limit 1
    `.execute(trx);
    const previous = last.rows[0];
    if (previous?.recent) {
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
      set alert = coalesce(alert, '{}'::jsonb) || jsonb_build_object('alertedAt', ${new Date().toISOString()}::text)
      where id = ${failure.id}
    `.execute(trx);
    return { suppressed: false as const, missed: Number(previous?.alert.repeats ?? 0) };
  });
}

/** The alert of a pipeline run that goes on, by its ID. One that cannot be sent is logged. */
export async function alertPipelineRunGoing(
  kernel: Kernel,
  pipelineRunId: string,
  message: string,
  going: Going,
): Promise<void> {
  const run = await kernel.db
    .selectFrom("pipeline_run")
    .selectAll()
    .where("id", "=", pipelineRunId)
    .executeTakeFirst();
  if (!run) return;
  await alertPipelineFailure(kernel, { ...run, error: { message } }, going).catch((error) =>
    kernel.log.error({ err: error, pipelineRun: pipelineRunId }, "an alert could not be sent"),
  );
}
