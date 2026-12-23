import { setTimeout as sleep } from "node:timers/promises";
import { sql } from "@volvel/db";
import { changingAccess } from "../access-lock.js";
import type { Audit, Trx } from "../audit.js";
import { workspaceSchema } from "../data/apply.js";
import { ASKING } from "../data/model-run.js";
import { querySchema } from "../data/query/views.js";
import { conflict, HttpError } from "../errors.js";
import type { Kernel } from "../kernel.js";
import { removeObjectsLater } from "../object-removal.js";
import { stripIfNoMembership } from "../sign-ins.js";
import { deleteOwned, storedKeys } from "./tables.js";

/**
 * How a deletion takes its locks (#786). A deletion is one transaction, and on a tenant with a
 * long history it holds them for many seconds. It takes them in this order:
 *
 * 1. the access lock of the tenant, alone (`changingAccess`): no change to access and no write
 *    that is asked again comes between;
 * 2. the row of the tenant, or of the workspace (`for update`): from here, a new row that refers
 *    to it waits for the deletion, because its foreign key takes a key share of that row. A new
 *    run, event, file, worker, task or figure waits, so a run cannot start or be claimed;
 * 3. the custom tables of its workspaces, in the order of their names (`dropTables`): from here,
 *    a worker's write to them, and a model's write, waits;
 * 4. the rows it deletes, as it deletes them.
 *
 * From 2 on, no lock is waited for longer than `DELETION_LOCK_WAIT_MS`. A write that holds what
 * the deletion asks for may itself be waiting for the deletion, at its foreign key: neither would
 * end. Postgres stops one of the two after its `deadlock_timeout` (1 s unless set), and it was the
 * deletion that answered 500. Waiting less than that, the deletion gives up first, and the route
 * tries it once more, then refuses it (`deletingOnce`).
 */
const DELETION_LOCK_WAIT_MS = 500;

/** How long the route waits before it tries a deletion that met a write once more. */
const AGAIN_AFTER_MS = 1000;

/** Waits no longer than `DELETION_LOCK_WAIT_MS` for any lock, until the transaction ends. */
async function waitBriefly(db: Trx) {
  await sql`select set_config('lock_timeout', ${`${DELETION_LOCK_WAIT_MS}ms`}, true)`.execute(db);
}

/**
 * Errors of a deletion that met a write of the same tenant: a lock not had in time, a deadlock,
 * or a serialization failure. Its transaction rolled back, so nothing was deleted.
 */
const MET_A_WRITE = new Set(["55P03", "40P01", "40001"]);
const metAWrite = (error: unknown) =>
  MET_A_WRITE.has(String((error as { code?: unknown } | null)?.code ?? ""));

/**
 * Runs a deletion, and once more if it met a write of the same tenant. A second time, the person
 * is told to try again: never a 500 error (#786).
 */
export async function deletingOnce<T>(what: "tenant" | "workspace", remove: () => Promise<T>) {
  try {
    return await remove();
  } catch (error) {
    if (!metAWrite(error)) throw error;
  }
  await sleep(AGAIN_AFTER_MS);
  try {
    return await remove();
  } catch (error) {
    if (!metAWrite(error)) throw error;
    throw conflict(
      `Work in this ${what} was still writing, so nothing was deleted. Try again in a minute.`,
    );
  }
}

/** Work still going on. Deleting underneath it would leave a worker holding a run that no longer exists. */
async function refuseWhileBusy(
  trx: Trx,
  scope: { tenantId: string } | { workspaceId: string },
  /** Its database is given up on: a model run that only waits for its answer holds nothing up. */
  unanswered = false,
) {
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
    .$if(unanswered, (query) =>
      query.where(
        sql<boolean>`exists (
          select 1 from model_run m where m.pipeline_run_id = pipeline_run.id
            and m.status in ('queued', 'running') and m.error->>'code' is distinct from ${ASKING}
        )`,
      ),
    )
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
  // A dedicated database is a transaction of its own: it waits as briefly.
  if (db !== trx) await waitBriefly(db);
  return dropTablesIn(db, workspaceIds);
}

/**
 * Drops the tables of a workspace that a tenant keeps in a database of its own, in a transaction
 * there that belongs to no other.
 */
export async function dropTablesAlone(kernel: Kernel, location: string, workspaceId: string) {
  const store = await kernel.data.location(location);
  await store.owner.transaction().execute(async (db) => {
    await waitBriefly(db);
    await dropTablesIn(db, [workspaceId]);
  });
}

/**
 * Locks all the tables first, in the order of their names, so it does not wait for a write part
 * way through.
 */
async function dropTablesIn(db: Trx, workspaceIds: string[]) {
  const schemas = workspaceIds.flatMap((id) => [workspaceSchema(id), querySchema(id)]);
  const tables = await sql<{ schema: string; name: string }>`
    select n.nspname as schema, c.relname as name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = any(${schemas}::text[]) and c.relkind in ('r', 'p')
    order by n.nspname, c.relname
  `.execute(db);
  for (const table of tables.rows) {
    await sql`lock table ${sql.id(table.schema, table.name)} in access exclusive mode`.execute(db);
  }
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

/** Removes the files of a clone that did not finish. Any other file goes through `object-removal.ts`. */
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
 * tables and files. Returns the stored objects to remove after the commit: they are written down
 * with the deletion, so that they go later when they cannot go now.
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
  await waitBriefly(trx);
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
  await removeObjectsLater(trx, keys);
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
  await waitBriefly(trx);
  await refuseWhileBusy(trx, { tenantId }, options.tablesLeftBehind);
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
  await removeObjectsLater(trx, keys);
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
