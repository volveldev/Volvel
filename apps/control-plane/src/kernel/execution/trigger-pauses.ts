/**
 * Pausing and resuming one trigger: the code `PUT` and `DELETE /trigger-pauses/*` run, and the
 * assistant's `pause_trigger` and `resume_trigger` (#377) run too, so the two cannot drift apart.
 */
import type { Db } from "../audit.js";
import { notFound } from "../errors.js";
import type { RequestContext } from "../http.js";
import type { Kernel } from "../kernel.js";
import { instanceTriggersPaused } from "./control.js";

/** Where a trigger is: its workspace, its path, and its node in a flow (empty otherwise). */
export interface TriggerAt {
  tenantId: string;
  workspaceId: string;
  path: string;
  node: string;
}

type Ctx = Pick<RequestContext, "mutate" | "principal">;

/** A deployed trigger at `at`, with its kind and its own pause, or a 404 in the route's words. */
export async function findTrigger(db: Db, at: TriggerAt) {
  const found = await db
    .selectFrom("trigger_state")
    .innerJoin("resource", "resource.id", "trigger_state.resource_id")
    .leftJoin("trigger_pause", (join) =>
      join
        .onRef("trigger_pause.workspace_id", "=", "trigger_state.workspace_id")
        .onRef("trigger_pause.path", "=", "resource.path")
        .onRef("trigger_pause.node_id", "=", "trigger_state.node_id"),
    )
    .select([
      "trigger_state.resource_id",
      "trigger_state.type",
      "trigger_state.target_kind",
      "trigger_state.target_path",
      "trigger_pause.paused_at",
    ])
    .where("trigger_state.workspace_id", "=", at.workspaceId)
    .where("resource.path", "=", at.path)
    .where("trigger_state.node_id", "=", at.node)
    .executeTakeFirst();
  if (!found) throw notFound("That trigger");
  return found;
}

/** What else holds a trigger besides its own pause: the instance's pause or its workspace's. */
export async function heldBy(
  kernel: Kernel,
  workspaceId: string,
): Promise<"instance" | "workspace" | null> {
  if (await instanceTriggersPaused(kernel)) return "instance";
  const workspace = await kernel.db
    .selectFrom("workspace")
    .select("triggers_paused")
    .where("id", "=", workspaceId)
    .executeTakeFirst();
  return workspace?.triggers_paused ? "workspace" : null;
}

/** Pauses one trigger, or says why again on one already paused. Audited as `trigger.paused`. */
export async function pauseTrigger(
  kernel: Kernel,
  ctx: Ctx,
  at: TriggerAt,
  reason: string | undefined,
): Promise<void> {
  await findTrigger(kernel.db, at);
  const by = ctx.principal.type === "member" ? ctx.principal.id : null;
  await ctx.mutate(async (trx, audit) => {
    await trx
      .insertInto("trigger_pause")
      .values({
        workspace_id: at.workspaceId,
        tenant_id: at.tenantId,
        path: at.path,
        node_id: at.node,
        reason: reason ?? "",
        paused_by: by,
      })
      .onConflict((c) =>
        c.columns(["workspace_id", "path", "node_id"]).doUpdateSet({
          reason: reason ?? "",
          paused_at: new Date(),
          paused_by: by,
        }),
      )
      .execute();
    await audit({
      action: "trigger.paused",
      targetType: "trigger",
      targetId: null,
      tenantId: at.tenantId,
      workspaceId: at.workspaceId,
      details: { path: at.path, node: at.node, ...(reason ? { reason } : {}) },
    });
  });
}

/** Takes away the pause on one trigger, or a 404 when it has none. Audited as `trigger.resumed`. */
export async function resumeTrigger(ctx: Ctx, at: TriggerAt): Promise<void> {
  await ctx.mutate(async (trx, audit) => {
    const removed = await trx
      .deleteFrom("trigger_pause")
      .where("workspace_id", "=", at.workspaceId)
      .where("path", "=", at.path)
      .where("node_id", "=", at.node)
      .executeTakeFirst();
    if (Number(removed.numDeletedRows) === 0) throw notFound("A pause on that trigger");
    await audit({
      action: "trigger.resumed",
      targetType: "trigger",
      targetId: null,
      tenantId: at.tenantId,
      workspaceId: at.workspaceId,
      details: { path: at.path, node: at.node },
    });
  });
}
