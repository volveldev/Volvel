/**
 * What "Delete folder and everything in it" does (decision 0031, the owner's answer of
 * 2026-12-12; #766): one batch of drafts that deletes every resource in a folder, at any depth,
 * of every kind, its folder files included. It is worked out here from the deployed resources and
 * the drafts, so the review lists exactly what the batch saves, and the rules are tested once.
 *
 * - A deployed resource gets a draft that deletes it. One with a draft already is deleted over
 *   that draft, which goes into its history.
 * - A draft that makes something new in the folder, or renames something into it, is deleted: what
 *   it made is not created, and what it renamed keeps the path it is deployed at (#780, #808).
 * - A resource that a draft renames out of the folder is no longer in it, and stays.
 * - A resource that the repository's TypeScript defines cannot be deleted by a draft (the server
 *   refuses it): it stays, and the review says to remove it in the repository.
 * - Volvel's own nodes under `core/` are in no folder.
 */
import { folderOf } from "./folderTree.ts";

/** A deployed resource, as `GET …/resources` lists it. */
export interface DeployedRow {
  kind: string;
  path: string;
  key: string;
  title: string | null;
  ownership: string;
}

/** A draft, as `GET …/drafts` lists it. */
export interface DraftListed {
  kind: string;
  path: string;
  key: string;
  title?: string | null;
  deleted: boolean;
  revision: number;
  change: "create" | "update" | "delete" | "take_over" | "rename";
  renamedFrom?: string | undefined;
}

/** One change of the batch, as `POST …/drafts/batch` takes it. */
export interface DeleteChange {
  path: string;
  kind: string;
  deleted: true;
  revision?: number;
}

/** What goes, said by kind and path. */
export interface Going {
  kind: string;
  path: string;
  title: string | null;
  /** Only a draft made it: nothing deployed is deleted, the draft is. */
  draftOnly: boolean;
}

export interface FolderDeletePlan {
  /** Every resource that goes, deployed or only drafted, in path order. */
  goes: Going[];
  /** The resources that stay because the repository's code defines them. */
  stays: { kind: string; path: string; title: string | null }[];
  /** What is beside the folder, at its own path, and is not in it: it stays. */
  beside: { kind: string; path: string }[];
  /** The batch, in the order it is to be sent. */
  changes: DeleteChange[];
}

const outsideTree = (path: string) => path.startsWith("core/");

export function planFolderDelete(
  folder: string,
  deployed: readonly DeployedRow[],
  drafts: readonly DraftListed[],
): FolderDeletePlan {
  const under = (path: string) => path.startsWith(`${folder}/`) && !outsideTree(path);
  const draftOf = new Map(drafts.map((draft) => [draft.key, draft]));
  const changes: DeleteChange[] = [];
  const goes: Going[] = [];
  const stays: FolderDeletePlan["stays"] = [];
  // First the drafts that are all there is at their path: a new resource, or a rename into the
  // folder. Deleting them comes before the deletes of what is deployed, so a rename inside the
  // folder no longer stands in the way of deleting the resource at its deployed path.
  for (const draft of drafts) {
    if (!under(draft.path) || draft.deleted) continue;
    if (draft.change !== "create" && draft.change !== "rename") continue;
    changes.push({ path: draft.path, kind: draft.kind, deleted: true, revision: draft.revision });
    if (draft.change === "create") {
      goes.push({
        kind: draft.kind,
        path: draft.path,
        title: draft.title ?? null,
        draftOnly: true,
      });
    }
  }
  for (const row of deployed) {
    if (!under(row.path)) continue;
    const draft = draftOf.get(row.key);
    // A draft that renames it out of the folder takes it out; one that deletes it says it goes.
    if (draft && draft.path !== row.path && !under(draft.path)) continue;
    if (row.ownership === "code") {
      stays.push({ kind: row.kind, path: row.path, title: row.title });
      continue;
    }
    goes.push({ kind: row.kind, path: row.path, title: row.title, draftOnly: false });
    if (draft?.deleted) continue;
    changes.push({
      path: row.path,
      kind: row.kind,
      deleted: true,
      // Over the draft at its own path; a rename's draft was deleted above.
      ...(draft && draft.path === row.path ? { revision: draft.revision } : {}),
    });
  }
  const beside = deployed
    .filter((row) => row.path === folder)
    .map((row) => ({ kind: row.kind, path: row.path }));
  goes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  stays.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { goes, stays, beside, changes };
}

/** How many of each kind go, for "6 scripts, 1 flow". A folder's own file is not counted. */
export function goingKinds(goes: readonly Going[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const one of goes) {
    if (one.kind === "folder" || one.kind === "pipeline") continue;
    out[one.kind] = (out[one.kind] ?? 0) + 1;
  }
  return out;
}

/**
 * The folder a deletion draft belongs to, for the deploy review (#766): the outermost folder
 * above it that the drafts empty. `gone` says whether the drafts empty a folder: it is in the
 * tree as deployed, and not in the tree as the drafts will make it.
 */
export function deletedFolderOf(
  path: string,
  gone: (folder: string) => boolean,
): string | undefined {
  let found: string | undefined;
  for (let at = folderOf(path); at !== ""; at = folderOf(at)) {
    if (gone(at)) found = at;
  }
  return found;
}

export interface FolderDeleteGroup<T> {
  folder: string;
  rows: T[];
}

/**
 * Splits rows into folders that are deleted whole and the rest. A folder's group is the deletion
 * drafts in it, at any depth, when the drafts empty it; a single deletion stays on its own.
 */
export function groupFolderDeletes<T>(
  rows: readonly T[],
  deletedPath: (row: T) => string | undefined,
  gone: (folder: string) => boolean,
): { deletes: FolderDeleteGroup<T>[]; rest: T[] } {
  const groups = new Map<string, FolderDeleteGroup<T>>();
  for (const row of rows) {
    const path = deletedPath(row);
    const folder = path === undefined ? undefined : deletedFolderOf(path, gone);
    if (folder === undefined) continue;
    let group = groups.get(folder);
    if (!group) {
      group = { folder, rows: [] };
      groups.set(folder, group);
    }
    group.rows.push(row);
  }
  const deletes = [...groups.values()].filter((group) => group.rows.length > 1);
  const kept = new Set(deletes.flatMap((group) => group.rows));
  return { deletes, rest: rows.filter((row) => !kept.has(row)) };
}
