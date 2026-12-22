import type { PlatformSchema, Selectable } from "@volvel/db";
import { newId, sql } from "@volvel/db";
import type { Trx } from "./audit.js";

/** How many earlier versions are kept of one draft. */
const DRAFT_HISTORY_KEPT = 30;

type DraftRow = Selectable<PlatformSchema["resource_draft"]>;

/** Keeps drafts of a workspace as they stand in their history, the newest thirty of each. */
export async function keepInHistory(
  trx: Trx,
  drafts: readonly DraftRow[],
  reason: "replaced" | "set_aside",
) {
  const [first] = drafts;
  if (!first) return;
  // A folder can be deployed whole: in steps, as one statement takes only so many values.
  for (let at = 0; at < drafts.length; at += 500) {
    await trx
      .insertInto("resource_draft_history")
      .values(
        drafts.slice(at, at + 500).map((draft) => ({
          id: newId(),
          tenant_id: draft.tenant_id,
          workspace_id: draft.workspace_id,
          key: draft.key,
          path: draft.path,
          kind: draft.kind,
          title: draft.title,
          schema_version: draft.schema_version,
          body: JSON.stringify(draft.body),
          deleted: draft.deleted,
          revision: draft.revision,
          reason,
          saved_by_type: draft.updated_by_type,
          saved_by_id: draft.updated_by_id,
          saved_at: draft.updated_at,
        })),
      )
      .execute();
  }
  await sql`
    delete from resource_draft_history where id in (
      select id from (
        select id, row_number() over (partition by key order by kept_at desc, revision desc) as nth
        from resource_draft_history
        where workspace_id = ${first.workspace_id} and key = any(${drafts.map((one) => one.key)})
      ) as kept
      where nth > ${DRAFT_HISTORY_KEPT}
    )
  `.execute(trx);
}

/**
 * The revision of a draft that comes to a path: a new one, or one that moves there. It is after
 * every revision that a draft had at the path before, so a path and a revision name one save, and
 * never another. `volvel pull` remembers a draft by these two, and its deploy removes that one
 * (`settleDrafts`). `after` is the revision the draft has now.
 */
export async function nextRevision(
  trx: Trx,
  workspaceId: string,
  { key, path, after = 0 }: { key: string; path: string; after?: number | undefined },
): Promise<number> {
  // The history says the last revision of each key, since every draft that ends is kept there. A
  // resource takes its history along when it is renamed: its alias says that it was at the path.
  const { rows } = await sql<{ last: number | null }>`
    select max(revision) as last from resource_draft_history
    where workspace_id = ${workspaceId}
      and (path = ${path} or key in (${key}, ${path}) or key in (
        select resource.key from resource_alias
        join resource on resource.id = resource_alias.resource_id
        where resource.workspace_id = ${workspaceId} and resource_alias.path = ${path}
      ))
  `.execute(trx);
  return Math.max(after, rows[0]?.last ?? 0) + 1;
}
