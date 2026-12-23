import type { Trx } from "./audit.js";

/**
 * The two ways a transaction takes a workspace until it ends. Deploys go one after another. What
 * writes a draft or a resource waits for a deploy, and a deploy waits for it, so that each works
 * from what the other left. Two of those writes do not wait for each other. Everything else waits for
 * neither: a run that starts, a page that is read, and the next save of a draft that is there
 * already, which takes only that draft (`saveDraft`). A call of a webhook or a form is the one start
 * that does wait for a deploy, which can rename the step that it calls (`holdNow`).
 */

/**
 * Takes the workspace for a deploy. Nothing slow is done after it that can be done before it:
 * someone who makes a draft waits meanwhile.
 */
export async function lockWorkspace(trx: Trx, workspaceId: string) {
  // Not `for update`: that also stops every row that names the workspace, such as a new run.
  await trx
    .selectFrom("workspace")
    .select("id")
    .where("id", "=", workspaceId)
    .forNoKeyUpdate()
    .execute();
}

/**
 * Takes the workspace for the write of a draft or a resource, before any of their rows is touched.
 * Taken after one, it would hold a row that a deploy waits for while it waits for the deploy (a
 * deadlock found by the phase 22 walk: a discard while a deploy settled its drafts).
 */
export async function holdWorkspace(trx: Trx, workspaceId: string) {
  await trx.selectFrom("workspace").select("id").where("id", "=", workspaceId).forShare().execute();
}

/**
 * Holds the workspace as `holdWorkspace` does, or throws lock_not_available at once when a deploy
 * has it. For work that comes in any number: it waits between two tries, with no connection.
 */
export async function holdNow(trx: Trx, workspaceId: string) {
  await trx
    .selectFrom("workspace")
    .select("id")
    .where("id", "=", workspaceId)
    .forShare()
    .noWait()
    .execute();
}
