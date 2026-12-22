import type { PlatformSchema, Selectable } from "@volvel/db";
import type { Audit, Db, Principal, Trx } from "./audit.js";
import { devWorkspace, saveDraft } from "./authoring.js";
import { HttpError } from "./errors.js";
import { saveRepositoryDraft } from "./folder-move.js";
import type { WorkspaceRef } from "./http.js";
import type { Kernel } from "./kernel.js";
import { keepsRepository } from "./repository-draft.js";
import { holdWorkspace } from "./workspace-lock.js";

/**
 * Where what a draft's history kept is now, found by its key as every draft is (decision 0002):
 * at its draft's path, else at the path it is deployed at. Undefined when it is nowhere: it was
 * only ever a draft, or was deleted since.
 */
export async function pathNowOf(
  db: Db | Trx,
  workspaceId: string,
  key: string,
): Promise<string | undefined> {
  const find = (table: "resource_draft" | "resource") =>
    db
      .selectFrom(table)
      .select("path")
      .where("workspace_id", "=", workspaceId)
      .where("key", "=", key)
      .executeTakeFirst();
  return ((await find("resource_draft")) ?? (await find("resource")))?.path;
}

/** The key of what is at a path now: of its draft, else of what is deployed there. */
export async function keyAt(
  db: Db | Trx,
  workspaceId: string,
  path: string,
): Promise<string | undefined> {
  const find = (table: "resource_draft" | "resource") =>
    db
      .selectFrom(table)
      .select("key")
      .where("workspace_id", "=", workspaceId)
      .where("path", "=", path)
      .executeTakeFirst();
  return ((await find("resource_draft")) ?? (await find("resource")))?.key;
}

/**
 * Makes a version from a draft's history the draft again, as it was (#1080): of the same resource,
 * at the path it had, so that a rename is a rename again; with its title; and still the
 * repository's when it was a folder move's draft of a resource of the repository. What the draft
 * holds now is kept in the history in turn.
 */
export async function restoreDraft(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  principal: Principal,
  kept: Selectable<PlatformSchema["resource_draft_history"]>,
  options: { renameDashboards?: boolean } = {},
) {
  await holdWorkspace(trx, workspace.id);
  await devWorkspace(trx, workspace);
  const now = await pathNowOf(trx, workspace.id, kept.key);
  // A deletion is of the resource where it is now, whatever is at the path it had.
  if (!kept.deleted || now === undefined) await refuseAnothers(trx, workspace.id, kept);
  if (keepsRepository(kept.body) && !kept.deleted) {
    const resource = await trx
      .selectFrom("resource")
      .select(["path", "ownership"])
      .where("workspace_id", "=", workspace.id)
      .where("key", "=", kept.key)
      .executeTakeFirst();
    if (resource?.ownership === "code") {
      return await saveRepositoryDraft(trx, audit, workspace, principal, {
        key: kept.key,
        kind: kept.kind,
        schemaVersion: kept.schema_version,
        path: now ?? kept.path,
        to: kept.path,
        body: kept.body,
        deployedPath: resource.path,
      });
    }
  }
  const { draft } = await saveDraft(kernel, trx, audit, workspace, principal, {
    path: now ?? kept.path,
    // A deletion is of the resource where it is, and moves nothing.
    ...(now !== undefined && now !== kept.path && !kept.deleted ? { moveTo: kept.path } : {}),
    kind: kept.kind,
    schemaVersion: kept.schema_version,
    body: kept.body,
    deleted: kept.deleted,
    // It is nowhere now, so what is at its path is something else, and is not replaced.
    ...(now === undefined ? { create: true } : {}),
    replace: true,
    hadKey: kept.key,
    // One without a title said nothing of it, or is from before the history kept titles: which, is
    // not known. The title the draft has now stays then, and is not lost.
    ...(kept.title !== null ? { title: kept.title } : {}),
    renameDashboards: options.renameDashboards,
  });
  return draft;
}

/** Refuses a path that a resource or a draft with another key has. */
async function refuseAnothers(
  trx: Trx,
  workspaceId: string,
  { path, key }: { path: string; key: string },
) {
  for (const table of ["resource", "resource_draft"] as const) {
    const there = await trx
      .selectFrom(table)
      .select("kind")
      .where("workspace_id", "=", workspaceId)
      .where("path", "=", path)
      .where("key", "<>", key)
      .executeTakeFirst();
    if (!there) continue;
    // Not in the words of `pathTaken`: a restore has no path to choose.
    throw new HttpError(
      409,
      "path_taken",
      `${path} is now the path of ${/^[aeiou]/.test(there.kind) ? "an" : "a"} ${there.kind.replaceAll("_", " ")}. Rename or delete that one and deploy the change. Then restore this version again.`,
    );
  }
}
