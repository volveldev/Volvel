import type { ResourceMeta } from "@volvel/db";
import { type BundleManifest, CORE_PREFIX, FOLDER_KIND, keyOf, MODEL_KIND } from "@volvel/manifest";
import type { Trx } from "../audit.js";
import { contentHash, UNKNOWN_BASIS } from "./basis.js";
import { type Deletion, deletionsOf } from "./deletions.js";

/**
 * How the resources of a version stand to the repository. It is a fact kept on the version
 * (`bundle.console_changes`) when another takes its place, and copied with it by a promotion or a
 * clone, so that a version put back is what it was: never found out again from how it was made.
 */

/** What of one resource is the console's. */
export interface ConsoleMark {
  /** The hash of what the repository last had. Null: it never had it. */
  basis: string | null;
  keptIn?: ResourceMeta["keptIn"];
  inCode?: ResourceMeta["inCode"];
  moved?: ResourceMeta["moved"];
  /** The console deleted it, and the repository had it: its kind. The version may still hold it. */
  deleted?: string;
}
export type ConsoleMarks = Record<string, ConsoleMark>;

export interface Standing {
  /** By key, what is the console's: all else is as the repository has it. Undefined: not known. */
  marks: ConsoleMarks | undefined;
  /** An earlier version of the workspace that someone chose, not a deploy of the repository. */
  chosen: boolean;
  /** It is older than the version that runs: what it says otherwise was changed after it. */
  earlier?: boolean;
  /** The keys the uploaded version has, where it was completed with the console's resources. */
  said?: ReadonlySet<string>;
}

/** What says of a model where it was last deployed from. */
export const KEPT_KINDS: readonly string[] = [MODEL_KIND, FOLDER_KIND];

interface StoredResource {
  path: string;
  key: string;
  kind: string;
  title: string | null;
  body: unknown;
  ownership: string;
  meta: ResourceMeta;
  basis_hash: string | null;
}

/** The mark of a resource as it is now, or nothing when it is as the repository has it. */
function markOf(row: StoredResource): ConsoleMark | undefined {
  const { keptIn, inCode, moved } = row.meta;
  if (row.ownership === "code") return moved ? { basis: null, moved } : undefined;
  const inStep =
    row.basis_hash === contentHash(row) &&
    !inCode &&
    (keptIn === "repository" || !KEPT_KINDS.includes(row.kind));
  if (inStep) return undefined;
  return {
    basis: row.basis_hash,
    ...(keptIn ? { keptIn } : {}),
    ...(inCode ? { inCode } : {}),
  };
}

/** What is the console's in what a workspace runs now. */
async function marksNow(trx: Trx, workspaceId: string): Promise<ConsoleMarks> {
  const rows = await trx
    .selectFrom("resource")
    .select(["path", "key", "kind", "title", "body", "ownership", "meta", "basis_hash"])
    .where("workspace_id", "=", workspaceId)
    .where("path", "not like", `${CORE_PREFIX}%`)
    .execute();
  const deleted = [...(await deletionsOf(trx, workspaceId))].map(
    ([key, one]): [string, ConsoleMark] => [key, { basis: one.basis, deleted: one.kind }],
  );
  return Object.fromEntries([
    ...deleted,
    ...rows.flatMap((row): [string, ConsoleMark][] => {
      const mark = markOf(row);
      return mark ? [[row.key, mark]] : [];
    }),
  ]);
}

/** Keeps on a version what is the console's in it, before another version takes its place. */
export async function keepMarks(
  trx: Trx,
  workspaceId: string,
  bundleId: string,
  /** What an upload says itself is the repository's, whatever it is now. */
  uploaded?: { manifests: readonly BundleManifest[] },
) {
  const said = new Set(uploaded?.manifests.map(keyOf));
  const marks = Object.entries(await marksNow(trx, workspaceId)).filter(([key]) => !said.has(key));
  await trx
    .updateTable("bundle")
    .set({ console_changes: JSON.stringify(Object.fromEntries(marks)) })
    .where("id", "=", bundleId)
    .execute();
}

/** What a version says is deleted, of what the repository has. */
export const deletedIn = (marks: ConsoleMarks) =>
  new Map(
    Object.entries(marks).flatMap(([key, mark]): [string, Deletion][] =>
      mark.deleted && mark.basis ? [[key, { kind: mark.deleted, basis: mark.basis }]] : [],
    ),
  );

interface Version {
  id: string;
  workspace_id: string;
  origin: "upload" | "compose" | "preview";
  console_changes: ConsoleMarks | null;
}

/** How a version stands, from what is kept of it, or from the workspace while it runs there. */
export async function standingOf(trx: Trx, version: Version): Promise<Standing> {
  const uploaded = version.origin !== "compose";
  const kept = version.console_changes;
  // Uploaded, by a deploy or the preview of one: the upload itself said whose it is.
  if (uploaded && kept && (version.origin === "preview" || Object.keys(kept).length === 0)) {
    return { marks: kept, chosen: false };
  }
  const running = await trx
    .selectFrom("workspace")
    .select("id")
    .where("id", "=", version.workspace_id)
    .where("active_bundle_id", "=", version.id)
    .executeTakeFirst();
  if (running) return { marks: await marksNow(trx, version.workspace_id), chosen: true };
  // Nothing kept is not "nothing changed": an instance from before this wrote the version. Of an
  // upload it cannot be told whether it is a copy, so it is asked about as a repository's deploy.
  return { marks: kept ?? undefined, chosen: !uploaded || kept !== null };
}

/**
 * The mark a resource of a version gets. Undefined: it is as the repository has it. `stored` is
 * the resource before the deploy.
 */
export function markToGive(
  standing: Standing,
  resource: Omit<StoredResource, "meta" | "basis_hash">,
  stored: StoredResource | undefined,
): ConsoleMark | undefined {
  // Carried along by a deploy that says nothing of it: it stays what it is.
  if (standing.said && !standing.said.has(resource.key)) {
    return stored ? markOf(stored) : { basis: null };
  }
  const hash = contentHash(resource);
  if (standing.marks) {
    const mark = standing.marks[resource.key];
    if (!mark?.deleted) return mark;
    // Deleted while the version ran, and made again with it: it is what it was before.
    return hash === mark.basis ? undefined : { basis: mark.basis };
  }
  if (stored?.ownership === resource.ownership && hash === contentHash(stored)) {
    return markOf(stored);
  }
  if (resource.ownership === "code" || hash === stored?.basis_hash) return undefined;
  return { basis: UNKNOWN_BASIS };
}
