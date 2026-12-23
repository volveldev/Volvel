import { sql } from "@volvel/db";
import type { Db, Trx } from "../audit.js";

/**
 * What the console deleted of what the repository has. The hash that says what the repository last
 * had goes with the resource's row, so it is kept here: a deploy that would make the resource
 * again asks first, as it does before it replaces one that the console changed.
 */
export interface Deletion {
  kind: string;
  /** What the repository last had of it (`resource.basis_hash`). */
  basis: string;
}

interface Deleted {
  tenant_id: string;
  workspace_id: string;
  key: string;
  kind: string;
  ownership: string;
  basis_hash: string | null;
}

/** Keeps that someone deleted a resource here. One the repository never had leaves nothing. */
export async function noteDeletion(trx: Trx, row: Deleted) {
  if (row.ownership !== "ui" || row.basis_hash === null) return;
  await trx
    .insertInto("resource_deletion")
    .values({
      tenant_id: row.tenant_id,
      workspace_id: row.workspace_id,
      key: row.key,
      kind: row.kind,
      basis_hash: row.basis_hash,
    })
    .onConflict((conflict) =>
      conflict
        .columns(["workspace_id", "key"])
        .doUpdateSet({ kind: row.kind, basis_hash: row.basis_hash as string }),
    )
    .execute();
}

/** By key, what is deleted here and the repository had. */
export async function deletionsOf(trx: Trx, workspaceId: string): Promise<Map<string, Deletion>> {
  const rows = await trx
    .selectFrom("resource_deletion")
    .select(["key", "kind", "basis_hash"])
    .where("workspace_id", "=", workspaceId)
    .execute();
  return new Map(rows.map((row) => [row.key, { kind: row.kind, basis: row.basis_hash }]));
}

/** Forgets what was deleted: one resource that is made again, or all that the repository now agrees on. */
export async function forgetDeletions(trx: Db | Trx, workspaceId: string, key?: string) {
  await trx
    .deleteFrom("resource_deletion")
    .where("workspace_id", "=", workspaceId)
    .$if(key !== undefined, (query) => query.where("key", "=", key as string))
    .execute();
}

/** Says that these, and no others, are deleted here. What the workspace has is not among them. */
export async function setDeletions(
  trx: Trx,
  workspace: { id: string; tenantId: string },
  deletions: ReadonlyMap<string, Deletion>,
) {
  await forgetDeletions(trx, workspace.id);
  if (deletions.size === 0) return;
  const there = await trx
    .selectFrom("resource")
    .select("key")
    .where("workspace_id", "=", workspace.id)
    .where("key", "in", [...deletions.keys()])
    .execute();
  const has = new Set(there.map((row) => row.key));
  const rows = [...deletions].flatMap(([key, one]) =>
    has.has(key)
      ? []
      : [
          {
            tenant_id: workspace.tenantId,
            workspace_id: workspace.id,
            key,
            kind: one.kind,
            basis_hash: one.basis,
          },
        ],
  );
  if (rows.length > 0) await trx.insertInto("resource_deletion").values(rows).execute();
}

/** A clone does not have them either, and its repository is the same one. */
export async function carryDeletions(trx: Trx, fromWorkspaceId: string, toWorkspaceId: string) {
  await sql`
    insert into resource_deletion (tenant_id, workspace_id, key, kind, basis_hash)
    select s.tenant_id, ${toWorkspaceId}, s.key, s.kind, s.basis_hash
    from resource_deletion s
    where s.workspace_id = ${fromWorkspaceId}
      and not exists (
        select 1 from resource r where r.workspace_id = ${toWorkspaceId} and r.key = s.key
      )
    on conflict (workspace_id, key) do nothing
  `.execute(trx);
}
