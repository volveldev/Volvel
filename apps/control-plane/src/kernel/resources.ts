import { newId, type Ownership, type ResourceMeta } from "@volvel/db";
import { changingAccess } from "./access-lock.js";
import type { Audit, Db, Trx } from "./audit.js";
import { badRequest, conflict, HttpError, notFound } from "./errors.js";
import { isAccessKind } from "./grant-limits.js";
import type { WorkspaceRef } from "./http.js";
import type { Kernel } from "./kernel.js";
import { keyForNew } from "./keys.js";
import type { KindHook } from "./kinds.js";
import { renamePathState } from "./rename.js";
import { dropAlias, leaveAlias } from "./resolve.js";
import { holdWorkspace, lockNewKeys } from "./workspace-lock.js";

export interface ResourceInput {
  path: string;
  kind: string;
  schemaVersion: number;
  ownership: Ownership;
  body: Record<string, unknown>;
  /**
   * Its identity, for one that is new. The path, when it is not given. A resource
   * that is there keeps the key it has: a key never changes.
   */
  key?: string | undefined;
  /** What people read. Left as it is when not given. */
  title?: string | null | undefined;
  /** What a bundle says about it beside its body. Left as it is when not given. */
  meta?: ResourceMeta | undefined;
  /** The console takes the resource over from code: it is said to be still defined in code. */
  takenOver?: boolean | undefined;
  /** Move the resource at this path to `path`, keeping its ID. */
  renameFrom?: string | undefined;
  /**
   * The version the caller read. When it is not the one there now, someone has saved since,
   * and nothing is replaced.
   */
  expectedVersion?: number | undefined;
  /**
   * The resource this is, when the caller has matched it already, as a deploy does by
   * key. Its path may be another: that is a rename.
   */
  match?: { id: string } | undefined;
  /** The path the matched resource had before the caller moved it aside to free that path. */
  movedFrom?: string | undefined;
  /**
   * Lets the resource change between code-managed and console-managed. Only a
   * deploy passes it: a bundle is the one thing that may say who manages what.
   */
  switchOwnership?: boolean;
  /** As `AppliedResource.referencesLater`. */
  referencesLater?: boolean;
}

export function findResource(db: Db | Trx, workspaceId: string, path: string) {
  return db
    .selectFrom("resource")
    .selectAll()
    .where("workspace_id", "=", workspaceId)
    .where("path", "=", path)
    .executeTakeFirst();
}

/** Creates or updates the resource at a path, records the version and runs the kind's hook. */
export async function putResource(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  input: ResourceInput,
) {
  const validation = kernel.kinds.validateManifest({
    kind: input.kind,
    schemaVersion: input.schemaVersion,
    path: input.path,
    workspace: workspace.slug,
    ownership: input.ownership,
    body: input.body,
  });
  if (!validation.ok) {
    throw badRequest("The manifest is not valid.", validation.issues);
  }
  // Postgres keeps no text with the character that has code 0, so a resource that holds one
  // cannot be stored: it is said where it is, not answered as a fault.
  const nul = nulAt(input.body, "/body");
  if (nul) {
    throw badRequest("The manifest is not valid.", [
      { path: nul, message: "holds the character with code 0, which cannot be stored" },
    ]);
  }

  await holdWorkspace(trx, workspace.id);
  const lookupPath = input.renameFrom ?? input.path;
  const existing = await trx
    .selectFrom("resource")
    .selectAll()
    .where("workspace_id", "=", workspace.id)
    .$if(input.match !== undefined, (query) => query.where("id", "=", input.match?.id as string))
    .$if(input.match === undefined, (query) => query.where("path", "=", lookupPath))
    .forUpdate()
    .executeTakeFirst();
  if (input.match !== undefined && !existing) throw notFound("The resource");
  if (input.renameFrom !== undefined && !existing) {
    throw notFound(`The resource at ${input.renameFrom}`);
  }
  const before = existing ? (input.movedFrom ?? existing.path) : undefined;
  const renamedFrom = before !== undefined && before !== input.path ? before : undefined;
  if (renamedFrom !== undefined) {
    const occupant = await trx
      .selectFrom("resource")
      .select(["kind", "key"])
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", input.path)
      .executeTakeFirst();
    if (occupant) {
      throw new HttpError(
        409,
        "path_taken",
        `${renamedFrom} cannot be renamed to ${input.path}: that is the path of ${/^[aeiou]/.test(occupant.kind) ? "an" : "a"} ${occupant.kind.replaceAll("_", " ")}${occupant.key === input.path ? "" : ` (key ${occupant.key})`}. Rename or remove that one first.`,
      );
    }
  }
  if (
    existing &&
    input.expectedVersion !== undefined &&
    existing.version !== input.expectedVersion
  ) {
    throw new HttpError(
      409,
      "draft_changed",
      `Someone else saved ${existing.path} after you opened it. Reload it, then make your change again.`,
    );
  }
  if (existing && existing.kind !== input.kind) {
    throw conflict(`${existing.path} is a ${existing.kind}. A resource cannot change kind.`);
  }
  if (existing && existing.ownership !== input.ownership && !input.switchOwnership) {
    throw conflict(
      `${existing.path} is ${existing.ownership}-managed. A resource is code-managed or UI-managed, never both.`,
    );
  }

  // A deploy says each key, and has the workspace alone.
  const given = existing?.key ?? input.key;
  if (given === undefined) await lockNewKeys(trx, workspace.id);
  const key = given ?? (await keyForNew(trx, workspace.id, input.path));

  const id = existing?.id ?? newId();
  const version = (existing?.version ?? 0) + 1;
  const body = JSON.stringify(input.body);
  // A role or a binding defined in code is access: changing one waits for the writes that hold the
  // tenant's access lock, and they for it (#327).
  if (isAccessKind(input.kind) && !(existing && JSON.stringify(existing.body) === body)) {
    await changingAccess(trx, workspace.tenantId);
  }
  const meta: ResourceMeta = { ...(input.meta ?? existing?.meta ?? {}) };
  if (input.ownership === "code") delete meta.inCode;
  if (existing?.ownership === "code" && input.ownership === "ui" && input.takenOver) {
    meta.inCode = existing.meta.source ? { file: existing.meta.source.file } : {};
  }
  const columns = {
    kind: input.kind,
    schema_version: input.schemaVersion,
    key,
    path: input.path,
    title: input.title !== undefined ? input.title : (existing?.title ?? null),
    meta: JSON.stringify(meta),
    ownership: input.ownership,
  };
  if (existing) {
    await trx
      .updateTable("resource")
      .set({ ...columns, version, body, updated_at: new Date() })
      .where("id", "=", id)
      .execute();
  } else {
    await trx
      .insertInto("resource")
      .values({
        id,
        tenant_id: workspace.tenantId,
        workspace_id: workspace.id,
        ...columns,
        version,
        body,
        updated_at: new Date(),
      })
      .execute();
  }
  await trx
    .insertInto("resource_version")
    .values({
      resource_id: id,
      version,
      tenant_id: workspace.tenantId,
      workspace_id: workspace.id,
      ...columns,
      body,
    })
    .execute();

  // What the workspace keeps under the old path comes along, before the kind's hook looks for it.
  const warnings =
    existing && renamedFrom !== undefined
      ? await renamePathState(
          trx,
          (await kernel.data.within(trx, workspace.tenantId)).db,
          workspace.id,
          existing,
          existing.path,
          input.path,
          renamedFrom,
        )
      : [];

  await kernel.hooks.get(input.kind)?.apply(trx, {
    id,
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
    path: input.path,
    body: input.body,
    ...(input.referencesLater ? { referencesLater: true } : {}),
  });

  // The path it had keeps answering for a while. An alias at the path it has now is over.
  const aliasRemoved =
    existing && renamedFrom !== undefined
      ? await leaveAlias(trx, existing, renamedFrom, input.path)
      : existing
        ? false
        : await dropAlias(trx, workspace.id, input.path);

  await audit({
    action: !existing
      ? "resource.created"
      : renamedFrom !== undefined
        ? "resource.renamed"
        : "resource.updated",
    targetType: "resource",
    targetId: id,
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
    details: {
      kind: input.kind,
      path: input.path,
      version,
      ...(existing ? { key: existing.key } : {}),
      ...(existing && existing.ownership !== input.ownership
        ? { ownershipFrom: existing.ownership, ownership: input.ownership }
        : {}),
      ...(renamedFrom !== undefined ? { renamedFrom } : {}),
    },
  });

  return {
    created: !existing,
    /** Who managed the resource before this write, when it is not who does now. */
    ownershipFrom:
      existing && existing.ownership !== input.ownership ? existing.ownership : undefined,
    renamedFrom,
    /** Whether an alias at this path, of a resource renamed away from it, was ended by this. */
    aliasRemoved,
    warnings,
    resource: await findResource(trx, workspace.id, input.path),
  };
}

/** The path of the first text, or key, that holds the character with code 0. */
function nulAt(value: unknown, path: string): string | undefined {
  if (typeof value === "string") return value.includes("\u0000") ? path : undefined;
  if (Array.isArray(value)) {
    for (const [index, one] of value.entries()) {
      const found = nulAt(one, `${path}/${index}`);
      if (found) return found;
    }
    return undefined;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, one] of Object.entries(value)) {
      if (key.includes("\u0000")) return path;
      const found = nulAt(one, `${path}/${key}`);
      if (found) return found;
    }
  }
  return undefined;
}

export async function deleteResource(
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  path: string,
  hooks?: Map<string, KindHook>,
) {
  await holdWorkspace(trx, workspace.id);
  const existing = await trx
    .selectFrom("resource")
    .selectAll()
    .where("workspace_id", "=", workspace.id)
    .where("path", "=", path)
    .forUpdate()
    .executeTakeFirst();
  if (!existing) throw notFound(`The resource at ${path}`);
  if (isAccessKind(existing.kind)) await changingAccess(trx, existing.tenant_id);

  await trx
    .insertInto("resource_version")
    .values({
      resource_id: existing.id,
      version: existing.version + 1,
      tenant_id: existing.tenant_id,
      workspace_id: existing.workspace_id,
      kind: existing.kind,
      schema_version: existing.schema_version,
      key: existing.key,
      path: existing.path,
      title: existing.title,
      meta: JSON.stringify(existing.meta),
      ownership: existing.ownership,
      body: null,
      deleted: true,
    })
    .execute();
  await hooks?.get(existing.kind)?.remove?.(trx, {
    id: existing.id,
    tenantId: existing.tenant_id,
    workspaceId: existing.workspace_id,
    path: existing.path,
    body: existing.body,
    ownership: existing.ownership,
  });
  // The samples kept for a flow's starts go with it: they are read by its key, which is gone.
  if (existing.kind === "flow") {
    await trx
      .deleteFrom("flow_sample")
      .where("workspace_id", "=", existing.workspace_id)
      .where("flow_key", "=", existing.key)
      .execute();
  }
  // Roles and bindings projected from this resource go with it.
  await trx.deleteFrom("resource").where("id", "=", existing.id).execute();
  await audit({
    action: "resource.deleted",
    targetType: "resource",
    targetId: existing.id,
    tenantId: existing.tenant_id,
    workspaceId: existing.workspace_id,
    details: { kind: existing.kind, path: existing.path },
  });
}

/**
 * Where a resource is kept, the one rule every answer uses (#485): in the repository when it is
 * defined in code, or when it is a model or a pipeline's file last deployed from the repository's files; in the
 * console otherwise. Other YAML-file kinds are edited in both places, and say "console".
 */
export const keptInOf = (row: {
  ownership: string;
  meta?: { keptIn?: string } | null;
}): "repository" | "console" =>
  row.ownership === "code" || row.meta?.keptIn === "repository" ? "repository" : "console";
