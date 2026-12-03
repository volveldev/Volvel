/**
 * Cancelling one run or one flow run: the code `POST /runs/:id/cancel` and
 * `POST /flow-runs/:id/cancel` run, and the assistant's `cancel_run` and `cancel_flow_run` (#377)
 * run too, so the check, the audit entry and what is announced are the same for both.
 */
import type { Db } from "../audit.js";
import {
  announceCanceledFlows,
  cancelFlowRun,
  kickFlow,
  takeCanceledFlows,
} from "../flows/engine.js";
import type { RequestContext } from "../http.js";
import type { Kernel } from "../kernel.js";
import { announceCanceled, cancelRun, takeCanceled } from "./runs.js";

/** A run of a script (`run`) or of a flow (`flow_run`), in a workspace. */
export interface RunAt {
  tenantId: string;
  workspaceId: string;
  id: string;
}

/**
 * What a run's permission is asked of: the workspace, or the run's script or flow itself. Asked
 * before the run is looked for, so a run that is not there and one that is not allowed answer
 * the same.
 */
export async function runTarget(db: Db, table: "run" | "flow_run", at: RunAt) {
  const found = await db
    .selectFrom(table)
    .select("resource_id")
    .where("id", "=", at.id)
    .where("workspace_id", "=", at.workspaceId)
    .executeTakeFirst();
  return {
    tenantId: at.tenantId,
    workspaceId: at.workspaceId,
    ...(found?.resource_id ? { resourceId: found.resource_id } : {}),
  };
}

type Ctx = Pick<RequestContext, "mutate">;

/** Cancels a run that waits or goes, as the caller. Audited as `run.cancelled`. */
export async function cancelOneRun(kernel: Kernel, ctx: Ctx, at: RunAt) {
  let ended: ReturnType<typeof takeCanceled> = [];
  const run = await ctx.mutate(async (trx, audit) => {
    const cancelled = await cancelRun(kernel, trx, at.workspaceId, at.id);
    ended = takeCanceled(trx);
    await audit({
      action: "run.cancelled",
      targetType: "run",
      targetId: at.id,
      tenantId: at.tenantId,
      workspaceId: at.workspaceId,
      details: { script: cancelled.script_path },
    });
    return cancelled;
  });
  await announceCanceled(kernel, ended);
  return run;
}

/** Cancels a flow run and the steps it has going, as the caller. Audited as `flow_run.cancelled`. */
export async function cancelOneFlowRun(kernel: Kernel, ctx: Ctx, at: RunAt) {
  let ended: ReturnType<typeof takeCanceled> = [];
  let endedFlows: ReturnType<typeof takeCanceledFlows> = [];
  const cancelled = await ctx.mutate(async (trx, audit) => {
    const flowRun = await cancelFlowRun(kernel, trx, at.workspaceId, at.id);
    ended = takeCanceled(trx);
    endedFlows = takeCanceledFlows(trx);
    await audit({
      action: "flow_run.cancelled",
      targetType: "flow_run",
      targetId: at.id,
      tenantId: at.tenantId,
      workspaceId: at.workspaceId,
      details: { flow: flowRun.flow_path },
    });
    return flowRun;
  });
  // A canceled sub-flow lets the flow that started it move on.
  if (cancelled.parent_flow_run_id) kickFlow(kernel, cancelled.parent_flow_run_id);
  await announceCanceled(kernel, ended);
  await announceCanceledFlows(kernel, endedFlows);
  return cancelled;
}
