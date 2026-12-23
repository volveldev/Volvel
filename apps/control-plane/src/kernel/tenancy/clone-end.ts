import { type Trx, transact } from "../audit.js";
import type { Kernel } from "../kernel.js";
import { takeLostClone } from "./clone-holds.js";
import { dropTablesAlone, removeStored } from "./remove.js";

interface CloneAt {
  tenantId: string;
  workspaceId: string;
  id: string;
}

const listKey = (clone: CloneAt) =>
  `clones/${clone.tenantId}/${clone.workspaceId}/${clone.id}.json`;

/**
 * What a clone writes to the store. The rows that name these objects are gone when the copy is
 * cut off, and an instance may not list its bucket. So their keys are written to the store first,
 * and whoever ends the clone finds them there.
 */
export class CloneObjects {
  readonly #kernel: Kernel;
  readonly #clone: CloneAt;
  readonly #keys: string[] = [];

  constructor(kernel: Kernel, clone: CloneAt) {
    this.#kernel = kernel;
    this.#clone = clone;
  }

  /** Called before the objects are written. */
  async plan(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    this.#keys.push(...keys);
    const text = JSON.stringify(this.#keys);
    await this.#kernel.storage.put(listKey(this.#clone), text, "application/json");
  }

  /** The copy is whole: its rows name the objects from here on. */
  async keep(): Promise<void> {
    if (this.#keys.length > 0) await removeStored(this.#kernel, [listKey(this.#clone)]);
  }

  /** The copy failed, or begins again: nothing names them. */
  async discard(): Promise<void> {
    if (this.#keys.length === 0) return;
    await removeStored(this.#kernel, [...this.#keys.splice(0), listKey(this.#clone)]);
  }
}

/** What the person who made the clone reads when the process that made it is gone. */
const LOST =
  "The instance restarted, or lost its database, while this clone was being made. Delete the workspace and clone again.";

/**
 * Ends a clone that did not finish, and removes what it left. Its transaction was rolled back, so
 * the platform's database has nothing of it. The store can have files, and a tenant's own database
 * can have tables: that one commits just before the platform's.
 *
 * False when the clone has ended already: a copy that finished is never said to have failed. A
 * `lost` one is also left for the next time while something still writes to its workspace.
 */
async function endUnfinished(
  kernel: Kernel,
  trx: Trx,
  cloneId: string,
  error: string,
  { lost }: { lost: boolean },
): Promise<boolean> {
  const clone = await trx
    .selectFrom("workspace_clone")
    .select(["id", "tenant_id", "workspace_id"])
    .where("id", "=", cloneId)
    .where("status", "in", ["queued", "running"])
    .forUpdate()
    .executeTakeFirst();
  if (!clone) return false;
  const target = { tenantId: clone.tenant_id, workspaceId: clone.workspace_id, id: clone.id };

  const workspace = trx.selectFrom("workspace").select("id").where("id", "=", target.workspaceId);
  const free = await workspace
    .forUpdate()
    .$if(lost, (q) => q.skipLocked())
    .executeTakeFirst();
  // A replica of an earlier version copies without the lock, but it does hold this row.
  if (!free && (await workspace.executeTakeFirst())) return false;
  if (free) await dropLeftTables(kernel, trx, target);
  await removeLeftFiles(kernel, target);

  await trx
    .updateTable("workspace_clone")
    .set({ status: "failed", error, finished_at: new Date() })
    .where("id", "=", cloneId)
    .execute();
  return true;
}

/**
 * Drops the tables that a cut-off clone left in the tenant's own database. Only when no resource
 * was ever made in the workspace: the rows of a table that somebody deleted there are kept, and
 * are not the clone's. The clone's own resources were rolled back with it.
 *
 * The drop has its own transaction, so one that fails does not keep the clone from ending. Tables
 * that stay do no harm, and deleting the workspace drops them.
 */
async function dropLeftTables(
  kernel: Kernel,
  trx: Trx,
  target: { tenantId: string; workspaceId: string },
) {
  const location = await kernel.data.locationOf(target.tenantId, trx);
  if (location === null) return;
  for (const table of ["resource", "resource_version"] as const) {
    const made = await trx
      .selectFrom(table)
      .select("path")
      .where("workspace_id", "=", target.workspaceId)
      .limit(1)
      .executeTakeFirst();
    if (made) return;
  }
  await dropTablesAlone(kernel, location, target.workspaceId).catch((err) =>
    kernel.log.warn({ err, ...target }, "tables of an unfinished clone could not be removed"),
  );
}

/** Removes what a cut-off copy wrote to the store. A store that fails does not keep it from ending. */
async function removeLeftFiles(kernel: Kernel, clone: CloneAt) {
  try {
    const list = await kernel.storage.find(listKey(clone));
    if (!list) return;
    await removeStored(kernel, [...(JSON.parse(list.toString()) as string[]), listKey(clone)]);
  } catch (err) {
    kernel.log.warn({ err, ...clone }, "files of an unfinished clone could not be removed");
  }
}

/**
 * Ends a clone that failed in this process. The background loop can have ended it already, when
 * the connections were lost: this process may then have written files after the loop looked for
 * them, so it removes its own.
 */
export async function endFailedClone(
  kernel: Kernel,
  cloneId: string,
  error: string,
  objects: CloneObjects | undefined,
) {
  const ended = await transact(kernel.db, (trx) =>
    endUnfinished(kernel, trx, cloneId, error, { lost: false }),
  );
  if (ended || !objects) return;
  const clone = await kernel.db
    .selectFrom("workspace_clone")
    .select("status")
    .where("id", "=", cloneId)
    .executeTakeFirst();
  // One that did finish keeps them, though its answer was lost.
  if (clone?.status === "failed") await objects.discard();
}

/** The clones whose lock nobody held when this process looked last. */
const suspected = new WeakMap<Kernel, Set<string>>();

/**
 * Ends the clones whose process is gone, waiting or copying. Every replica runs this in its
 * background loop, and it is safe to run at the same moment in several.
 *
 * It ends a clone when nobody held its lock twice in a row: a process that lost its connection
 * takes the lock again at once.
 */
export async function endLostClones(kernel: Kernel): Promise<void> {
  const before = suspected.get(kernel) ?? new Set<string>();
  const now = new Set<string>();
  suspected.set(kernel, now);
  const open = await kernel.db
    .selectFrom("workspace_clone")
    .select("id")
    .where("status", "in", ["queued", "running"])
    .orderBy("id")
    .execute();
  for (const { id } of open) {
    const ended = await transact(kernel.db, async (trx) => {
      if (!(await takeLostClone(trx, id))) return false;
      now.add(id);
      return before.has(id) && endUnfinished(kernel, trx, id, LOST, { lost: true });
    }).catch((err) => {
      kernel.log.error({ err, cloneId: id }, "a clone whose process is gone could not be ended");
      return false;
    });
    if (ended) kernel.log.warn({ cloneId: id }, "a clone whose process is gone was ended");
  }
}
