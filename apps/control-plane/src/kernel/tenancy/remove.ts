import { sql } from "@volvel/db";
import { changingAccess } from "../access-lock.js";
import type { Audit, Trx } from "../audit.js";
import { workspaceSchema } from "../data/apply.js";
import { querySchema } from "../data/query/views.js";
import { conflict, HttpError } from "../errors.js";
import type { Kernel } from "../kernel.js";
import { stripIfNoMembership } from "../sign-ins.js";
import { deleteOwned, storedKeys } from "./tables.js";

/** Work still going on. Deleting underneath it would leave a worker holding a run that no longer exists. */
async function refuseWhileBusy(trx: Trx, scope: { tenantId: string } | { workspaceId: string }) {
  const [column, id] =
    "tenantId" in scope
      ? (["tenant_id", scope.tenantId] as const)
      : (["workspace_id", scope.workspaceId] as const);
  const runs = await trx
    .selectFrom("run")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where(column, "=", id)
    .where("status", "in", ["queued", "running"])
    .executeTakeFirstOrThrow();
  const flows = await trx
    .selectFrom("flow_run")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where(column, "=", id)
    .where("status", "=", "running")
    .executeTakeFirstOrThrow();
  // A model's write runs in the control plane, not on a worker, and is as much under way.
  const models = await trx
    .selectFrom("pipeline_run")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where(column, "=", id)
    .where("finished_at", "is", null)
    .executeTakeFirstOrThrow();
  const busy = Number(runs.n) + Number(flows.n) + Number(models.n);
  if (busy > 0) {
    throw conflict(
      `${Number(runs.n)} runs, ${Number(flows.n)} flow runs and ${Number(models.n)} model runs are still in progress. Pause the triggers, let them finish or cancel them, then try again.`,
    );
  }
}

/** Drops the custom tables of some workspaces, wherever the tenant keeps them. */
async function dropTables(kernel: Kernel, trx: Trx, tenantId: string, workspaceIds: string[]) {
  if (workspaceIds.length === 0) return 0;
  const { db } = await kernel.data.within(trx, tenantId);
  for (const id of workspaceIds) {
    // The query views first: they read the tables, and the schema they are in goes with them.
    await sql`drop schema if exists ${sql.id(querySchema(id))} cascade`.execute(db);
    await sql`drop schema if exists ${sql.id(workspaceSchema(id))} cascade`.execute(db);
  }
  const gone = await db
    .deleteFrom("data_table")
    .where("workspace_id", "in", workspaceIds)
    .executeTakeFirst();
  return Number(gone.numDeletedRows);
}

/** Removes objects from the store once the rows that pointed at them are gone for good. */
export async function removeStored(kernel: Kernel, keys: string[]) {
  for (const key of keys) {
    await kernel.storage
      .remove(key)
      .catch((error) =>
        kernel.log.warn({ err: error, key }, "a stored object could not be removed"),
      );
  }
}

/**
 * Deletes a workspace: its resources, bindings, secrets, history, custom
 * tables and files. Returns the stored objects to remove after the commit.
 *
 * A production workspace goes only when the caller says the person asking
 * holds the permission for exactly that, which no role has unless it was
 * written into it.
 */
export async function deleteWorkspace(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  workspace: { id: string; tenantId: string; slug: string },
  options: { production?: boolean } = {},
) {
  // The roles given in the workspace, or on what is in it, go with it: a change to access (#327).
  const bound = await sql`
    select 1 from binding b left join resource r on r.id = b.resource_id
    where b.workspace_id = ${workspace.id} or r.workspace_id = ${workspace.id}
    limit 1`.execute(trx);
  if (bound.rows.length > 0) await changingAccess(trx, workspace.tenantId);
  const row = await trx
    .selectFrom("workspace")
    .select(["type", "name"])
    .where("id", "=", workspace.id)
    .forUpdate()
    .executeTakeFirstOrThrow();
  if (row.type !== "dev" && !options.production) {
    throw conflict(
      "A production workspace is deleted only by someone given the permission to delete production.",
    );
  }
  await refuseWhileBusy(trx, { workspaceId: workspace.id });
  const keys = await storedKeys(trx, { workspaceId: workspace.id });
  const tables = await dropTables(kernel, trx, workspace.tenantId, [workspace.id]);

  // Workspaces that promoted to this one are left without a link.
  await trx
    .updateTable("workspace")
    .set({ linked_workspace_id: null })
    .where("linked_workspace_id", "=", workspace.id)
    .execute();
  await trx
    .updateTable("workspace")
    .set({ active_bundle_id: null })
    .where("id", "=", workspace.id)
    .execute();
  const counts = await deleteOwned(trx, { workspaceId: workspace.id });
  await audit({
    action: "workspace.deleted",
    targetType: "workspace",
    targetId: workspace.id,
    tenantId: workspace.tenantId,
    // The workspace is gone, so the entry belongs to the tenant.
    details: {
      slug: workspace.slug,
      name: row.name,
      type: row.type,
      tables,
      files: counts.file ?? 0,
    },
  });
  return keys;
}

/**
 * Deletes a tenant and everything it owns on this instance. Its audit entries
 * stay, and so do its members' accounts, which belong to the instance.
 */
export async function deleteTenant(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  tenantId: string,
  options: {
    /**
     * Go on when the tenant's own database cannot be reached: its tables are left where they
     * are, and the entry says so. Without it, an unreachable database refuses the deletion.
     */
    tablesLeftBehind?: boolean;
  } = {},
) {
  // Everyone's place in the tenant goes with it (#327).
  await changingAccess(trx, tenantId);
  const tenant = await trx
    .selectFrom("tenant")
    .select(["slug", "name"])
    .where("id", "=", tenantId)
    .forUpdate()
    .executeTakeFirstOrThrow();
  await refuseWhileBusy(trx, { tenantId });
  const keys = await storedKeys(trx, { tenantId });
  const workspaces = await trx
    .selectFrom("workspace")
    .select("id")
    .where("tenant_id", "=", tenantId)
    .execute();
  let leftIn: string | null = null;
  let tables = 0;
  try {
    tables = await dropTables(
      kernel,
      trx,
      tenantId,
      workspaces.map((workspace) => workspace.id),
    );
  } catch (error) {
    if (
      !options.tablesLeftBehind ||
      !(error instanceof HttpError) ||
      error.problemCode !== "data_location_unavailable"
    ) {
      throw error;
    }
    leftIn = await kernel.data.locationOf(tenantId, trx);
  }
  await trx
    .updateTable("workspace")
    .set({ linked_workspace_id: null, active_bundle_id: null })
    .where("tenant_id", "=", tenantId)
    .execute();
  const people = (
    await trx
      .selectFrom("tenant_member")
      .select("member_id")
      .where("tenant_id", "=", tenantId)
      .execute()
  ).map((row) => row.member_id);
  const counts = await deleteOwned(trx, { tenantId });
  await trx.deleteFrom("tenant").where("id", "=", tenantId).execute();
  // A member who belonged to nothing else keeps nothing that can sign in. The tenant has no log
  // of its own any more, so the entries are the instance's.
  for (const memberId of people) await stripIfNoMembership(trx, audit, memberId);
  // Recorded for the instance: the tenant has no log of its own any more.
  await audit({
    action: "tenant.deleted",
    targetType: "tenant",
    targetId: tenantId,
    details: {
      slug: tenant.slug,
      name: tenant.name,
      workspaces: workspaces.length,
      tables,
      files: counts.file ?? 0,
      // Its database could not be reached: the tables are still there, and an operator of that
      // database may drop their schemas by hand.
      ...(leftIn
        ? { tablesLeftIn: leftIn, schemas: workspaces.map((one) => workspaceSchema(one.id)) }
        : {}),
    },
  });
  return keys;
}
