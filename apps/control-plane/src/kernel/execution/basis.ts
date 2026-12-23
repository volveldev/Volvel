import { createHash } from "node:crypto";
import { sql } from "@volvel/db";
import { CORE_PREFIX } from "@volvel/manifest";
import type { Db, Trx } from "../audit.js";

/**
 * The basis of a resource owned as files: the content it last had in step with the
 * repository, kept as a hash. A repository deploy that would replace a resource whose content
 * is not its basis, or remove one that never had a basis, would overwrite what was done in
 * the console, and is refused unless it is forced.
 */

/**
 * The basis of a resource that Volvel cannot say anything of: it is as it was in a version from
 * before that was kept. No hash is this word, so a deploy that would replace it asks.
 */
export const UNKNOWN_BASIS = "unknown";

/** What of a resource is compared: where it is, who it is, what it is called, what it says. */
interface Content {
  path: string;
  key: string;
  title: string | null;
  body: unknown;
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as object)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, field]) => [key, sorted(field)]),
    );
  }
  return value;
}

/** The hash of a resource's content, as the registry holds it. */
export const contentHash = (content: Content): string =>
  createHash("sha256")
    .update(
      JSON.stringify(
        sorted({ path: content.path, key: content.key, title: content.title, body: content.body }),
      ),
    )
    .digest("hex");

/** What a repository deploy would do to a resource that the console changed or made. */
export interface ConsoleChange {
  path: string;
  /**
   * Changed since the repository had it, or made there: `made_over` is one this deploy has too.
   * `deleted` is one the console deleted, which would be made again.
   * `unknown` is one nobody can say that of, which would be removed, and `unknown_over` replaced.
   */
  change: "changed" | "made" | "made_over" | "deleted" | "unknown" | "unknown_over";
}

const CONSOLE_CHANGE: Record<ConsoleChange["change"], string> = {
  changed:
    "changed in the console since the repository last had it, and this deploy would replace it",
  made: "made in the console since the repository last had it, and this deploy would remove it",
  made_over:
    "made in the console since the repository last had it, and this deploy would replace it",
  deleted:
    "deleted in the console since the repository last had it, and this deploy would make it again",
  unknown:
    "Volvel does not know whether the console or the repository changed this last, and this deploy would remove it",
  unknown_over:
    "Volvel does not know whether the console or the repository changed this last, and this deploy would replace it",
};
export const consoleChangeMessage = (change: ConsoleChange["change"]) => CONSOLE_CHANGE[change];

/**
 * Says that these resources, as they are now, are what the repository has: by key, among the
 * ones owned as files. With no keys given, every one of them. `except` keeps the basis of
 * resources that are not in step.
 */
export async function setBasis(
  trx: Db | Trx,
  workspaceId: string,
  options: { keys?: readonly string[] | undefined; except?: ReadonlySet<string> } = {},
): Promise<void> {
  if (options.keys && options.keys.length === 0) return;
  let query = trx
    .selectFrom("resource")
    .select(["id", "key", "path", "title", "body"])
    .where("workspace_id", "=", workspaceId)
    .where("ownership", "=", "ui")
    .where("path", "not like", `${CORE_PREFIX}%`);
  if (options.keys) query = query.where("key", "in", options.keys);
  for (const row of await query.execute()) {
    if (options.except?.has(row.key)) continue;
    await trx
      .updateTable("resource")
      .set({ basis_hash: contentHash(row) })
      .where("id", "=", row.id)
      .execute();
  }
}

/** Gives each resource, by key, the basis its version says, or its own content as one in step. */
export async function setBasisOf(
  trx: Trx,
  workspaceId: string,
  marks: ReadonlyMap<string, { basis: string | null } | undefined>,
) {
  const rows = await trx
    .selectFrom("resource")
    .select(["id", "key", "path", "title", "body", "basis_hash"])
    .where("workspace_id", "=", workspaceId)
    .where("key", "in", [...marks.keys()])
    .execute();
  for (const row of rows) {
    const mark = marks.get(row.key);
    const basis = mark ? mark.basis : contentHash(row);
    if (basis === row.basis_hash) continue;
    await trx.updateTable("resource").set({ basis_hash: basis }).where("id", "=", row.id).execute();
  }
}

/** A clone carries the basis: what it holds is in step as far as what it is a copy of was. */
export async function carryBasis(trx: Trx, fromWorkspaceId: string, toWorkspaceId: string) {
  await sql`
    update resource t set basis_hash = s.basis_hash
    from resource s
    where s.workspace_id = ${fromWorkspaceId} and t.workspace_id = ${toWorkspaceId}
      and s.key = t.key and s.ownership = 'ui' and t.ownership = 'ui'
      and s.basis_hash is not null
  `.execute(trx);
}

/** What `volvel pull` took, by path and hash as the files route gave them: that is the basis now. */
export async function setBasisTo(
  trx: Trx,
  workspaceId: string,
  taken: readonly { path: string; hash: string }[],
) {
  for (const one of taken) {
    await trx
      .updateTable("resource")
      .set({ basis_hash: one.hash })
      .where("workspace_id", "=", workspaceId)
      .where("path", "=", one.path)
      .where("ownership", "=", "ui")
      .execute();
  }
}
