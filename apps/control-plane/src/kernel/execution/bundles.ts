import { newId } from "@volvel/db";
import { checkWorkspaceDocs } from "@volvel/docs-engine";
import {
  asFolderFile,
  Bundle,
  type BundleManifest,
  bundleDigest,
  bundleExpressions,
  checkBundleAssets,
  checkBundleManifests,
  checkFlowTypes,
  flowTypeProblemText,
  isOddText,
  MODEL_KIND,
  PIPELINE_KIND,
  upgradeFlowBody,
  validateJson,
  withoutRange,
  withRepositorySource,
} from "@volvel/manifest";
import { checkModels, modelProblemText, modelsOf } from "@volvel/sql";
import type { ProblemIssue } from "../../problem.js";
import { lockAppFiles, missingAssets, touchAssets } from "../apps/assets.js";
import type { Audit, Principal, Trx } from "../audit.js";
import { productNames } from "../docs/product.js";
import { badRequest, HttpError } from "../errors.js";
import { ExpressionError } from "../flows/expressions.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { modelIssue, workspaceTablePaths } from "../models.js";
import { REPLACEMENT, storable } from "../storable.js";
import { lockWorkspace } from "../workspace-lock.js";

/** The largest bundle the control plane accepts. */
export const MAX_BUNDLE_BYTES = 20 * 1024 * 1024;

/**
 * A bundle as the engine reads it: each flow's body upgraded to the shape of today (an approval's
 * outcomes, decision 0009), and a pipeline's file from before 0.13 read as the folder file it is
 * now (decision 0031). The stored bundle is not touched, since its digest is of what was
 * uploaded; it is upgraded each time it is read. Pure, and a bundle already upgraded is the same.
 */
export function upgradeBundle(stored: Bundle): Bundle {
  // A resource's file stored before it had to be a path inside the repository is not its file:
  // the resource is the console's like any other, and a deploy that carries it is not refused.
  const bundle = stored.manifests.some((manifest) => withRepositorySource(manifest) !== manifest)
    ? { ...stored, manifests: stored.manifests.map(withRepositorySource) }
    : stored;
  // A bundle from a CLI before 0.13, or one rolled back to or promoted from then, names a
  // pipeline's file as the kind `pipeline` at the folder's path. Kept for three minor releases.
  const folders = bundle.manifests.some((manifest) => manifest.kind === PIPELINE_KIND)
    ? { ...bundle, manifests: bundle.manifests.map((manifest) => asFolderFile(manifest)) }
    : bundle;
  // From format 5 on, a flow is written with its approval's outcomes and is never upgraded: an
  // approval with only an error edge there means what it says.
  if (folders.formatVersion >= 5) return folders;
  let changed = false;
  const manifests = folders.manifests.map((manifest) => {
    if (manifest.kind !== "flow") return manifest;
    const body = upgradeFlowBody(manifest.body as { nodes?: unknown; edges?: unknown });
    if (body === manifest.body) return manifest;
    changed = true;
    return { ...manifest, body: body as typeof manifest.body };
  });
  // What was changed says what only format 5 can say, so the bundle read is one.
  return changed ? { ...folders, formatVersion: 5, manifests } : folders;
}

const loaded = new Map<string, Bundle>();
const CACHE_SIZE = 32;

/** Reads a stored bundle. Bundles never change, so recent ones are kept in memory. */
export async function loadBundle(
  kernel: Kernel,
  bundle: { id: string; storage_key: string },
): Promise<Bundle> {
  const cached = loaded.get(bundle.id);
  if (cached) return cached;
  const parsed = JSON.parse(
    (await kernel.storage.get(bundle.storage_key)).toString("utf8"),
  ) as Bundle;
  loaded.set(bundle.id, parsed);
  if (loaded.size > CACHE_SIZE) loaded.delete(loaded.keys().next().value as string);
  return parsed;
}

const upgradedOf = new WeakMap<Bundle, Bundle>();

/**
 * A stored bundle with each title as the database keeps it. An upload refuses a title with a null
 * character or half of a character, and did not always (#1287): a bundle stored before that is
 * still deployed, and what the console composes onto it is not refused for its title.
 */
function withTitlesKept(stored: Bundle): Bundle {
  if (!stored.manifests.some(({ title }) => title !== undefined && isOddText(title))) return stored;
  const manifests = stored.manifests.map((manifest) =>
    manifest.title === undefined
      ? manifest
      : { ...manifest, title: storable(manifest.title, REPLACEMENT) },
  );
  return { ...stored, manifests };
}

/**
 * A stored bundle with each flow in the shape of today (`upgradeBundle`). What reads a flow of a
 * bundle, to run it, show it or deploy it, reads it this way; what serves the bundle to a worker
 * does not, since the worker checks the digest of what it was uploaded as.
 */
export async function loadUpgradedBundle(
  kernel: Kernel,
  bundle: { id: string; storage_key: string },
): Promise<Bundle> {
  const content = await loadBundle(kernel, bundle);
  let upgraded = upgradedOf.get(content);
  if (!upgraded) {
    upgraded = upgradeBundle(withTitlesKept(content));
    upgradedOf.set(content, upgraded);
  }
  return upgraded;
}

/** One manifest of a stored bundle, by kind and path. */
export async function bundleManifest(
  kernel: Kernel,
  bundle: { id: string; storage_key: string },
  kind: string,
  path: string,
): Promise<BundleManifest | undefined> {
  const content = await loadUpgradedBundle(kernel, bundle);
  return content.manifests.find((manifest) => manifest.kind === kind && manifest.path === path);
}

/** A bundle that was checked, not yet a version of its workspace. */
export interface PreparedBundle {
  id: string;
  bundle: Bundle;
  text: string;
  /** Where its text is kept. Not there when the workspace had the bundle, with its text. */
  storageKey?: string;
  origin: "upload" | "compose" | "preview";
}

/**
 * Stores an uploaded bundle as the workspace's next version. Uploading a
 * bundle the workspace already has returns the existing one.
 */
export async function storeBundle(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  principal: Principal,
  input: unknown,
  origin: PreparedBundle["origin"] = "upload",
  enforceFlows?: ReadonlySet<string>,
) {
  const prepared = await prepareBundle(kernel, trx, workspace, input, origin, enforceFlows);
  return await recordBundle(kernel, trx, audit, workspace, principal, prepared);
}

/**
 * The slow part of storing a bundle: every check of what is in it, and its text put in the object
 * store. It does not hold the workspace, so others go on writing there meanwhile.
 */
export async function prepareBundle(
  kernel: Kernel,
  trx: Trx,
  workspace: WorkspaceRef,
  input: unknown,
  /** `compose` and `preview` are bundles the control plane made itself. */
  origin: PreparedBundle["origin"] = "upload",
  /**
   * The flows whose definite type errors refuse the bundle. A deploy or an upload enforces every
   * flow. A preview enforces none unless it names them: a test of one flow is not stopped by a
   * latent error in another.
   */
  enforceFlows?: ReadonlySet<string>,
): Promise<PreparedBundle> {
  const issues = validateJson(Bundle, input, "/body", true);
  if (issues.length > 0) throw badRequest("That is not a bundle.", issues);
  const bundle = input as Bundle;
  if (bundleDigest(bundle) !== bundle.digest) {
    throw badRequest("The bundle's digest does not match its contents. Build it again.");
  }
  // The roles a binding may name: the tenant's own, built-in ones included.
  const tenantRoles = (
    await trx
      .selectFrom("role")
      .select("name")
      .where((eb) => eb.or([eb("tenant_id", "=", workspace.tenantId), eb("builtin", "=", true)]))
      .execute()
  ).map((role) => role.name);
  // The build runs these same checks. The control plane does not take its word for it.
  // A bundle built by an older CLI is checked as it will be read: upgraded. One that still fails
  // after that is refused, with the path and the sentence.
  const upgraded = upgradeBundle(bundle);
  const problems = [
    ...checkBundleManifests(upgraded.manifests, { tenantRoles }),
    ...checkBundleAssets(bundle),
    // Pages are checked together: a link is only right or wrong beside what it leads to.
    ...checkWorkspaceDocs(bundle.manifests, {
      product: productNames(kernel.config),
      // A picture a page shows is one of its app's files.
      asset: (app, file) =>
        (bundle.assets ?? []).some((asset) => asset.app === app && asset.path === file),
    }),
  ];
  for (const { where, expression, roots } of bundleExpressions(upgraded.manifests)) {
    await kernel.expressions.check(expression, roots, workspace.tenantId).catch((error) => {
      if (!(error instanceof ExpressionError)) throw error;
      problems.push(`${where} is not a valid expression: ${error.message}`);
    });
  }
  // A model's SQL, what it reads and the graph the models make, by the one check `volvel build`
  // runs too (#398). Each problem keeps where it is in the SQL, for an editor to mark. A table
  // made in the console is in no bundle, so the workspace's tables and models are read beside it.
  const modelIssues = new Map<string, Partial<ProblemIssue>>();
  const { models, scope } = upgraded.manifests.some((one) => one.kind === MODEL_KIND)
    ? modelsOf(upgraded.manifests, await workspaceTablePaths(trx, workspace.id))
    : { models: [], scope: { tables: new Set<string>() } };
  if (models.length > 0) {
    // A preview is how a code model's draft has its output read (decision 0017): it is not
    // refused for not having been read yet. A deploy is.
    const checked = await checkModels(
      models,
      origin === "preview" ? { ...scope, unread: true } : scope,
    );
    for (const problem of checked.problems) {
      const { path: _path, message: _message, ...where } = modelIssue(problem);
      const text = modelProblemText(problem);
      problems.push(text);
      modelIssues.set(text, where);
    }
  }
  // Then the definite type errors, from the function `volvel build` calls too. The whole bundle
  // is read for contracts: changing a script's output can break a flow that was not touched.
  const enforced = enforceFlows ?? (origin === "preview" ? new Set<string>() : undefined);
  // What the checker knows of each type error, said as fields beside its text.
  const typed = new Map<string, Partial<ProblemIssue>>();
  if (!enforced || enforced.size > 0) {
    // An expression that did not parse is already said above.
    const said = new Set(problems.map((one) => one.split(" is not a valid expression")[0]));
    for (const problem of checkFlowTypes(upgraded.manifests, enforced ? { only: enforced } : {})) {
      if (said.has(`${problem.flow} (flow): ${problem.path}`)) continue;
      const text = flowTypeProblemText(problem);
      problems.push(text);
      typed.set(text, {
        flow: problem.flow,
        node: /^\/body\/nodes\/([^/]+)/.exec(problem.path)?.[1] ?? "",
        field: problem.field,
        range: problem.range,
        sentence: withoutRange(problem.message),
      });
    }
  }
  if (problems.length > 0) {
    throw badRequest(
      "The bundle's manifests are not valid.",
      problems.map((problem) => {
        const [where, ...rest] = problem.split(": ");
        return {
          path: where ?? "",
          message: rest.join(": "),
          ...typed.get(problem),
          ...modelIssues.get(problem),
        };
      }),
    );
  }

  // Said before the text is kept, and asked again when the bundle is recorded.
  await needsAssets(trx, workspace, bundle);

  const prepared = { id: newId(), bundle, text: JSON.stringify(bundle), origin };
  const stored = await trx
    .selectFrom("bundle")
    .select("id")
    .where("workspace_id", "=", workspace.id)
    .where("digest", "=", bundle.digest)
    .executeTakeFirst();
  if (stored) return prepared;
  return { ...prepared, storageKey: await keepText(kernel, workspace, prepared) };
}

/** Puts a bundle's text in the object store, and gives the key it is under. */
async function keepText(
  kernel: Kernel,
  workspace: WorkspaceRef,
  { id, text }: Pick<PreparedBundle, "id" | "text">,
) {
  const key = `bundles/${workspace.tenantId}/${workspace.id}/${id}.json`;
  await kernel.storage.put(key, text, "application/json");
  return key;
}

/** Removes the text of a prepared bundle that no version came of: nothing names it. */
export async function dropPrepared(kernel: Kernel, { storageKey }: PreparedBundle) {
  if (storageKey) await kernel.storage.remove(storageKey).catch(() => {});
}

/**
 * A bundle names its apps' files by checksum. Each must already be here, or the bundle could be
 * deployed and then have nothing to serve.
 */
async function needsAssets(trx: Trx, workspace: WorkspaceRef, bundle: Bundle) {
  const absent = await missingAssets(trx, workspace.tenantId, bundle.assets ?? []);
  if (absent.length > 0) {
    throw new HttpError(
      409,
      "assets_missing",
      "Some files of the bundle's apps have not been uploaded. Upload them, then upload the bundle again.",
      absent.slice(0, 100).map((asset) => ({
        path: `${asset.app}/${asset.path}`,
        message: `sha256 ${asset.sha256}`,
      })),
    );
  }
}

/** Makes a prepared bundle the workspace's next version, or finds the version it already is. */
export async function recordBundle(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  principal: Principal,
  prepared: PreparedBundle,
) {
  const { id, bundle, text, origin } = prepared;
  // Serializes version numbers within the workspace.
  await lockWorkspace(trx, workspace.id);
  // Always after the workspace, so that two deploys never wait for each other in a circle.
  await lockAppFiles(trx, workspace.tenantId);
  await needsAssets(trx, workspace, bundle);
  await touchAssets(trx, workspace.tenantId, bundle.assets ?? []);
  // Held, so that the sweep of old previews does not remove it now. One that it has removed since
  // the bundle was prepared is not found.
  const existing = await trx
    .selectFrom("bundle")
    .selectAll()
    .where("workspace_id", "=", workspace.id)
    .where("digest", "=", bundle.digest)
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (existing) {
    // A bundle first made to try a draft out, and now deployed or uploaded, is no longer a preview.
    if (existing.origin === "preview" && origin !== "preview") {
      await trx.updateTable("bundle").set({ origin }).where("id", "=", existing.id).execute();
      existing.origin = origin;
    }
    await audit({
      action: "bundle.uploaded",
      targetType: "bundle",
      targetId: existing.id,
      tenantId: workspace.tenantId,
      workspaceId: workspace.id,
      details: { version: existing.version, digest: bundle.digest, alreadyStored: true },
    });
    // Another deploy may have stored the same bundle meanwhile, with a text of its own.
    await dropPrepared(kernel, prepared);
    return { created: false, bundle: existing };
  }

  // Not kept yet when the workspace had the bundle then, and the sweep has removed it since.
  const storageKey = prepared.storageKey ?? (await keepText(kernel, workspace, prepared));
  const latest = await trx
    .selectFrom("bundle")
    .select((eb) => eb.fn.max("version").as("version"))
    .where("workspace_id", "=", workspace.id)
    .executeTakeFirst();
  const row = await trx
    .insertInto("bundle")
    .values({
      id,
      tenant_id: workspace.tenantId,
      workspace_id: workspace.id,
      version: (latest?.version ?? 0) + 1,
      digest: bundle.digest,
      sdk_version: bundle.sdkVersion,
      core_min: bundle.core.min,
      core_below: bundle.core.below,
      storage_key: storageKey,
      size_bytes: Buffer.byteLength(text),
      manifest_count: bundle.manifests.length,
      origin,
      created_by_type: principal.type,
      created_by_id: principal.id,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  loaded.set(id, bundle);
  await audit({
    action: origin === "upload" ? "bundle.uploaded" : "bundle.composed",
    targetType: "bundle",
    targetId: id,
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
    details: {
      version: row.version,
      digest: bundle.digest,
      manifests: bundle.manifests.length,
      ...(origin === "upload" ? {} : { origin }),
    },
  });
  return { created: true, bundle: row };
}

/** A bundle made to try a draft out is kept this long after it was made. */
export const PREVIEW_DAYS = 7;

/**
 * Removes the bundles that were made only to try a draft out, once they are
 * old, with the test runs that ran on them. A bundle that was since deployed
 * or uploaded is no longer a preview and is left. One with a run still in
 * progress waits for the next sweep.
 */
export async function removeOldPreviews(kernel: Kernel, olderThanDays = PREVIEW_DAYS) {
  const before = new Date(Date.now() - olderThanDays * 86_400_000);
  const old = await kernel.db
    .selectFrom("bundle")
    .select(["id", "storage_key"])
    .where("origin", "=", "preview")
    .where("created_at", "<", before)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("run")
            .select("run.id")
            .whereRef("run.bundle_id", "=", "bundle.id")
            .where("run.status", "in", ["queued", "running"]),
        ),
      ),
    )
    .limit(50)
    .execute();
  let removed = 0;
  for (const bundle of old) {
    try {
      const stored = await kernel.db.transaction().execute(async (trx) => {
        // Deployed since it was listed, it is no preview any more, and is left with its text.
        const preview = await trx
          .selectFrom("bundle")
          .select("id")
          .where("id", "=", bundle.id)
          .where("origin", "=", "preview")
          .forUpdate()
          .executeTakeFirst();
        if (!preview) return undefined;
        const runs = await trx
          .deleteFrom("run")
          .where("bundle_id", "=", bundle.id)
          .returning(["input_ref", "output_ref"])
          .execute();
        await trx.deleteFrom("bundle").where("id", "=", bundle.id).execute();
        return runs.flatMap((run) => [run.input_ref, run.output_ref]);
      });
      if (!stored) continue;
      // What was kept in the object store goes last: a row that names a missing object is worse
      // than an object nothing names.
      for (const key of [bundle.storage_key, ...stored]) {
        if (key) await kernel.storage.remove(key).catch(() => {});
      }
      removed += 1;
    } catch (error) {
      // Something else came to refer to it, such as a flow run. It is left for a person to see.
      kernel.log.debug({ err: error, bundle: bundle.id }, "a preview bundle could not be removed");
    }
  }
  return removed;
}

/**
 * A script's input and output schemas at a bundle, used to mask the secret parts
 * of its payloads. Empty when the bundle or script cannot be read: masking then
 * falls back to secret-looking keys.
 */
export async function payloadSchemas(
  kernel: Kernel,
  bundleId: string,
  path: string,
): Promise<{ input?: Record<string, unknown>; output?: Record<string, unknown> }> {
  try {
    const bundle = await kernel.db
      .selectFrom("bundle")
      .select(["id", "storage_key"])
      .where("id", "=", bundleId)
      .executeTakeFirst();
    if (!bundle) return {};
    const manifest = await bundleManifest(kernel, bundle, "script", path);
    const body = (manifest?.body ?? {}) as { input?: unknown; output?: unknown };
    const schema = (value: unknown) =>
      typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
    const input = schema(body.input);
    const output = schema(body.output);
    return { ...(input ? { input } : {}), ...(output ? { output } : {}) };
  } catch {
    return {};
  }
}
