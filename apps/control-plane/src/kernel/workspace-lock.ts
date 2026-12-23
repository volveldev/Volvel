import { sql } from "@volvel/db";
import type { Trx } from "./audit.js";

/**
 * The two ways a transaction takes a workspace until it ends. Deploys go one after another. What
 * writes a draft or a resource waits for a deploy, and a deploy waits for it, so that each works
 * from what the other left. Two of those writes do not wait for each other, unless both make
 * something new (`lockNewKeys`). Everything else waits for neither: a run that starts, a page that
 * is read, and the next save of a draft that is there already, which takes only that draft
 * (`saveDraft`).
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
 * Takes the choice of a new key in the workspace until the transaction ends (#1144): a key is free
 * when neither a resource nor a draft has it, and one that is being written is not seen yet. Only
 * who makes something new waits here, for another who does.
 *
 * It is taken after the workspace, or a deploy that waits for the one would wait for the other in a
 * circle, and before the row of any draft: what writes several drafts takes it first of all.
 */
export async function lockNewKeys(trx: Trx, workspaceId: string) {
  await holdWorkspace(trx, workspaceId);
  await sql`select pg_advisory_xact_lock(hashtext('volvel:new-keys'), hashtext(${workspaceId}))`.execute(
    trx,
  );
}
