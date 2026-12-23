import { newId, sql } from "@volvel/db";
import { type Bundle, bundleDigest, keyOf } from "@volvel/manifest";
import { type Actor, type Audit, type Db, mutate, type Principal, type Trx } from "../audit.js";
import { keepConsoleManaged } from "../authoring.js";
import { check } from "../authorize.js";
import { conflict, forbidden, HttpError } from "../errors.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { lockWorkspace } from "../workspace-lock.js";
import { loadUpgradedBundle } from "./bundles.js";
import { deployBundle } from "./deploy.js";
import { type Standing, standingNow, standingOf } from "./standing.js";

/**
 * Makes a bundle of one workspace available in another, as that workspace's
 * next version. The content is the same, byte for byte: nothing is rebuilt.
 * A workspace that already has the bundle keeps the one it has.
 *
 * `made` is given by a clone: the version's content with the access that the source has now. It is
 * then the content of the copy, which is a version of its own.
 */
export async function adoptBundle(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  sourceBundleId: string,
  target: WorkspaceRef,
  principal: Principal,
  options: {
    dryRun?: boolean;
    /** Told where in the store the copy goes, before it is written. */
    storing?: (key: string) => Promise<void>;
    made?: Omit<Bundle, "digest">;
  } = {},
) {
  // First, as in a deploy: a roll back there takes the workspace, then writes on the version it
  // replaces, which may be this one. It also makes version numbers one after another.
  await lockWorkspace(trx, target.id);
  const source = await trx
    .selectFrom("bundle")
    .selectAll()
    .where("id", "=", sourceBundleId)
    .where("tenant_id", "=", target.tenantId)
    .executeTakeFirstOrThrow();
  const made = options.made && { ...options.made, digest: bundleDigest(options.made) };
  const text = made && Buffer.from(JSON.stringify(made));
  const digest = made?.digest ?? source.digest;
  const existing = await trx
    .selectFrom("bundle")
    .selectAll()
    .where("workspace_id", "=", target.id)
    .where("digest", "=", digest)
    .executeTakeFirst();
  // What is made here says what the source has now, which its version may not say.
  const standing = made
    ? await standingNow(trx, source.workspace_id)
    : await standingOf(trx, source);
  // The copy is what the version is where it comes from, now and once its original is gone.
  const kept = {
    origin: made ? ("compose" as const) : source.origin,
    console_changes: standing.marks ? JSON.stringify(standing.marks) : null,
  };
  if (existing) {
    await trx.updateTable("bundle").set(kept).where("id", "=", existing.id).execute();
    return { bundle: existing, standing };
  }

  const latest = await trx
    .selectFrom("bundle")
    .select((eb) => eb.fn.max("version").as("version"))
    .where("workspace_id", "=", target.id)
    .executeTakeFirst();
  const id = newId();
  // Each workspace keeps its own copy, so deleting one never takes a bundle from another.
  let storageKey = source.storage_key;
  if (!options.dryRun) {
    storageKey = `bundles/${target.tenantId}/${target.id}/${id}.json`;
    await options.storing?.(storageKey);
    await kernel.storage.put(
      storageKey,
      text ?? (await kernel.storage.get(source.storage_key)),
      "application/json",
    );
  }
  const row = await trx
    .insertInto("bundle")
    .values({
      id,
      tenant_id: target.tenantId,
      workspace_id: target.id,
      version: (latest?.version ?? 0) + 1,
      digest,
      sdk_version: source.sdk_version,
      core_min: source.core_min,
      core_below: source.core_below,
      storage_key: storageKey,
      size_bytes: text?.length ?? source.size_bytes,
      manifest_count: made?.manifests.length ?? source.manifest_count,
      ...kept,
      created_by_type: principal.type,
      created_by_id: principal.id,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  await audit({
    action: "bundle.promoted",
    targetType: "bundle",
    targetId: id,
    tenantId: target.tenantId,
    workspaceId: target.id,
    details: { version: row.version, digest: row.digest, fromWorkspaceId: source.workspace_id },
  });
  return { bundle: row, standing };
}

/**
 * The workspace a dev workspace promotes to, and the bundle it would send: the
 * one active, or `bundleId`, one of the workspace's own pinned by a request.
 * A request also names its target, `targetId`: that is the workspace returned, and
 * `linked` says whether the source still promotes there.
 */
export async function promotionOf(
  db: Db | Trx,
  source: WorkspaceRef,
  bundleId?: string,
  targetId?: string,
) {
  const row = await db
    .selectFrom("workspace as source")
    .leftJoin("workspace as target", (join) =>
      targetId === undefined
        ? join.onRef("target.id", "=", "source.linked_workspace_id")
        : join.on("target.id", "=", targetId).onRef("target.tenant_id", "=", "source.tenant_id"),
    )
    .leftJoin("bundle", "bundle.id", "source.active_bundle_id")
    .select([
      "source.active_bundle_id",
      "source.linked_workspace_id",
      "target.id as target_id",
      "target.slug as target_slug",
      "target.name as target_name",
      "target.type as target_type",
      "target.active_bundle_id as target_bundle_id",
      "bundle.digest",
      "bundle.version",
    ])
    .where("source.id", "=", source.id)
    .executeTakeFirstOrThrow();
  if (!row.target_id || !row.target_slug) {
    throw conflict(
      targetId === undefined
        ? "This workspace is not linked to another one. Link it to the workspace it promotes to first."
        : "The workspace this request is for is gone.",
    );
  }
  if (!row.active_bundle_id || !row.digest) {
    throw conflict("This workspace has nothing deployed, so there is nothing to promote.");
  }
  let pinned = { id: row.active_bundle_id, digest: row.digest, version: row.version as number };
  if (bundleId && bundleId !== row.active_bundle_id) {
    const other = await db
      .selectFrom("bundle")
      .select(["id", "digest", "version"])
      .where("id", "=", bundleId)
      .where("workspace_id", "=", source.id)
      .executeTakeFirst();
    if (!other) throw conflict("The bundle asked for is not this workspace's any more.");
    pinned = other;
  }
  return {
    bundleId: pinned.id,
    digest: pinned.digest,
    version: pinned.version,
    target: { id: row.target_id, tenantId: source.tenantId, slug: row.target_slug },
    targetName: row.target_name as string,
    targetType: row.target_type as string,
    targetBundleId: row.target_bundle_id,
    /** Whether the source promotes to this target now. */
    linked: row.linked_workspace_id === row.target_id,
  };
}

/**
 * Activates, in the linked workspace, the same bundle that is active here.
 * It is an ordinary deploy there: bindings are checked and tables changed.
 */
export async function promote(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  source: WorkspaceRef,
  principal: Principal,
  options: {
    dryRun?: boolean;
    bundleId?: string;
    allowDelete?: readonly string[];
    confirmBreaking?: boolean;
    /** What whoever promotes said about it; kept with the deployment. */
    message?: string;
    /**
     * The workspace a request names. The promotion goes there and nowhere else: when the
     * source no longer links to it, nothing is promoted.
     */
    targetId?: string;
    /**
     * The digest of the bundle whoever promotes saw in the preview. When the source runs
     * another bundle now, nothing is promoted.
     */
    digest?: string;
  } = {},
) {
  const promotion = await promotionOf(trx, source, options.bundleId, options.targetId);
  // Whoever calls, only one who may promote into the target does: routes ask first, and this holds.
  const may = await check(trx, principal, "promotion:write", {
    tenantId: promotion.target.tenantId,
    workspaceId: promotion.target.id,
  });
  if (!may.allowed) throw forbidden("promotion:write");
  if (!promotion.linked) {
    throw conflict(`This workspace does not promote to ${promotion.targetName} now.`);
  }
  if (options.digest !== undefined && options.digest !== promotion.digest) {
    throw conflict(
      `This workspace runs version ${promotion.version} now, not the one checked. Check the promotion again, then promote.`,
    );
  }
  // Production has the resources as the repository last had them, as the workspace promoted from does.
  const { bundle, standing } = await adoptBundle(
    kernel,
    trx,
    audit,
    promotion.bundleId,
    promotion.target,
    principal,
    options,
  );
  const result = await deployBundle(kernel, trx, audit, promotion.target, principal, bundle.id, {
    promotedFrom: source.id,
    standing,
    ...(options.message ? { message: options.message } : {}),
    ...(options.allowDelete ? { allowDelete: options.allowDelete } : {}),
    // A preview shows what would break. Only the promotion itself has to be told it may.
    confirmBreaking: options.dryRun === true || options.confirmBreaking === true,
  });
  return { ...result, target: promotion.target };
}

class DryRun extends Error {}

/** How long a preview waits for a lock in the workspace it would change. */
const PREVIEW_LOCK_WAIT = "5s";

/** A preview gives way to a deploy or a run that holds what it would change. */
const waitBriefly = (trx: Trx) =>
  sql`select set_config('lock_timeout', ${PREVIEW_LOCK_WAIT}, true)`.execute(trx);

/** The refusal of a preview that gave way: lock_not_available, something else is changing it. */
const busy = (error: unknown, place: string) =>
  (error as { code?: unknown }).code === "55P03"
    ? {
        code: "busy",
        detail: `Another change to ${place} is in progress. Check again in a moment.`,
        errors: [],
      }
    : null;

/**
 * What promoting would do, found by doing it and taking it all back. The
 * answer is therefore exactly what the promotion would then do, including
 * every refusal.
 */
export async function previewPromotion(
  kernel: Kernel,
  actor: Actor,
  source: WorkspaceRef,
  bundleId?: string,
  allowDelete?: readonly string[],
  /** The workspace a request names: the preview is of a promotion there. */
  targetId?: string,
) {
  const promotion = await promotionOf(kernel.db, source, bundleId, targetId);
  const about = {
    target: {
      id: promotion.target.id,
      slug: promotion.target.slug,
      name: promotion.targetName,
      type: promotion.targetType,
    },
    bundle: { digest: promotion.digest, version: promotion.version },
  };
  let summary: Awaited<ReturnType<typeof deployBundle>>["summary"] | undefined;
  try {
    await mutate(kernel.db, actor, async (trx, audit) => {
      await waitBriefly(trx);
      summary = (
        await promote(kernel, trx, audit, source, actor.principal, {
          dryRun: true,
          ...(bundleId ? { bundleId } : {}),
          ...(allowDelete ? { allowDelete } : {}),
          ...(targetId ? { targetId } : {}),
        })
      ).summary;
      throw new DryRun();
    });
  } catch (error) {
    if (error instanceof HttpError && error.statusCode < 500) {
      return {
        ...about,
        possible: false,
        refusal: { code: error.problemCode, detail: error.message, errors: error.issues ?? [] },
        summary: null,
      };
    }
    const gaveWay = busy(error, promotion.targetName);
    if (gaveWay) return { ...about, possible: false, refusal: gaveWay, summary: null };
    if (!(error instanceof DryRun)) throw error;
  }
  return { ...about, possible: true, refusal: null, summary: summary ?? null };
}

/** How the version asked for stands, when `deployed` is that one with the console's resources on it. */
export async function standingToDeploy(
  kernel: Kernel,
  trx: Trx,
  workspaceId: string,
  bundleId: string,
  deployed: string,
): Promise<Standing | undefined> {
  const asked = await trx
    .selectFrom("bundle")
    .selectAll()
    .where("workspace_id", "=", workspaceId)
    .where("id", "=", bundleId)
    .executeTakeFirst();
  // There is none: the deploy says so.
  if (!asked) return undefined;
  const standing = await standingOf(trx, asked);
  if (asked.id === deployed) return standing;
  const { manifests } = await loadUpgradedBundle(kernel, asked);
  return { ...standing, said: new Set(manifests.map(keyOf)) };
}

/**
 * What deploying a bundle here would do, found as a promotion's preview is: by deploying it
 * and taking it all back. The answer is what the deploy would then do, refusals included.
 * Nothing stays, and nothing is audited.
 */
export async function previewDeployment(
  kernel: Kernel,
  actor: Actor,
  workspace: WorkspaceRef,
  bundleId: string,
  allowDelete?: readonly string[],
  force = false,
  allowMove?: readonly string[],
) {
  let summary: Awaited<ReturnType<typeof deployBundle>>["summary"] | undefined;
  try {
    await mutate(kernel.db, actor, async (trx, audit) => {
      await waitBriefly(trx);
      // As a deploy does: a bundle that says nothing about console resources keeps the workspace's.
      const kept = await keepConsoleManaged(
        kernel,
        trx,
        audit,
        workspace,
        actor.principal,
        bundleId,
      );
      summary = (
        await deployBundle(kernel, trx, audit, workspace, actor.principal, kept, {
          // What would break is in the summary; only the deploy itself has to be told it may.
          confirmBreaking: true,
          ...(allowDelete ? { allowDelete } : {}),
          // A preview is of a deploy from a repository, which is what it is held to.
          repository: { force, ...(allowMove ? { allowMove } : {}) },
          standing: await standingToDeploy(kernel, trx, workspace.id, bundleId, kept),
        })
      ).summary;
      throw new DryRun();
    });
  } catch (error) {
    if (error instanceof HttpError && error.statusCode < 500) {
      return {
        possible: false as const,
        refusal: { code: error.problemCode, detail: error.message, errors: error.issues ?? [] },
        summary: null,
      };
    }
    const gaveWay = busy(error, "this workspace");
    if (gaveWay) return { possible: false as const, refusal: gaveWay, summary: null };
    if (!(error instanceof DryRun)) throw error;
  }
  return { possible: true as const, refusal: null, summary: summary ?? null };
}
