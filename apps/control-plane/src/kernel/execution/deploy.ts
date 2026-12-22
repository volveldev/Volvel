import { newId, type ResourceMeta, sql } from "@volvel/db";
import { folderFileWarnings, type ResourceLike } from "@volvel/docs-engine";
import { DOCS_ICON_NAMES } from "@volvel/docs-site";
import {
  addressedStarts,
  type BundleManifest,
  bundleCompatibility,
  CORE_PREFIX,
  type FlowBody,
  FOLDER_KIND,
  flowGrants,
  keyOf,
  MODEL_KIND,
  type ModelBody,
  movedFile,
  PIPELINE_KIND,
  platformKinds,
  renderResourceFiles,
  sourceConnectorTitle,
  toolNameOf,
} from "@volvel/manifest";
import { appFilesDue } from "../apps/assets.js";
import type { Audit, Principal, Trx } from "../audit.js";
import { recordWidgetQueries } from "../dashboard-queries.js";
import {
  checkRulePaths,
  loadCatalog,
  reconcileReferences,
  upgradeWorkspacePolicies,
  workspaceSchema,
} from "../data/apply.js";
import { type ModelChange, type ModelReview, reviewModels } from "../data/model-review.js";
import { describeChanges } from "../data/plan.js";
import { unsetSourceWords } from "../data/source-descriptions.js";
import { poolEverSeen } from "../data/source-reach.js";
import { settleFindings } from "../data/source-versions.js";
import { boundConnector, declaredConnector } from "../data/sources.js";
import { HttpError, notFound } from "../errors.js";
import { isAccessKind, requireToChangeAccessByDeploy } from "../grant-limits.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { modelRanks, refreshDerivedTables } from "../models.js";
import { moveFolderState, renamePathState, swapPath } from "../rename.js";
import { deleteResource, putResource } from "../resources.js";
import {
  deployedVersions,
  refuseWidgetInUse,
  storeWidgetVersions,
  versionProblems,
} from "../widgets.js";
import { lockWorkspace } from "../workspace-lock.js";
import {
  type ConsoleChange,
  consoleChangeMessage,
  contentHash,
  hasBasis,
  setBasis,
} from "./basis.js";
import { loadUpgradedBundle } from "./bundles.js";
import { exportChanged } from "./code-slices.js";
import { unfitBindings } from "./connectors.js";

interface ScriptBody {
  uses: { connections: string[]; secrets: string[]; variables: string[]; sources?: string[] };
  onFailure?: { notify?: string };
}

/** Everything a bundle's scripts need that this workspace has not bound yet. */
async function missingBindings(trx: Trx, workspace: WorkspaceRef, manifests: BundleManifest[]) {
  const scripts = manifests.filter((manifest) => manifest.kind === "script");
  const need = {
    connections: new Set<string>(),
    secrets: new Set<string>(),
    variables: new Set<string>(),
    sources: new Set<string>(),
  };
  for (const script of scripts) {
    const body = script.body as unknown as ScriptBody;
    for (const path of body.uses.connections) need.connections.add(path);
    for (const name of body.uses.secrets) need.secrets.add(name);
    for (const path of body.uses.variables) need.variables.add(path);
    for (const path of body.uses.sources ?? []) need.sources.add(path);
    if (body.onFailure?.notify) need.connections.add(body.onFailure.notify);
  }
  // A trigger source reads what it names as a script does, on every request or tick.
  for (const manifest of manifests) {
    if (manifest.kind !== "trigger_source") continue;
    const uses = (manifest.body as { uses?: Partial<ScriptBody["uses"]> }).uses;
    for (const path of uses?.connections ?? []) need.connections.add(path);
    for (const name of uses?.secrets ?? []) need.secrets.add(name);
    for (const path of uses?.variables ?? []) need.variables.add(path);
  }
  // A code model's code reads what it names as a script does, on each of its runs (decision 0017).
  for (const manifest of manifests) {
    if (manifest.kind !== "model") continue;
    const uses = (
      manifest.body as {
        uses?: Partial<ScriptBody["uses"]> & { connectionGroups?: string[] };
      }
    ).uses;
    for (const path of uses?.connections ?? []) need.connections.add(path);
    for (const name of uses?.secrets ?? []) need.secrets.add(name);
    for (const path of uses?.variables ?? []) need.variables.add(path);
    for (const path of uses?.sources ?? []) need.sources.add(path);
  }
  // An extract reads the data source it names on a worker, on each of its runs (decision 0018): a
  // dev workspace takes it unbound, with a warning, and production refuses it (#574).
  const extracts = new Set<string>();
  for (const manifest of manifests) {
    if (manifest.kind !== MODEL_KIND) continue;
    const source = (manifest.body as { extract?: { source?: string } }).extract?.source;
    if (typeof source !== "string") continue;
    need.sources.add(source);
    extracts.add(source);
  }
  // A webhook that checks signatures needs the secret it checks them against.
  for (const manifest of manifests) {
    if (manifest.kind === "trigger") {
      const verify = (manifest.body as { verify?: { secret?: string } }).verify;
      if (verify?.secret) need.secrets.add(verify.secret);
    }
    if (manifest.kind === "flow") {
      const nodes = (
        manifest.body as { nodes?: Record<string, { trigger?: { verify?: { secret?: string } } }> }
      ).nodes;
      for (const node of Object.values(nodes ?? {})) {
        if (node.trigger?.verify?.secret) need.secrets.add(node.trigger.verify.secret);
      }
      // A connection a step hands its script is needed like one a script names.
      for (const grant of flowGrants(manifest.body as unknown as FlowBody)) {
        if (grant.kind === "connection") need.connections.add(grant.target);
      }
    }
  }
  const names = async (
    table: "connection_binding" | "variable_value" | "secret",
    column: "path" | "name",
  ) =>
    new Set(
      (
        await trx
          .selectFrom(table)
          .select(column as never)
          .where("workspace_id", "=", workspace.id)
          .execute()
      ).map((row) => (row as Record<string, string>)[column]),
    );
  const [connections, variables, secrets] = [
    await names("connection_binding", "path"),
    await names("variable_value", "path"),
    await names("secret", "name"),
  ];
  const sources = new Set(
    (
      await trx
        .selectFrom("data_source_binding")
        .select("path")
        .where("workspace_id", "=", workspace.id)
        .execute()
    ).map((row) => row.path),
  );
  const withDefault = new Set(
    manifests
      .filter(
        (manifest) => manifest.kind === "variable" && typeof manifest.body.default === "string",
      )
      .map((manifest) => manifest.path),
  );
  return [
    ...[...need.connections]
      .sort()
      .filter((path) => !connections.has(path))
      .map((path) => ({
        path: `/connections/${path}`,
        message: `the connection "${path}" is not set up in this workspace`,
      })),
    ...[...need.secrets]
      .sort()
      .filter((name) => !secrets.has(name))
      .map((name) => ({
        path: `/secrets/${name}`,
        message: `the secret "${name}" is not set in this workspace`,
      })),
    ...[...need.variables]
      .sort()
      .filter((path) => !variables.has(path) && !withDefault.has(path))
      .map((path) => ({
        path: `/variables/${path}`,
        message: `the variable "${path}" has no value in this workspace and no default`,
      })),
    ...[...need.sources]
      .sort()
      .filter((path) => !sources.has(path))
      .map((path) => ({
        path: `/sources/${path}`,
        // An extract's words are the ones its deploy used to refuse it with: they say where.
        message: extracts.has(path)
          ? unsetSourceWords(path)
          : `the data source "${path}" is not set up in this workspace`,
      })),
  ];
}

/** The data sources the bundle declares as one kind of database and this workspace bound as another. */
async function sourcesOfAnotherKind(
  trx: Trx,
  workspace: WorkspaceRef,
  manifests: BundleManifest[],
): Promise<{ path: string; message: string }[]> {
  const declared = manifests.filter((manifest) => manifest.kind === "data_source");
  if (declared.length === 0) return [];
  const bound = await trx
    .selectFrom("data_source_binding")
    .select(["path", "connector"])
    .where("workspace_id", "=", workspace.id)
    .execute();
  return declared.flatMap((manifest) => {
    const binding = bound.find((row) => row.path === manifest.path);
    if (!binding) return [];
    const was = boundConnector(binding);
    const now = declaredConnector(manifest.body);
    return was === now
      ? []
      : [
          {
            path: `/sources/${manifest.path}`,
            message: `the data source "${manifest.path}" is set up here for ${sourceConnectorTitle(was)}, and this bundle declares it as ${sourceConnectorTitle(now)}: set it up again, for ${sourceConnectorTitle(now)}`,
          },
        ];
  });
}

/** A pool in the deploy review's words. */
const poolSaidAs = (pool: string | null) => (pool ? `the "${pool}" pool` : "the default pool");

/**
 * Which pool reads each data source here, where its binding names another than its definition
 * does, and a pool no worker of the tenant has ever connected for (decision 0024 §2). Said, never
 * refused: a source a worker reads is one an extract names, or one bound to be reached by
 * workers. A promotion says the target's, from the target's binding.
 */
async function sourcePools(
  trx: Trx,
  workspace: WorkspaceRef,
  manifests: BundleManifest[],
): Promise<{ path: string; message: string }[]> {
  const declared = manifests.filter((manifest) => manifest.kind === "data_source");
  if (declared.length === 0) return [];
  const extracted = new Set(
    manifests.flatMap((manifest) => {
      if (manifest.kind !== MODEL_KIND) return [];
      const source = (manifest.body as { extract?: { source?: string } }).extract?.source;
      return typeof source === "string" ? [source] : [];
    }),
  );
  const bound = await trx
    .selectFrom("data_source_binding")
    .select(["path", "reach", "pool"])
    .where("workspace_id", "=", workspace.id)
    .execute();
  const said: { path: string; message: string }[] = [];
  const unseen = new Map<string, boolean>();
  for (const manifest of declared) {
    const binding = bound.find((row) => row.path === manifest.path);
    if (!binding || (binding.reach !== "workers" && !extracted.has(manifest.path))) continue;
    const given = (manifest.body as { worker?: string }).worker ?? null;
    const pool = binding.pool ?? given;
    if (binding.pool && binding.pool !== given) {
      said.push({
        path: `/sources/${manifest.path}`,
        message: `the data source "${manifest.path}" is read by workers of ${poolSaidAs(binding.pool)} in this workspace (its binding), not ${poolSaidAs(given)} (its definition)`,
      });
    }
    if (pool === null) continue;
    if (!unseen.has(pool)) unseen.set(pool, !(await poolEverSeen(trx, workspace.tenantId, pool)));
    if (unseen.get(pool)) {
      said.push({
        path: `/sources/${manifest.path}`,
        message: `no worker of ${poolSaidAs(pool)} has ever connected: the data source "${manifest.path}" is not read here until one does`,
      });
    }
  }
  return said;
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as object)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, field]) => [key, sortKeys(field)]),
    );
  }
  return value;
}

/**
 * The oldest core whose bundles this version still runs. An instance can be
 * upgraded and keep running, redeploying, promoting and rolling back to every
 * bundle built for this version or later. Raising this number breaks tenants'
 * deployed code, so it needs a deprecation period and an owner's decision.
 */
export const OLDEST_SUPPORTED_BUNDLE_CORE = "0.2.0";

/** One resource a deploy created, changed, renamed or removed. */
export interface ResourceChange {
  change: "created" | "updated" | "renamed" | "deleted";
  kind: string;
  path: string;
  /** The path it had, for one that was renamed. */
  from?: string;
}

type Stored = {
  id: string;
  key: string;
  path: string;
  kind: string;
};

/**
 * Which resource each manifest is. By key: the key a manifest gives, or its
 * path. A manifest that gives no key, and whose path-as-key is nobody's, is
 * the resource of its kind at that path if no other manifest claims that one:
 * so a bundle from before keys, and a resource whose key is not its path
 * because it was renamed by hand, are still matched. One that gives no key and
 * meets a resource of another kind is a new resource in its place, as it
 * always was.
 */
export function matchByKey<M extends BundleManifest, R extends Stored>(
  manifests: readonly M[],
  existing: readonly R[],
): Map<M, R> {
  const byKey = new Map(existing.map((row) => [row.key, row]));
  const byPath = new Map(existing.map((row) => [row.path, row]));
  const matched = new Map<M, R>();
  const claimed = new Set<string>();
  for (const manifest of manifests) {
    const row = byKey.get(keyOf(manifest));
    if (!row || (manifest.key === undefined && row.kind !== manifest.kind)) continue;
    matched.set(manifest, row);
    claimed.add(row.id);
  }
  for (const manifest of manifests) {
    if (matched.has(manifest) || manifest.key !== undefined) continue;
    const row = byPath.get(manifest.path);
    if (!row || row.kind !== manifest.kind || claimed.has(row.id)) continue;
    matched.set(manifest, row);
    claimed.add(row.id);
  }
  return matched;
}

/** What a manifest says about its resource beside its body, as the registry keeps it. */
const metaOf = (manifest: BundleManifest): ResourceMeta => ({
  ...(manifest.mcp ? { mcp: manifest.mcp } : {}),
  ...(manifest.source ? { source: manifest.source } : {}),
});
/** A deploy lists the resources it changed, up to this many. The counts are always complete. */
const MAX_LISTED_CHANGES = 500;

/**
 * Activates a bundle in a workspace. Runs inside one transaction: either the
 * workspace is entirely on the new bundle, or nothing changed.
 */
export async function deployBundle(
  kernel: Kernel,
  trx: Trx,
  audit: Audit,
  workspace: WorkspaceRef,
  principal: Principal,
  bundleId: string,
  options: {
    promotedFrom?: string;
    /**
     * A git sync pull (#485): the models it changes were deployed from the repository's files, and
     * are kept there from then on. A deploy of the repository (`repository`) says it of them all.
     */
    pulled?: boolean;
    /**
     * Paths whose drafts this deploy carries (#485): a model among them was changed in the console,
     * and is kept there from then on, even when its draft changed nothing.
     */
    drafted?: readonly string[];
    /** For a clone made with safety on, which is left unbound on purpose. */
    allowMissingBindings?: boolean;
    /** What whoever deployed said about it. */
    message?: string;
    /**
     * Drafts the deployed bundle carries, as a pull from the console took them:
     * each is removed if it is still at the revision taken. One changed in the
     * console since is kept.
     */
    settle?: { path: string; revision: number }[];
    /**
     * Paths this deploy may delete although it looks like a rename done wrong: said by
     * whoever deploys, one path at a time. `all` is for a deploy whose removals were each
     * asked for by name already, as deleting a resource in the console is.
     */
    allowDelete?: readonly string[] | "all";
    /**
     * Keys of console-managed resources this deploy removes though no bundle carried them: a
     * draft deleted one that was written straight to the workspace, as tables were before they
     * had drafts. A bundle says a removal by leaving a resource out, which says nothing of these.
     */
    remove?: readonly string[];
    /**
     * Said by whoever promotes to production, having seen them: this deploy may change or
     * remove the name of a tool an agent calls.
     */
    confirmBreaking?: boolean;
    /**
     * A deploy of repository files, from the CLI or CI. It is refused if it would replace a
     * resource owned as files that was changed in the console since the repository last had it,
     * or remove one made there since, unless `force` says it may: that is audited. What it
     * deploys is the repository's from then on.
     */
    repository?: RepositoryVersion & {
      force?: boolean;
      /**
       * Paths of resources the console moved with their folder that this deploy of the repository
       * may move back (`--allow-move`). Without it, a repository that still says a moved
       * resource's old path is refused, naming the fix (decision 0031, open decision 3).
       */
      allowMove?: readonly string[];
    };
  } = {},
) {
  // What the apps no longer name is swept soon after: a deploy is what stops naming it.
  appFilesDue(workspace.tenantId);
  await lockWorkspace(trx, workspace.id);
  const current = await trx
    .selectFrom("workspace")
    .select(["active_bundle_id", "type"])
    .where("id", "=", workspace.id)
    .executeTakeFirstOrThrow();
  const bundle = await trx
    .selectFrom("bundle")
    .selectAll()
    .where("id", "=", bundleId)
    .where("workspace_id", "=", workspace.id)
    .executeTakeFirst();
  if (!bundle) throw notFound("The bundle");

  const compatible = bundleCompatibility(
    kernel.version,
    { min: bundle.core_min, below: bundle.core_below },
    OLDEST_SUPPORTED_BUNDLE_CORE,
  );
  if (compatible === "core_too_old") {
    throw new HttpError(
      409,
      "incompatible_bundle",
      `This bundle needs a core from ${bundle.core_min} up to, not including, ${bundle.core_below}. This instance runs ${kernel.version}. Upgrade the instance, or rebuild the bundle with the SDK that matches it.`,
    );
  }
  if (compatible === "bundle_too_old") {
    throw new HttpError(
      409,
      "incompatible_bundle",
      `This bundle was built for a core from ${bundle.core_min}, which this instance no longer runs: it runs ${kernel.version} and supports bundles built for ${OLDEST_SUPPORTED_BUNDLE_CORE} or later. Rebuild the bundle with a current SDK.`,
    );
  }
  const content = await loadUpgradedBundle(kernel, bundle);
  // A version of a widget keeps its files for good: a changed one is refused before anything is applied.
  await storeWidgetVersions(trx, workspace.tenantId, workspace.id, { id: bundle.id, content });
  const existing = await trx
    .selectFrom("resource")
    .select([
      "id",
      "key",
      "path",
      "title",
      "meta",
      "kind",
      "schema_version",
      "body",
      "ownership",
      "basis_hash",
    ])
    .where("workspace_id", "=", workspace.id)
    .execute();
  const byPath = new Map(existing.map((row) => [row.path, row]));
  const summary = {
    created: 0,
    updated: 0,
    renamed: 0,
    unchanged: 0,
    deleted: 0,
    data: [] as string[],
    changes: [] as ResourceChange[],
    warnings: [] as { path: string; message: string }[],
    /** Paths that answered for a renamed resource and now are a resource's own again. */
    aliasesRemoved: [] as string[],
    /** Changes to a name something outside calls: an agent's tool. */
    breaking: [] as { path: string; message: string }[],
    /**
     * Data this deploy takes out of use, though it keeps it: a retired table's rows, a retired
     * column's values. Said before a deploy, in its preview, so no one hides data by surprise.
     */
    cautions: [] as { path: string; message: string }[],
    /**
     * What the deploy does to each model's derived table, and what reads it (#407): each model
     * that changed, or whose table changes because a table it reads does.
     */
    models: [] as ModelReview[],
  };
  const note = (change: ResourceChange["change"], kind: string, path: string, from?: string) => {
    if (summary.changes.length < MAX_LISTED_CHANGES) {
      summary.changes.push({ change, kind, path, ...(from !== undefined ? { from } : {}) });
    }
  };
  // The tenant's tables and their catalog may be in a database of their own.
  const { db: data, store: dataStore } = await kernel.data.within(trx, workspace.tenantId);
  const dataBefore = await loadCatalog(data, workspace.id);

  // A bundle speaks for the code-managed resources, and for the console-managed ones
  // the bundle before it carried. A console-managed resource that no bundle carried,
  // such as a table made in the console, is left alone by every deploy.
  const carried = new Set<string>();
  // The code the workspace runs now, to tell a script whose own code changed.
  let codeBefore: string | undefined;
  if (current.active_bundle_id) {
    const before = await trx
      .selectFrom("bundle")
      .select(["id", "storage_key"])
      .where("id", "=", current.active_bundle_id)
      .executeTakeFirst();
    if (before) {
      const loadedBefore = await loadUpgradedBundle(kernel, before);
      codeBefore = loadedBefore.code;
      const was = loadedBefore.manifests;
      for (const [manifest, row] of matchByKey(was, existing)) {
        if (manifest.ownership === "ui") carried.add(row.id);
      }
    }
  }
  // Each manifest is matched to the resource it is, by key. One at another path is a rename.
  const matched = matchByKey(content.manifests, existing);
  const kept = new Set([...matched.values()].map((row) => row.id));
  for (const [manifest, row] of matched) {
    if (row.kind !== manifest.kind) {
      throw new HttpError(
        409,
        "kind_changed",
        `${manifest.path} has the key "${row.key}", which is the key of the ${row.kind.replaceAll("_", " ")} at ${row.path}. A resource cannot change kind: give this one a key of its own.`,
      );
    }
  }
  // Resources the bundle no longer has go first, so a path can be reused by another. A
  // pipeline's file from before 0.13 goes too: every bundle is read with it as a folder file now
  // (`upgradeBundle`, decision 0031), so none carries it, and it holds only a description.
  const removed = existing
    .filter(
      (row) =>
        (row.ownership === "code" ||
          carried.has(row.id) ||
          row.kind === PIPELINE_KIND ||
          (row.ownership === "ui" && options.remove?.includes(row.key))) &&
        !kept.has(row.id),
    )
    // Bindings and triggers before the roles and scripts they refer to.
    .sort((a, b) => order(b.kind) - order(a.kind));
  const leaving = new Set(removed.map((row) => row.id));
  // A deploy that changes who holds what needs the permission to say so, whoever deploys and
  // however the bundle came to be the one deployed: an upload, a promotion, a rollback, a pull.
  await requireToChangeAccessByDeploy(trx, principal, workspace, [
    ...content.manifests.flatMap((manifest) => {
      if (!isAccessKind(manifest.kind)) return [];
      const row = matched.get(manifest);
      if (row && same(row.body, manifest.body)) return [];
      return [
        {
          kind: manifest.kind,
          path: manifest.path,
          body: manifest.body,
          change: row ? ("changed" as const) : ("added" as const),
          ...(row ? { before: row.body } : {}),
        },
      ];
    }),
    ...removed.flatMap((row) =>
      isAccessKind(row.kind)
        ? [{ kind: row.kind, path: row.path, change: "removed" as const, before: row.body }]
        : [],
    ),
  ]);
  // What the console did since the repository last had it is not overwritten by surprise.
  const overridden: ConsoleChange[] = [];
  if (
    options.repository &&
    // Code of the repository says so too: its deploys give no basis to what the console made.
    ((!options.repository.composed &&
      existing.some((row) => row.ownership === "code" && !row.path.startsWith(CORE_PREFIX))) ||
      (await hasBasis(trx, workspace.id)))
  ) {
    const found: ConsoleChange[] = [];
    for (const [manifest, row] of matched) {
      if (row.ownership !== "ui" || (row.basis_hash === null && options.repository.composed)) {
        continue;
      }
      const inBody = (manifest.body as { title?: unknown }).title;
      const title = manifest.title ?? (typeof inBody === "string" && inBody ? inBody : null);
      const replaced =
        row.path !== manifest.path || row.title !== title || !same(row.body, manifest.body);
      if (replaced && contentHash(row) !== row.basis_hash) {
        found.push({ path: row.path, change: row.basis_hash === null ? "made_over" : "changed" });
      }
    }
    // A removal asked for by name, or by a pull that took the resource's deletion, is not a surprise.
    const asked = new Set(options.settle?.map((one) => one.path));
    for (const row of removed) {
      if (row.ownership !== "ui" || row.kind === PIPELINE_KIND) continue;
      if (options.allowDelete === "all" || options.allowDelete?.includes(row.path)) continue;
      if (asked.has(row.path)) continue;
      if (row.basis_hash === null) found.push({ path: row.path, change: "made" });
      else if (contentHash(row) !== row.basis_hash)
        found.push({ path: row.path, change: "changed" });
    }
    if (found.length > 0 && !options.repository.force) {
      throw new HttpError(
        409,
        "console_changed",
        "The console changed or made resources that this deploy would overwrite or remove. " +
          "Run `volvel pull`, review, commit, and deploy again.",
        found
          .sort((a, b) => (a.path < b.path ? -1 : 1))
          .map((one) => ({ path: one.path, message: consoleChangeMessage(one.change) })),
      );
    }
    overridden.push(...found);
  }
  // A resource of the repository that the console moved with its folder, and that the repository
  // still says at the path it had: deployed, the folder would split in two, so it is refused and
  // the fix is said. A rollback to a version from before the move is asked the same, and moves it
  // back when it is allowed to.
  if (options.repository) {
    const back: { path: string; message: string }[] = [];
    for (const [manifest, row] of matched) {
      const moved = row.meta.moved;
      if (manifest.ownership !== "code" || !moved || manifest.path === row.path) continue;
      const allowed = options.repository.allowMove ?? [];
      if (allowed.includes(manifest.path) || allowed.includes(row.path)) continue;
      back.push({ path: manifest.path, message: movedBackMessage(manifest, row) });
    }
    if (back.length > 0) {
      throw new HttpError(
        409,
        "moved_back",
        "The console moved resources of this repository with their folder, and this deploy would move them back. " +
          "Change the repository to say their new paths, or deploy again with --allow-move <path> for each one to move back.",
        back.sort((a, b) => (a.path < b.path ? -1 : 1)),
      );
    }
  }
  if (options.allowDelete !== "all") {
    const suspected = await suspectedRenames(
      trx,
      data,
      workspace,
      removed.filter((row) => !options.allowDelete?.includes(row.path)),
      content.manifests.filter((manifest) => !matched.has(manifest)),
      dataBefore,
    );
    if (suspected.length > 0) {
      throw new HttpError(
        409,
        "rename_suspected",
        "This deploy would delete something that holds history or data, and create something of the same kind. " +
          "If it was renamed, deploying this cuts the new one off from what the old one holds: give the new one the old one's key. " +
          "To delete it anyway, deploy again allowing each path by name.",
        suspected,
      );
    }
  }
  // A path is one resource's. What a manifest wants must be free, or be freed by this deploy.
  const moving = new Map<string, { id: string; key: string; kind: string; path: string }>();
  for (const manifest of content.manifests) {
    const row = matched.get(manifest);
    const occupant = byPath.get(manifest.path);
    if (!occupant || occupant.id === row?.id || leaving.has(occupant.id)) continue;
    const successor = [...matched].find(([, other]) => other.id === occupant.id)?.[0];
    if (!successor || successor.path === occupant.path) {
      throw new HttpError(
        409,
        "path_taken",
        `${manifest.path} (${manifest.kind}) cannot be deployed: that is the path of the ${occupant.kind.replaceAll("_", " ")} with the key "${occupant.key}", which this deploy does not move or remove. Rename or remove that one, or give this one that key if it is the same resource.`,
      );
    }
    // The one in the way is renamed by this deploy too: it steps aside first, so two can swap.
    moving.set(occupant.id, occupant);
  }

  for (const row of removed) {
    const tool = toolNameOf({ kind: row.kind, path: row.path, mcp: row.meta.mcp });
    if (tool !== undefined) {
      summary.breaking.push({
        path: row.path,
        message: `the tool ${tool} is removed with its ${row.kind}. An agent that calls it will fail.`,
      });
    }
    await deleteResource(trx, audit, workspace, row.path, kernel.hooks);
    summary.deleted += 1;
    note("deleted", row.kind, row.path);
  }
  for (const row of moving.values()) {
    await trx
      .updateTable("resource")
      .set({ path: swapPath(row.id) })
      .where("id", "=", row.id)
      .execute();
    await renamePathState(trx, data, workspace.id, row, row.path, swapPath(row.id));
  }

  // What a resource refers to is applied before it, whatever the paths sort as: a trigger
  // before the script it starts, a schedule before the flow. Within a kind, paths keep their
  // order, but for models: a model's table is built after the tables of the models it reads.
  const modelRank = await modelRanks(content.manifests);
  const inOrder = content.manifests
    .map((manifest, index) => ({ manifest, index }))
    .sort(
      (a, b) =>
        applyRank(a.manifest.kind) - applyRank(b.manifest.kind) ||
        (modelRank.get(a.manifest.path) ?? 0) - (modelRank.get(b.manifest.path) ?? 0) ||
        a.index - b.index,
    )
    .map(({ manifest }) => manifest);
  // Where each model was last deployed from (#485). A promotion, or a clone, carries what the
  // workspace it comes from says.
  const keptBefore = options.promotedFrom
    ? new Set(
        (
          await trx
            .selectFrom("resource")
            .select(["key", "meta"])
            .where("workspace_id", "=", options.promotedFrom)
            .where("kind", "in", KEPT_KINDS)
            .execute()
        )
          .filter((row) => row.meta.keptIn === "repository")
          .map((row) => row.key),
      )
    : undefined;
  const drafted = new Set(options.drafted ?? []);
  // A version composed in the console is the console's, whoever asks for it: only what it still
  // has as the repository said it is the repository's (#1082).
  const byRepository = options.repository !== undefined && !options.repository.composed;
  const saidByRepository = (manifest: BundleManifest): boolean => {
    const said = options.repository?.files.get(keyOf(manifest));
    return (
      said !== undefined &&
      said.path === manifest.path &&
      said.title === manifest.title &&
      same(said.body, manifest.body)
    );
  };
  const keptInRepository = (
    manifest: BundleManifest,
    stored: { path: string; body: unknown; meta: ResourceMeta } | undefined,
  ): boolean => {
    if (!KEPT_KINDS.includes(manifest.kind) || manifest.ownership !== "ui") return false;
    if (saidByRepository(manifest)) return true;
    if (keptBefore) return keptBefore.has(keyOf(manifest));
    if (drafted.has(manifest.path)) return false;
    const unchanged =
      stored !== undefined && stored.path === manifest.path && same(stored.body, manifest.body);
    if (options.pulled) return !unchanged || stored?.meta.keptIn === "repository";
    return unchanged && stored?.meta.keptIn === "repository";
  };
  // Each resource this deploy renames, for what is kept by its folder's path.
  const renamed: { from: string; to: string }[] = [];
  for (const manifest of inOrder) {
    const stored = matched.get(manifest);
    // An app, an interface and a form have a title in their body: that is their title.
    const inBody = (manifest.body as { title?: unknown }).title;
    const title = manifest.title ?? (typeof inBody === "string" && inBody ? inBody : null);
    // Taken over in the console and not handed over: a draft deploy keeps saying so.
    const takenOver =
      !byRepository &&
      !options.repository?.files.has(keyOf(manifest)) &&
      manifest.ownership === "ui" &&
      (stored?.ownership === "code" || stored?.meta.inCode !== undefined);
    const moved = movedMark(manifest, stored, options.repository);
    const meta: ResourceMeta = {
      ...metaOf(manifest),
      ...(keptInRepository(manifest, stored) ? { keptIn: "repository" as const } : {}),
      ...(moved ? { moved } : {}),
      ...(takenOver
        ? {
            inCode:
              stored?.meta.inCode ?? (stored?.meta.source ? { file: stored.meta.source.file } : {}),
          }
        : {}),
    };
    if (
      stored &&
      stored.path === manifest.path &&
      stored.schema_version === manifest.schemaVersion &&
      stored.ownership === manifest.ownership &&
      stored.title === title &&
      same(stored.meta, meta) &&
      same(stored.body, manifest.body)
    ) {
      // A script's code is in the bundle's module, not in its manifest: a changed body is an update.
      const entry = (manifest.body as { entry?: unknown }).entry;
      if (
        codeBefore !== undefined &&
        typeof entry === "string" &&
        exportChanged(codeBefore, content.code, entry)
      ) {
        summary.updated += 1;
        note("updated", manifest.kind, manifest.path);
      } else {
        summary.unchanged += 1;
      }
      continue;
    }
    // The name of the tool an agent calls is public. A change that leaves the old name
    // answering nothing is said out loud; a rename leaves an alias, and the old name with it.
    const toolBefore = stored
      ? toolNameOf({ kind: stored.kind, path: stored.path, mcp: stored.meta.mcp })
      : undefined;
    const toolAfter = toolNameOf(manifest);
    if (
      stored &&
      toolBefore !== undefined &&
      toolBefore !== toolAfter &&
      (stored.meta.mcp !== undefined || stored.path === manifest.path)
    ) {
      summary.breaking.push({
        path: manifest.path,
        message: `the tool ${toolBefore} is now called ${toolAfter}. An agent that calls it by the old name will fail.`,
      });
    }
    // A webhook's address and a form's are what the world calls. One that no start of the new
    // flow carries stops answering, and is said so: a rename keeps it only with a `key`.
    if (stored && manifest.kind === "flow" && stored.kind === "flow") {
      const before = addressedStarts(stored.body as unknown as FlowBody);
      const after = addressedStarts(manifest.body as unknown as FlowBody);
      for (const [name, start] of before) {
        const kept = after.get(name);
        if (kept?.type === start.type) continue;
        summary.breaking.push({
          path: manifest.path,
          message: `the ${start.type} start "${start.node}" of ${manifest.path} is no longer in the flow under that name, so its address stops answering. A start keeps its address through a rename when it has a \`key\` equal to its old name.`,
        });
      }
    }
    const result = await putResource(kernel, trx, audit, workspace, {
      path: manifest.path,
      kind: manifest.kind,
      schemaVersion: manifest.schemaVersion,
      ownership: manifest.ownership,
      body: manifest.body,
      key: keyOf(manifest),
      title,
      meta,
      ...(stored ? { match: { id: stored.id } } : {}),
      ...(stored && moving.has(stored.id) ? { movedFrom: stored.path } : {}),
      // A resource taken over in the console, or handed back to the repository.
      switchOwnership: true,
      takenOver,
    });
    // What it was in code is what the repository has: a deploy that still defines it is refused
    // for the console's change, and does not take it back unseen.
    if (takenOver && stored?.ownership === "code") {
      await trx
        .updateTable("resource")
        .set({ basis_hash: contentHash(stored) })
        .where("id", "=", stored.id)
        .execute();
    }
    // Positions saved from the flow page are older than a layout this deploy brings: the
    // newer one is read, by the flow page, the run's page and the editor alike.
    if (
      stored &&
      manifest.kind === "flow" &&
      stored.kind === "flow" &&
      !same(
        (stored.body as { layout?: unknown }).layout ?? {},
        (manifest.body as { layout?: unknown }).layout ?? {},
      )
    ) {
      await trx.deleteFrom("flow_layout").where("resource_id", "=", stored.id).execute();
    }
    for (const message of result.warnings) {
      summary.warnings.push({ path: manifest.path, message });
    }
    // Handed back by a deploy that still defines it: said, not done unseen. Only what the console
    // took over from code: a YAML file's resource moved to code was never taken over.
    if (
      result.ownershipFrom === "ui" &&
      manifest.ownership === "code" &&
      stored?.meta.inCode !== undefined
    ) {
      summary.warnings.push({
        path: manifest.path,
        message: `${manifest.kind} ${manifest.path} is defined in code again: the console's take-over is undone.`,
      });
    }
    if (result.aliasRemoved) summary.aliasesRemoved.push(manifest.path);
    if (result.aliasRemoved && (manifest.kind === "script" || manifest.kind === "flow")) {
      summary.breaking.push({
        path: manifest.path,
        message: `the path ${manifest.path} is this ${manifest.kind}'s own again, so it and the tool named after it no longer reach the ${manifest.kind} that was renamed away from it.`,
      });
    }
    if (result.created) {
      summary.created += 1;
      note("created", manifest.kind, manifest.path);
    } else if (result.renamedFrom !== undefined) {
      renamed.push({ from: result.renamedFrom, to: manifest.path });
      summary.renamed += 1;
      note("renamed", manifest.kind, manifest.path, result.renamedFrom);
    } else {
      summary.updated += 1;
      note("updated", manifest.kind, manifest.path);
    }
  }

  // What is kept by a folder's path follows a folder that moved: its pause, and the assistant's
  // leave to run its models (decision 0031 §8).
  await moveFolderState(trx, workspace.id, renamed);

  // A binding keeps the kind of connector its declaration gave it, for when the declaration goes.
  for (const manifest of content.manifests) {
    const connector = (manifest.body as { connector?: string }).connector;
    if (manifest.kind !== "connection" || typeof connector !== "string") continue;
    await trx
      .updateTable("connection_binding")
      .set({ connector })
      .where("workspace_id", "=", workspace.id)
      .where("path", "=", manifest.path)
      .execute();
  }

  // What each dashboard widget names, by key: now that every query it may name is there.
  await recordWidgetQueries(trx, workspace);

  // The widgets of a developer: a page places the version it was placed with, and that version
  // is here; a widget that goes is one no page places any more.
  const deployed = await deployedVersions(trx, workspace.id);
  const unplaceable = content.manifests.flatMap((manifest) =>
    manifest.kind === "interface" || manifest.kind === "dashboard"
      ? versionProblems(manifest.body as never, deployed).map((problem) => ({
          path: `/${manifest.kind === "interface" ? "interfaces" : "dashboards"}/${manifest.path}${problem.path.slice("/body".length)}`,
          message: problem.message,
        }))
      : [],
  );
  if (unplaceable.length > 0) {
    throw new HttpError(
      409,
      "widget_version_missing",
      "A page places a version of a widget that this workspace has not deployed. Deploy the widget with the version, or place the page with one that is deployed.",
      unplaceable,
    );
  }
  const goneWidgets = removed.filter((row) => row.kind === "widget").map((row) => row.path);
  await refuseWidgetInUse(
    trx,
    workspace.id,
    goneWidgets.map((type) => ({ type })),
  );
  if (goneWidgets.length > 0) {
    await trx
      .deleteFrom("widget_version")
      .where("workspace_id", "=", workspace.id)
      .where("type", "in", goneWidgets)
      .execute();
  }

  // A binding or a role whose row is gone, though its definition did not change: a group
  // deleted and made again, for one. Its definition is applied again, so the access it gives
  // is what the bundle says. One that changed was applied just now.
  const unprojected = await sql<{
    id: string;
    kind: string;
    path: string;
    body: Record<string, unknown>;
  }>`
    select r.id, r.kind, r.path, r.body from resource r
    where r.workspace_id = ${workspace.id} and (
      (r.kind = 'binding' and not exists (select 1 from binding b where b.source_resource_id = r.id))
      or (r.kind = 'role' and not exists (select 1 from role o where o.source_resource_id = r.id))
    )
    order by r.kind desc, r.path
  `.execute(trx);
  for (const row of unprojected.rows) {
    await kernel.hooks.get(row.kind)?.apply(trx, {
      id: row.id,
      tenantId: workspace.tenantId,
      workspaceId: workspace.id,
      path: row.path,
      body: row.body,
    });
  }
  // A binding that names a group or a service account by what it is called works until
  // someone changes what it is called. Each is named, with the key to use, on every deploy.
  for (const manifest of content.manifests) {
    if (manifest.kind !== "binding") continue;
    const principal = (manifest.body as { principal?: { type?: string; name?: string } }).principal;
    if (principal?.name === undefined || principal.type === undefined) continue;
    const table =
      principal.type === "group"
        ? "principal_group"
        : principal.type === "end_user_group"
          ? "end_user_group"
          : principal.type === "service_account"
            ? "service_account"
            : undefined;
    if (!table) continue;
    const named = await trx
      .selectFrom(table)
      .select("key")
      .where("tenant_id", "=", workspace.tenantId)
      .where("name", "=", principal.name)
      .executeTakeFirst();
    if (!named) continue;
    summary.warnings.push({
      path: manifest.path,
      message: `the binding ${manifest.path} names the ${principal.type.replaceAll("_", " ")} by its title "${principal.name}", which can change. Name it by key: "${named.key}".`,
    });
  }

  // Who may approve a step is found when the step begins to wait. A group the tenant does not
  // have, or one named by what it is called, is said now, where it can still be put right.
  for (const manifest of content.manifests) {
    if (manifest.kind !== "flow") continue;
    const nodes = (
      manifest.body as { nodes?: Record<string, { approvers?: { groups?: string[] } }> }
    ).nodes;
    for (const [node, body] of Object.entries(nodes ?? {})) {
      for (const named of body.approvers?.groups ?? []) {
        const found = await trx
          .selectFrom("principal_group")
          .select(["key", "name"])
          .where("tenant_id", "=", workspace.tenantId)
          .where((eb) => eb.or([eb("key", "=", named), eb("name", "=", named)]))
          .execute();
        if (found.some((group) => group.key === named)) continue;
        const byName = found[0];
        summary.warnings.push({
          path: manifest.path,
          message: byName
            ? `the step ${node} of ${manifest.path} names its approvers by the group's title "${named}", which can change. Name it by key: "${byName.key}".`
            : `the step ${node} of ${manifest.path} asks the group "${named}" to approve, and this tenant has no such group. Until it has, nobody in it can decide the step.`,
        });
      }
    }
  }

  // A folder's own page that still says its order or its icon, as before 0.13 (decision 0031):
  // read for one minor release, and said, with what moves it. And a folder's file that names an
  // icon no site can draw, with the nearest name that one can.
  summary.warnings.push(
    ...folderFileWarnings(content.manifests as unknown as ResourceLike[], {
      icons: DOCS_ICON_NAMES,
    }),
  );

  if (
    summary.breaking.length > 0 &&
    current.type === "production" &&
    options.promotedFrom !== undefined &&
    !options.confirmBreaking
  ) {
    throw new HttpError(
      409,
      "breaking_changes",
      "Promoting this changes a name that something outside calls. Read each one, then promote again confirming them.",
      summary.breaking,
    );
  }

  // Asked once every rename is done: a renamed connection keeps what it was bound to.
  const needed = options.allowMissingBindings
    ? []
    : await missingBindings(trx, workspace, content.manifests);
  // A dev workspace takes a deploy with something unbound, and says so: a run that reaches it
  // fails with the same words. Production, and a promotion, refuse it.
  const warnOnly = current.type === "dev" && options.promotedFrom === undefined;
  summary.warnings.unshift(...(warnOnly ? needed : []));
  const missing = warnOnly ? [] : needed;
  // What was promoted is promoted again; what was deployed, to production too, is deployed again.
  const again = options.promotedFrom !== undefined ? "promote again" : "deploy again";
  if (missing.length > 0) {
    throw new HttpError(
      409,
      "bindings_missing",
      `The workspace is missing something this bundle needs. Set up each one, then ${again}.`,
      missing,
    );
  }

  // A data source bound here for another kind of database than the bundle declares (decision 0023):
  // its binding is not used until it is set up again. Said in dev, refused where `missing` is.
  const otherKind = await sourcesOfAnotherKind(trx, workspace, content.manifests);
  if (warnOnly) summary.warnings.push(...otherKind);
  else if (otherKind.length > 0) {
    throw new HttpError(
      409,
      "bindings_invalid",
      `A data source is set up in this workspace for another kind of database than this bundle declares. Set it up again, then ${again}.`,
      otherKind,
    );
  }
  // Which pool reads a source here, where that is worth saying (decision 0024 §2). Never refused.
  summary.warnings.push(...(await sourcePools(trx, workspace, content.manifests)));

  const unfit = unfitBindings(
    content.manifests,
    await trx
      .selectFrom("connection_binding")
      .select(["path", "config"])
      .where("workspace_id", "=", workspace.id)
      .execute(),
    await trx
      .selectFrom("connection_group_member")
      .select(["group_path as group", "key", "config"])
      .where("workspace_id", "=", workspace.id)
      .execute(),
  );
  if (unfit.length > 0) {
    throw new HttpError(
      409,
      "bindings_invalid",
      `Something set up in this workspace does not fit the connector this bundle gives it. Set it up again, then ${again}.`,
      unfit,
    );
  }

  // Every table is in place, so each model's table is made what its SELECT gives now: one whose
  // model did not change may read a table that did (#399).
  await refreshDerivedTables(kernel.hooks, trx, workspace);
  // Every table is in place now, so a reference to a table that is not there is a mistake.
  await reconcileReferences(data, workspace.id, true);
  // And a rule that reads a column through a reference finds it.
  await checkRulePaths(data, dataStore.role, workspace.id);
  // A table whose policy the upgrade left, because it was in use, is brought up to date now
  // (decision 0032).
  await upgradeWorkspacePolicies(data, dataStore.role, workspace.id);
  const dataAfter = await loadCatalog(data, workspace.id);
  summary.data = describeChanges(dataBefore, dataAfter);
  summary.cautions = await retiredData(data, workspace.id, dataBefore, dataAfter);
  summary.models = await reviewModels(
    trx,
    data,
    workspace.id,
    modelChanges(matched, removed, content.manifests),
    unchangedModels(matched),
    dataBefore,
    dataAfter,
  );
  // A change in a source this deploy took, or an extract it removed, closes its finding (#597).
  await settleFindings(trx, workspace.id);

  // What a repository deployed is in step with the repository, the console's changes it forced
  // included. What the console made or changed, and this deploy only carries, is not.
  if (options.repository) {
    await setBasis(trx, workspace.id, {
      keys: content.manifests.filter(saidByRepository).map(keyOf),
    });
    if (overridden.length > 0) {
      await audit({
        action: "deployment.forced",
        targetType: "workspace",
        targetId: workspace.id,
        tenantId: workspace.tenantId,
        workspaceId: workspace.id,
        details: { bundleId: bundle.id, paths: overridden },
      });
    }
  }
  const id = newId();
  await trx
    .updateTable("workspace")
    .set({ active_bundle_id: bundle.id })
    .where("id", "=", workspace.id)
    .execute();
  const deployment = await trx
    .insertInto("deployment")
    .values({
      id,
      tenant_id: workspace.tenantId,
      workspace_id: workspace.id,
      bundle_id: bundle.id,
      previous_bundle_id: current.active_bundle_id,
      promoted_from_workspace_id: options.promotedFrom ?? null,
      summary: JSON.stringify(summary),
      message: options.message ?? null,
      created_by_type: principal.type,
      created_by_id: principal.id,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  const draftsSettled = await settleDrafts(trx, workspace.id, content.manifests, options.settle);
  await audit({
    action: "deployment.created",
    targetType: "deployment",
    targetId: id,
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
    details: {
      bundleId: bundle.id,
      version: bundle.version,
      previousBundleId: current.active_bundle_id,
      promotedFromWorkspaceId: options.promotedFrom ?? null,
      created: summary.created,
      updated: summary.updated,
      unchanged: summary.unchanged,
      deleted: summary.deleted,
      data: summary.data,
      ...(draftsSettled.length > 0 ? { draftsSettled } : {}),
    },
  });
  return { deployment, bundle, summary, draftsSettled };
}

/** The models a deploy creates, changes, renames or removes, with what each was and becomes. */
function modelChanges(
  matched: Map<BundleManifest, { path: string; kind: string; body: unknown }>,
  removed: readonly { path: string; kind: string; body: unknown }[],
  manifests: readonly BundleManifest[],
): ModelChange[] {
  const changes: ModelChange[] = [];
  for (const manifest of manifests) {
    if (manifest.kind !== MODEL_KIND) continue;
    const after = manifest.body as unknown as ModelBody;
    const stored = matched.get(manifest);
    if (!stored) {
      changes.push({ path: manifest.path, change: "created", after });
      continue;
    }
    const before = stored.body as ModelBody;
    if (stored.path !== manifest.path) {
      changes.push({ path: manifest.path, from: stored.path, change: "renamed", before, after });
    } else if (!same(before, after)) {
      changes.push({ path: manifest.path, change: "updated", before, after });
    }
  }
  for (const row of removed) {
    if (row.kind !== MODEL_KIND) continue;
    changes.push({ path: row.path, change: "deleted", before: row.body as ModelBody });
  }
  return changes;
}

/** The models a deploy leaves as they were: a table one reads may still have changed. */
function unchangedModels(
  matched: Map<BundleManifest, { path: string; kind: string; body: unknown }>,
): { path: string; body: ModelBody }[] {
  return [...matched]
    .filter(
      ([manifest, stored]) =>
        manifest.kind === MODEL_KIND &&
        stored.path === manifest.path &&
        same(stored.body, manifest.body),
    )
    .map(([manifest]) => ({ path: manifest.path, body: manifest.body as unknown as ModelBody }));
}

/**
 * What a deploy retired that holds data, with how much, in words for whoever deploys: a table
 * with rows, a column with values. Nothing is dropped; each is kept and comes back with its
 * definition, and is deleted only by "Delete for good".
 */
async function retiredData(
  data: Trx,
  workspaceId: string,
  before: Awaited<ReturnType<typeof loadCatalog>>,
  after: Awaited<ReturnType<typeof loadCatalog>>,
): Promise<{ path: string; message: string }[]> {
  const schema = workspaceSchema(workspaceId);
  const cautions: { path: string; message: string }[] = [];
  const rows = (n: number) => `${n} ${n === 1 ? "row" : "rows"}`;
  for (const table of after) {
    const was = before.find((one) => one.id === table.id);
    if (was?.status !== "active") continue;
    const target = sql.id(schema, table.physicalName);
    if (table.status === "retired") {
      const count = await sql<{ n: string }>`select count(*) as n from ${target}`.execute(data);
      const n = Number(count.rows[0]?.n ?? 0);
      if (n === 0) continue;
      cautions.push({
        path: table.name,
        message: `The table ${table.name} is retired with its ${rows(n)}. Nothing can read or write them until the table is brought back; they are kept until someone deletes them for good.`,
      });
      continue;
    }
    for (const column of table.columns) {
      const previous = was.columns.find((one) => one.id === column.id);
      if (previous?.status !== "active" || column.status !== "retired") continue;
      const count = await sql<{
        n: string;
      }>`select count(${sql.ref(column.physicalName)}) as n from ${target}`.execute(data);
      const n = Number(count.rows[0]?.n ?? 0);
      if (n === 0) continue;
      cautions.push({
        path: table.name,
        message: `The column ${column.name} of ${table.name} holds a value in ${rows(n)}. Retired, it is hidden from every row and app; the values are kept, and come back if the column is brought back.`,
      });
    }
  }
  return cautions;
}

/**
 * The removals that look like a rename done as a delete and a create: the
 * resource holds something a new one would not get, and the same deploy makes
 * another of its kind. A table whose successor names it in `renamedFrom` is a
 * rename said properly, and keeps its rows.
 */
async function suspectedRenames(
  trx: Trx,
  data: Trx,
  workspace: WorkspaceRef,
  removed: { id: string; key: string; path: string; kind: string }[],
  created: BundleManifest[],
  catalog: Awaited<ReturnType<typeof loadCatalog>>,
): Promise<{ path: string; message: string }[]> {
  const suspected: { path: string; message: string }[] = [];
  for (const row of removed) {
    const successors = created.filter((manifest) => manifest.kind === row.kind);
    if (successors.length === 0) continue;
    if (
      // A model's derived table moves with the model, as a table's rows move with it.
      (row.kind === "table" || row.kind === "model") &&
      successors.some(
        (manifest) => (manifest.body as { renamedFrom?: string }).renamedFrom === row.path,
      )
    ) {
      continue;
    }
    const holds: string[] = [];
    if (row.kind === "script") {
      const run = await trx
        .selectFrom("run")
        .select("id")
        .where("workspace_id", "=", workspace.id)
        .where("resource_id", "=", row.id)
        .limit(1)
        .executeTakeFirst();
      if (run) holds.push("runs");
    }
    if (row.kind === "flow") {
      const run = await trx
        .selectFrom("flow_run")
        .select("id")
        .where("workspace_id", "=", workspace.id)
        .where("resource_id", "=", row.id)
        .limit(1)
        .executeTakeFirst();
      if (run) holds.push("runs");
    }
    // Access given to it by hand. What a bundle gives is given again by the bundle.
    const binding = await trx
      .selectFrom("binding")
      .select("id")
      .where("resource_id", "=", row.id)
      .where("source_resource_id", "is", null)
      .limit(1)
      .executeTakeFirst();
    if (binding) holds.push("access given to it");
    if (row.kind === "table" || row.kind === "model") {
      const table = catalog.find(
        (candidate) => candidate.name === row.path && candidate.status === "active",
      );
      if (table) {
        const any = await sql<{ one: number }>`select 1 as one from ${sql.id(
          workspaceSchema(workspace.id),
          table.physicalName,
        )} limit 1`.execute(data);
        if (any.rows.length > 0) holds.push("rows");
      }
    }
    if (holds.length === 0) continue;
    const others = successors.map((manifest) => manifest.path);
    const named =
      others.length > 3 ? `${others.slice(0, 3).join(", ")} and others` : others.join(", ");
    suspected.push({
      path: row.path,
      message:
        `the ${row.kind.replaceAll("_", " ")} "${row.path}" has ${holds.join(" and ")}, and this deploy creates ${named}. ` +
        (row.kind === "table"
          ? `If one of them is it renamed, give that one key: "${row.key}". `
          : `If one of them is it renamed, give that one key: "${row.key}". `) +
        `To delete it, allow "${row.path}" by name (--allow-delete ${row.path}).`,
    });
  }
  return suspected;
}

/**
 * Removes the workspace's drafts that a deploy made true: one whose files are
 * the files of what is now deployed at its path, and a removal whose path is
 * no longer there. Compared as the files the repository would hold, so how a
 * draft keeps its code does not matter. A deploy from the CLI or from Git of
 * what was pulled from the console leaves nothing behind on the Changes screen.
 */
export async function settleDrafts(
  trx: Trx,
  workspaceId: string,
  manifests: BundleManifest[],
  carried: { path: string; revision: number }[] = [],
): Promise<string[]> {
  const drafts = await trx
    .selectFrom("resource_draft")
    .select(["path", "key", "kind", "schema_version", "body", "deleted", "revision"])
    .where("workspace_id", "=", workspaceId)
    .execute();
  if (drafts.length === 0) return [];
  const deployed = new Map(
    manifests
      .filter((manifest) => manifest.ownership === "ui")
      .map((manifest) => [manifest.path, manifest]),
  );
  const filesOf = (manifest: BundleManifest) =>
    JSON.stringify(renderResourceFiles([manifest], platformKinds));
  const taken = new Map(carried.map((one) => [one.path, one.revision]));
  const settled = drafts.filter((draft) => {
    if (taken.get(draft.path) === draft.revision) return true;
    const there = deployed.get(draft.path);
    if (draft.deleted) return !manifests.some((manifest) => manifest.path === draft.path);
    if (!there || there.kind !== draft.kind) return false;
    return (
      filesOf(there) ===
      filesOf({
        kind: draft.kind,
        schemaVersion: draft.schema_version,
        path: draft.path,
        ownership: "ui",
        body: draft.body as Record<string, unknown>,
      })
    );
  });
  await dropDrafts(trx, workspaceId, settled);
  return settled.map((draft) => draft.path);
}

/**
 * Removes drafts that were deployed, each at the revision that was. One saved again since is a
 * newer draft, and stays (#1077): a save of a draft does not wait for a deploy.
 */
export async function dropDrafts(
  trx: Trx,
  workspaceId: string,
  drafts: readonly { key: string; revision: number }[],
) {
  if (drafts.length === 0) return;
  await trx
    .deleteFrom("resource_draft")
    .where("workspace_id", "=", workspaceId)
    .where((eb) =>
      eb.or(
        drafts.map((one) => eb.and([eb("key", "=", one.key), eb("revision", "=", one.revision)])),
      ),
    )
    .execute();
}

/**
 * The kinds that say where they were last deployed from (#485): a model, and a folder's file
 * (decisions 0027 and 0031), which the console and the repository both edit.
 */
const KEPT_KINDS: string[] = [MODEL_KIND, FOLDER_KIND];

const KIND_ORDER = [
  "role",
  "connector",
  "connection",
  "connection_group",
  "variable",
  "table",
  "query",
  // After the tables it reads. Among models, the order is the graph's (`modelRanks`).
  "model",
  // Beside what is in it: it refers to nothing.
  "folder",
  "data_source",
  "event",
  "script",
  "trigger_source",
  // Before the schedules that start them.
  "flow",
  "schedule",
  "trigger",
  "theme",
  "widget",
  "interface",
  // After the tables and queries a dashboard asks, and the resources a page is about.
  "dashboard",
  "doc",
  "app",
  "binding",
];
/** Where a kind comes when resources are applied: what others refer to goes first. */
export const order = (kind: string) => KIND_ORDER.indexOf(kind);
/** A kind this list does not name is applied after the ones it does. */
const applyRank = (kind: string) => {
  const at = order(kind);
  return at === -1 ? KIND_ORDER.length : at;
};

/** Whose a version is, that a deploy of the repository or a choice of an earlier version puts in place. */
export interface RepositoryVersion {
  /** Composed in the console: a choice among the workspace's own versions, not the repository's. */
  composed: boolean;
  /** The files of the repository, by key: this version's own, or those of the last one before it. */
  files: ReadonlyMap<string, BundleManifest>;
  /** Where the repository's code has each resource, by key: likewise. */
  codeAt: ReadonlyMap<string, string>;
}

/**
 * Whose the version is, found from how it came to be and not from what the request says: a deploy
 * of the repository, and a rollback from the console, any CLI or a script, are one request. An
 * upload is the repository's. A version composed in the console has of the repository what the
 * last upload before it said, as far as it still says the same (#1082).
 */
export async function repositoryVersion(
  kernel: Kernel,
  trx: Trx,
  workspaceId: string,
  bundleId: string,
): Promise<RepositoryVersion> {
  const bundles = trx
    .selectFrom("bundle")
    .select(["id", "workspace_id", "storage_key", "origin", "version", "digest", "created_at"]);
  const asked = await bundles
    .where("workspace_id", "=", workspaceId)
    .where("id", "=", bundleId)
    .executeTakeFirst();
  // A promoted version is what it was in the workspace it came from.
  const source =
    asked &&
    (await bundles
      .where("digest", "=", asked.digest)
      .where("workspace_id", "in", (from) =>
        from
          .selectFrom("deployment")
          .select("promoted_from_workspace_id")
          .where("bundle_id", "=", asked.id)
          .where("promoted_from_workspace_id", "is not", null)
          .$castTo<{ promoted_from_workspace_id: string }>(),
      )
      .executeTakeFirst());
  const row = source ?? asked;
  const composed = row !== undefined && row.origin !== "upload";
  const uploads = bundles
    .where("bundle.workspace_id", "=", row?.workspace_id ?? workspaceId)
    .where("bundle.origin", "=", "upload")
    .where("bundle.version", "<", row?.version ?? 0);
  // The files are those of the last upload that ran. One that has only code runs as a version
  // composed of it and of the console's resources, so it is found by when it was uploaded.
  const ran = composed
    ? await uploads
        .innerJoin("deployment", "deployment.bundle_id", "bundle.id")
        .clearSelect()
        .select(["bundle.id", "bundle.storage_key"])
        .where("deployment.created_at", "<=", row.created_at)
        .orderBy("deployment.id", "desc")
        .limit(1)
        .executeTakeFirst()
    : row;
  const last = composed
    ? await uploads.orderBy("bundle.version", "desc").limit(1).executeTakeFirst()
    : row;
  const manifestsOf = async (one: { id: string; storage_key: string } | undefined) =>
    one ? (await loadUpgradedBundle(kernel, one)).manifests : [];
  const said = await manifestsOf(ran);
  const code = last?.id === ran?.id ? said : await manifestsOf(last);
  return {
    composed,
    files: new Map(
      said
        .filter((manifest) => manifest.ownership === "ui")
        .map((manifest) => [keyOf(manifest), manifest]),
    ),
    codeAt: new Map(
      code
        .filter((manifest) => manifest.ownership === "code")
        .map((manifest) => [keyOf(manifest), manifest.path]),
    ),
  };
}

/**
 * Where the console moved a resource of the repository with its folder (decision 0031 §9): the
 * path the repository says, kept until a deploy of the repository says the new one. A deploy of
 * the console's drafts that moves it sets it; one that moves it back to that path takes it away.
 * A deploy of the repository says the path itself, so it carries none. A version chosen from the
 * workspace's own is marked as it was: by where the repository had the resource.
 */
function movedMark(
  manifest: BundleManifest,
  stored: { path: string; meta: ResourceMeta } | undefined,
  repository: RepositoryVersion | undefined,
): ResourceMeta["moved"] {
  if (manifest.ownership !== "code" || (repository && !repository.composed)) return undefined;
  const said = repository?.codeAt.get(keyOf(manifest));
  if (said !== undefined) {
    if (said === manifest.path) return undefined;
    const before = stored?.path === manifest.path ? stored.meta.moved : undefined;
    return before ?? { from: said, at: new Date().toISOString() };
  }
  if (!stored) return undefined;
  if (stored.path === manifest.path) return stored.meta.moved;
  const from = stored.meta.moved?.from ?? stored.path;
  return from === manifest.path ? undefined : { from, at: new Date().toISOString() };
}

/** What a deploy of the repository that moves a resource back says to change. */
function movedBackMessage(
  manifest: BundleManifest,
  row: { path: string; key: string; kind: string; meta: ResourceMeta },
): string {
  const kind = row.kind.replaceAll("_", " ");
  const file = manifest.source?.file ?? row.meta.source?.file;
  const generated = manifest.source?.generated ?? row.meta.source?.generated ?? true;
  if (file && !generated) {
    const to = movedFile(file, row.kind, manifest.path, row.path);
    return `The console moved the ${kind} ${manifest.path} to ${row.path}. Move ${file} to ${to}, and write key: ${row.key} in it. Or deploy with --allow-move ${manifest.path} to move it back.`;
  }
  return `The console moved the ${kind} ${manifest.path} to ${row.path}. Write path: "${row.path}", key: "${row.key}" where ${file ?? "the repository's code"} defines it. Or deploy with --allow-move ${manifest.path} to move it back.`;
}
