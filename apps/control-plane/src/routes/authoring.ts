import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { frontmatterOf } from "@volvel/docs-engine";
import {
  type BundleManifest,
  type DashboardBody,
  docsRoots,
  type FlowBody,
  type InterfaceBody,
  newFileOf,
  PATH_PATTERN,
  pagesOnlyFolders,
  platformKinds,
  RESOURCE_FOLDER,
  renderRepositoryFiles,
  renderResourceFiles,
  resourceFileName,
} from "@volvel/manifest";
import { Type } from "typebox";
import {
  activeConsoleManaged,
  composeDrafts,
  deleteAt,
  deployDrafts,
  discardDraft,
  draftsUsedBy,
  isCodeKind,
  saveDraft,
} from "../kernel/authoring.js";
import { dashboardsNaming } from "../kernel/dashboard-queries.js";
import { describeExtracts } from "../kernel/data/source-descriptions.js";
import { describeChange } from "../kernel/describe.js";
import { keyAt, pathNowOf, restoreDraft } from "../kernel/draft-restore.js";
import {
  enterDrafts,
  fitsHeldAt,
  type Held,
  mayWriteCode as mayWriteCodeAs,
  previewDrafts,
  saveDraftAs,
  screenAt as screenAtFor,
} from "../kernel/drafts.js";
import { badRequest, forbidden, HttpError, notFound } from "../kernel/errors.js";
import { contentHash, setBasisTo } from "../kernel/execution/basis.js";
import { bundleManifest, storeBundle } from "../kernel/execution/bundles.js";
import { startRun } from "../kernel/execution/runs.js";
import { downstreamOf, keptNodes, kickFlow, startFlowRun } from "../kernel/flows/engine.js";
import { MOVE_LIMIT, plannedChanges, saveFolderMove } from "../kernel/folder-move.js";
import { folderTitles, placeOf } from "../kernel/folders.js";
import { draftManifests, markAhead } from "../kernel/git.js";
import { access, findWorkspace, type RequestContext, type WorkspaceRef } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { requireStanding } from "../kernel/pages/standing.js";
import { dashboardProblems, interfaceProblems } from "../kernel/pages.js";
import { keepsRepository, withoutMark } from "../kernel/repository-draft.js";
import { valueToStartFrom } from "../kernel/stored-values.js";
import { listOf } from "../pagination.js";
import { ProblemIssue } from "../problem.js";
import { AnyObject, Id, iso, ModelReviews, NullableId, Time, WorkspaceParams } from "./shared.js";

const PathParams = Type.Object({ t: Id, w: Id, "*": Type.String() });
const pathPattern = new RegExp(PATH_PATTERN);
function pathOf(params: { "*": string }): string {
  const path = params["*"];
  if (!pathPattern.test(path) || path.length > 255) {
    throw badRequest("The resource path is not valid.");
  }
  return path;
}

/** A path a draft is moved to, checked as a path in an address is. */
function movedPath(path: string): string {
  if (!new RegExp(PATH_PATTERN).test(path)) {
    throw badRequest("The manifest is not valid.", [
      {
        path: "/path",
        message: "is written in lowercase letters, digits, hyphens and underscores, in folders",
      },
    ]);
  }
  return path;
}

const DraftSummary = Type.Object({
  path: Type.String(),
  kind: Type.String(),
  schemaVersion: Type.Integer(),
  deleted: Type.Boolean({ description: "True for a draft that removes the resource." }),
  revision: Type.Integer({
    description: "Goes up with each save. Send it back to be told if someone saved in between.",
  }),
  change: Type.Union(
    [
      Type.Literal("create"),
      Type.Literal("update"),
      Type.Literal("delete"),
      Type.Literal("take_over"),
      Type.Literal("rename"),
    ],
    {
      description:
        "What deploying the draft does. `take_over` moves a resource from the repository to the console. `rename` gives it the draft's path: it stays the same resource.",
    },
  ),
  key: Type.String({
    description: "The resource the draft is of. Its path, for one that is new.",
  }),
  title: Type.Union([Type.String(), Type.Null()]),
  mode: Type.Optional(
    Type.Union([Type.Literal("webhook"), Type.Literal("poll")], {
      description:
        "For a draft of a trigger source: how it is asked, so it can be offered where one of that mode is chosen.",
    }),
  ),
  renamedFrom: Type.Optional(
    Type.String({ description: "The path the resource has now, when the draft renames it." }),
  ),
  keptInRepository: Type.Optional(
    Type.Literal(true, {
      description:
        "A draft of a folder's move that keeps a resource the repository defines the repository's: it changes the path, and the references the move rewrote, and nothing else (decision 0031). Deployed, the resource stays `ownership: code`, and the repository's code is to say the new path.",
    }),
  ),
  folder: Type.String({
    description:
      'The folder the draft puts it in: its path up to the last `/`, `""` at the top of the workspace (decision 0031).',
  }),
  folderTitle: Type.Union([Type.String(), Type.Null()], {
    description:
      "The title that folder's `folder.yaml` will give it once the drafts are deployed. Null at the top, and for a folder with no file or no title.",
  }),
  updatedByType: Type.String(),
  updatedById: NullableId,
  updatedAt: Time,
  about: Type.Optional(
    Type.Array(Type.String(), {
      description: "What deploying it changes, in a few plain sentences.",
    }),
  ),
});
const Draft = Type.Object({
  ...DraftSummary.properties,
  body: AnyObject,
  schemaTaskId: Type.Optional(
    Type.String({
      description:
        "For a script: the task in which a worker reads the `input` and `output` its code " +
        "exports. When it ends, the draft has them. Absent when the code does not build.",
    }),
  ),
  problems: Type.Optional(
    Type.Array(Type.Object({ path: Type.String(), message: Type.String() }), {
      description:
        "For an interface: what is wrong with it as the workspace stands, such as a column " +
        "its table does not have. A draft with problems is saved all the same.",
    }),
  ),
});
const Paths = Type.Optional(
  Type.Array(Type.String({ pattern: PATH_PATTERN, maxLength: 255 }), {
    minItems: 1,
    maxItems: 500,
    uniqueItems: true,
    description: "Only these drafts. Without it, every draft of the workspace.",
  }),
);
const Summary = Type.Object({
  created: Type.Integer(),
  updated: Type.Integer(),
  renamed: Type.Optional(Type.Integer()),
  aliasesRemoved: Type.Optional(Type.Array(Type.String())),
  breaking: Type.Optional(Type.Array(Type.Object({ path: Type.String(), message: Type.String() }))),
  cautions: Type.Optional(
    Type.Array(Type.Object({ path: Type.String(), message: Type.String() }), {
      description:
        "Data the deploy takes out of use and keeps: a retired table's rows, a retired column's values.",
    }),
  ),
  unchanged: Type.Integer(),
  deleted: Type.Integer(),
  models: Type.Optional(ModelReviews),
  data: Type.Array(Type.String()),
  warnings: Type.Optional(Type.Array(Type.Object({ path: Type.String(), message: Type.String() }))),
  changes: Type.Array(
    Type.Object({
      change: Type.String(),
      kind: Type.String(),
      path: Type.String(),
      from: Type.Optional(Type.String()),
    }),
  ),
});

/** Writing resources in the console: drafts, and deploying them. */
export function authoringRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;
    const base = "/tenants/:t/workspaces/:w";

    /** The resource each draft is of, by key: who manages it, and the path it has now. */
    const ownership = async (workspaceId: string, keys: string[]) =>
      new Map(
        keys.length === 0
          ? []
          : (
              await db
                .selectFrom("resource")
                .select(["key", "path", "ownership"])
                .where("workspace_id", "=", workspaceId)
                .where("key", "in", keys)
                .execute()
            ).map((row) => [row.key, { ownership: row.ownership, path: row.path }]),
      );
    const summarize = (
      row: {
        path: string;
        kind: string;
        schema_version: number;
        deleted: boolean;
        revision: number;
        updated_by_type: string;
        updated_by_id: string | null;
        updated_at: Date;
        key: string;
        title: string | null;
        body?: unknown;
      },
      of: { ownership: string; path: string } | undefined,
      titles: ReadonlyMap<string, string | null>,
    ) => ({
      path: row.path,
      key: row.key,
      title: row.title,
      ...placeOf(row.path, titles),
      ...(of && of.path !== row.path && !row.deleted ? { renamedFrom: of.path } : {}),
      kind: row.kind,
      schemaVersion: row.schema_version,
      deleted: row.deleted,
      revision: row.revision,
      ...(keepsRepository(row.body) ? { keptInRepository: true as const } : {}),
      change: row.deleted
        ? ("delete" as const)
        : of?.ownership === "code" && !keepsRepository(row.body)
          ? ("take_over" as const)
          : of && of.path !== row.path
            ? ("rename" as const)
            : of
              ? ("update" as const)
              : ("create" as const),
      updatedByType: row.updated_by_type,
      updatedById: row.updated_by_id,
      updatedAt: iso(row.updated_at),
    });

    /** Writing code needs its own permission, and the tenant's switch to be on. */
    const mayWriteCode = (ctx: RequestContext, workspace: WorkspaceRef) =>
      mayWriteCodeAs(kernel, ctx, workspace);

    /**
     * Enters a workspace for someone who holds `needs`, or who holds only one
     * of the narrow permissions. `full` says which: without it the caller is
     * held to the kinds in `held`.
     */
    async function enter(
      ctx: RequestContext,
      params: { t: string; w: string },
      needs: "resource:read" | "resource:write" | "deployment:write",
    ): Promise<{ workspace: WorkspaceRef; full: boolean; held: Held }> {
      const workspace = await findWorkspace(kernel, params.t, params.w);
      ctx.workspace = workspace;
      return { workspace, ...(await enterDrafts(ctx, workspace, needs)) };
    }

    /** Whether what is at a path now, deployed or drafted, is of a kind the caller is held to. */
    const screenAt = (workspace: WorkspaceRef, path: string, held: Held) =>
      screenAtFor(kernel, workspace, path, held);

    app.get(
      `${base}/drafts`,
      {
        config: {
          access: access.custom(
            "Needs `resource:read` in the workspace, or `interface:read` or `doc:read` alone, which shows only drafts of those kinds.",
          ),
        },
        schema: {
          summary: "The drafts of a workspace",
          description:
            "A draft is a resource as it was last saved in the console. It changes nothing " +
            "that runs until it is deployed.",
          tags: ["authoring"],
          params: WorkspaceParams,
          querystring: Type.Object({
            path: Type.Optional(
              Type.String({
                pattern: PATH_PATTERN,
                maxLength: 255,
                description:
                  "Only the draft at this path. The list is empty when there is none, or none you may see.",
              }),
            ),
          }),
          response: { 200: listOf(DraftSummary) },
        },
      },
      async ({ ctx, params, query }) => {
        const { workspace, full, held } = await enter(ctx, params, "resource:read");
        const { path } = query;
        const all = await db
          .selectFrom("resource_draft")
          .selectAll()
          .where("workspace_id", "=", workspace.id)
          .$if(path !== undefined, (rows) => rows.where("path", "=", path as string))
          .orderBy("path")
          .execute();
        const rows = [];
        for (const row of all) {
          if (full || (await screenAt(workspace, row.path, held))) rows.push(row);
        }
        const owned = await ownership(
          workspace.id,
          rows.map((row) => row.key),
        );
        // What runs is found by the resource's key, which a rename does not change, so a draft
        // at a new path is described against the resource it moves, not as a new one.
        const deployed = new Map(
          rows.length === 0
            ? []
            : (
                await db
                  .selectFrom("resource")
                  .select(["key", "body"])
                  .where("workspace_id", "=", workspace.id)
                  .where(
                    "key",
                    "in",
                    rows.map((row) => row.key),
                  )
                  .execute()
              ).map((row) => [row.key, row.body as Record<string, unknown>]),
        );
        const titles = await folderTitles(db, workspace.id, { drafts: true });
        return {
          items: rows.map((row) => ({
            ...summarize(row, owned.get(row.key), titles),
            // A dashboard is named in its body until a title is set apart from it.
            ...(row.kind === "dashboard" &&
            !row.deleted &&
            row.title === null &&
            typeof (row.body as { title?: unknown }).title === "string"
              ? { title: (row.body as { title: string }).title }
              : {}),
            ...(row.kind === "trigger_source" &&
            !row.deleted &&
            ((row.body as { mode?: unknown }).mode === "poll" ||
              (row.body as { mode?: unknown }).mode === "webhook")
              ? { mode: (row.body as { mode: "poll" | "webhook" }).mode }
              : {}),
            about: describeChange(
              row.kind,
              deployed.get(row.key),
              row.deleted ? undefined : withoutMark(row.body as Record<string, unknown>),
            ),
          })),
        };
      },
    );

    app.get(
      `${base}/resource-files`,
      {
        config: {
          access: access.custom(
            "Needs `resource:read` in the workspace, or `interface:read` or `doc:read` alone, which shows only drafts of those kinds.",
          ),
        },
        schema: {
          summary: "The workspace's console resources as repository files",
          description:
            "Every resource made in the console, with the drafts laid over what is deployed, " +
            "as the files `platform/` holds in a repository: what `volvel pull` writes, and " +
            "what Git sync commits. The whole set: a bundle with a `platform/` folder replaces " +
            "the workspace's console resources with it. With `drafts=false`, what is deployed only.",
          tags: ["authoring"],
          params: WorkspaceParams,
          querystring: Type.Object({
            drafts: Type.Optional(Type.Boolean({ default: true })),
            roots: Type.Optional(
              Type.String({
                maxLength: 2000,
                description:
                  "The repository's roots, as its `volvel.yaml` lists them, separated by commas. " +
                  "A file under one is not made to say its path.",
              }),
            ),
            docs: Type.Optional(
              Type.String({
                maxLength: 2000,
                description:
                  "The repository's folders of pages, as `docs` in its `volvel.yaml` lists them, " +
                  "separated by commas. A page made in the console is given in one of them. Left " +
                  "out, it is in `docs` in the console's folder.",
              }),
            ),
            folder: Type.Optional(
              Type.String({
                maxLength: 255,
                description: "The console's folder in the repository. Left out, it is `platform`.",
              }),
            ),
          }),
          response: {
            200: Type.Object({
              files: Type.Array(Type.Object({ path: Type.String(), content: Type.String() }), {
                description: "The files of the console's folder, by their path inside it.",
              }),
              elsewhere: Type.Array(
                Type.Object({
                  path: Type.String(),
                  content: Type.String(),
                  resource: Type.String({ description: "The path of the resource it belongs to." }),
                }),
                {
                  description:
                    "The files of resources the repository keeps outside the console's folder, " +
                    "each by its path from the repository's root, as the workspace now has them.",
                },
              ),
              bundleVersion: Type.Union([Type.Integer(), Type.Null()]),
              basis: Type.Array(Type.Object({ path: Type.String(), hash: Type.String() }), {
                description:
                  "What each deployed resource is, as a hash. A pull sends back the ones it took " +
                  "(`resource-basis`), so a deploy of the repository knows the console has not changed them since.",
              }),
              inCode: Type.Optional(
                Type.Array(
                  Type.Object({
                    path: Type.String(),
                    kind: Type.String(),
                    file: Type.Optional(Type.String()),
                  }),
                  {
                    description:
                      "Resources taken over from code in the console and not yet handed over by " +
                      "a deploy: the repository's TypeScript may still define them, and a deploy " +
                      "is refused as defined twice while it does. `file` is where, when known.",
                  },
                ),
              ),
              moved: Type.Optional(
                Type.Array(
                  Type.Object({
                    kind: Type.String(),
                    key: Type.String(),
                    from: Type.String({ description: "The path the repository says." }),
                    to: Type.String({ description: "The path it has in the console." }),
                    file: Type.Optional(Type.String()),
                    code: Type.Boolean({
                      description: "Defined in TypeScript. Otherwise by a YAML file.",
                    }),
                    drafted: Type.Boolean({ description: "Moved by a draft not deployed yet." }),
                  }),
                  {
                    description:
                      "Resources the repository defines that the console moved with their folder " +
                      "(decision 0031): the repository is to say the new path, with the key. " +
                      "`volvel pull` lists the lines that say the old one.",
                  },
                ),
              ),
              consoleMoved: Type.Optional(
                Type.Array(
                  Type.Object({
                    kind: Type.String(),
                    key: Type.String(),
                    from: Type.String({ description: "A path it had, which still answers." }),
                    to: Type.String({ description: "The path it has in the console." }),
                    drafted: Type.Boolean({ description: "Moved by a draft not deployed yet." }),
                  }),
                  {
                    description:
                      "The console's own resources that have a new path, by a folder's move or a " +
                      "rename, while their old paths answer (90 days), or in a draft not deployed " +
                      "yet. The repository's code may name an old path: `volvel pull` lists each " +
                      "line that does, as the move's review does.",
                  },
                ),
              ),
              drafts: Type.Array(
                Type.Object({
                  path: Type.String(),
                  revision: Type.Integer(),
                  deleted: Type.Boolean(),
                }),
                {
                  description:
                    "The drafts laid over it. A deploy that carries them can say so, to have " +
                    "them removed: `settleDrafts` on a deployment.",
                },
              ),
            }),
          },
        },
      },
      async ({ ctx, params, query }) => {
        const { workspace, full, held } = await enter(ctx, params, "resource:read");
        // Part of the set would be read as all of it, and a deploy would remove the rest.
        if (!full) throw forbidden("resource:read");
        const withDrafts = query.drafts !== false;
        const manifests = withDrafts
          ? await draftManifests(kernel, db, workspace)
          : await activeConsoleManaged(kernel, db, workspace.id);
        // A resource the repository keeps outside the console's folder is written back where it is.
        // A folder of pages only keeps its file beside its pages: worked out from every resource.
        const pagesOnly = pagesOnlyFolders(manifests);
        const listed = (names: string | undefined) => (names ?? "").split(",").filter(Boolean);
        const roots = listed(query.roots);
        const folder = query.folder ?? RESOURCE_FOLDER;
        const docs = docsRoots({ docs: listed(query.docs) }, folder);
        // So is a page the console made, when the repository keeps its pages elsewhere (#990).
        const inFolder = (manifest: BundleManifest) =>
          manifest.source === undefined &&
          newFileOf(manifest, folder, pagesOnly, docs) ===
            `${folder}/${resourceFileName(manifest.kind, manifest.path, pagesOnly)}`;
        const files = renderResourceFiles(manifests.filter(inFolder), platformKinds, pagesOnly);
        const elsewhere = manifests
          .filter((manifest) => !inFolder(manifest))
          .flatMap((manifest) =>
            renderRepositoryFiles([manifest], platformKinds, {
              folder,
              roots,
              pagesOnly,
              docs,
            }).map((file) => ({ ...file, resource: manifest.path })),
          )
          .sort((a, b) => (a.path < b.path ? -1 : 1));
        const drafts = withDrafts
          ? await db
              .selectFrom("resource_draft")
              .select(["path", "revision", "deleted"])
              .where("workspace_id", "=", workspace.id)
              .orderBy("path")
              .execute()
          : [];
        const active = await db
          .selectFrom("workspace")
          .leftJoin("bundle", "bundle.id", "workspace.active_bundle_id")
          .select("bundle.version")
          .where("workspace.id", "=", workspace.id)
          .executeTakeFirst();
        const deployed = await db
          .selectFrom("resource")
          .select(["path", "key", "title", "body"])
          .where("workspace_id", "=", workspace.id)
          .where("ownership", "=", "ui")
          .where("path", "not like", "core/%")
          .orderBy("path")
          .execute();
        // Taken over from code and not handed over: the repository's TypeScript may still define it.
        const inCode = await db
          .selectFrom("resource")
          .select(["path", "kind", "meta"])
          .where("workspace_id", "=", workspace.id)
          .where("ownership", "=", "ui")
          .orderBy("path")
          .execute();
        // Resources of the repository the console moved: deployed, and in drafts not yet deployed.
        const code = await db
          .selectFrom("resource")
          .select(["key", "path", "kind", "meta"])
          .where("workspace_id", "=", workspace.id)
          .where("ownership", "=", "code")
          .execute();
        const pending = withDrafts
          ? await db
              .selectFrom("resource_draft")
              .select(["key", "path", "body", "deleted"])
              .where("workspace_id", "=", workspace.id)
              .execute()
          : [];
        const movedNow = new Map(
          pending
            .filter((draft) => keepsRepository(draft.body))
            .map((draft) => [draft.key, draft.path]),
        );
        const moved = code.flatMap((row) => {
          const to = movedNow.get(row.key) ?? row.path;
          const from = row.meta.moved?.from ?? row.path;
          if (from === to) return [];
          return [
            {
              kind: row.kind,
              key: row.key,
              from,
              to,
              ...(row.meta.source?.file ? { file: row.meta.source.file } : {}),
              code: row.meta.source?.generated !== false,
              drafted: movedNow.has(row.key),
            },
          ];
        });
        // The console's own resources with a new path: the repository's code may say an old one,
        // which answers only while its alias lasts. A draft that moves one says where it goes.
        const ownRows = await db
          .selectFrom("resource")
          .select(["id", "key", "path", "kind"])
          .where("workspace_id", "=", workspace.id)
          .where("ownership", "=", "ui")
          .where("path", "not like", "core/%")
          .execute();
        const aliases = await db
          .selectFrom("resource_alias")
          .select(["path", "resource_id"])
          .where("workspace_id", "=", workspace.id)
          .where("expires_at", ">", new Date())
          .orderBy("path")
          .execute();
        const ownDrafts = new Map(
          pending
            .filter((draft) => !keepsRepository(draft.body))
            .map((draft) => [draft.key, draft] as const),
        );
        const consoleMoved = ownRows.flatMap((row) => {
          const draft = ownDrafts.get(row.key);
          if (draft?.deleted) return [];
          const to = draft?.path ?? row.path;
          const from = new Set([
            ...aliases.filter((alias) => alias.resource_id === row.id).map((alias) => alias.path),
            row.path,
          ]);
          from.delete(to);
          return [...from].map((path) => ({
            kind: row.kind,
            key: row.key,
            from: path,
            to,
            drafted: to !== row.path,
          }));
        });
        return {
          ...(moved.length > 0 ? { moved } : {}),
          ...(consoleMoved.length > 0 ? { consoleMoved } : {}),
          inCode: inCode
            .filter((row) => row.meta.inCode !== undefined)
            .map((row) => ({
              path: row.path,
              kind: row.kind,
              ...(row.meta.inCode?.file ? { file: row.meta.inCode.file } : {}),
            })),
          files: files.map((file) => ({ path: file.path, content: file.content })),
          elsewhere,
          bundleVersion: active?.version ?? null,
          basis: deployed.map((row) => ({ path: row.path, hash: contentHash(row) })),
          drafts,
        };
      },
    );

    app.post(
      `${base}/resource-basis`,
      {
        config: { access: access.workspace("deployment:write") },
        schema: {
          summary: "Say which resources a pull took",
          description:
            "What `volvel pull` does after it wrote the files: each resource it took is, from now on, " +
            "what the repository has, so a deploy of the repository is not refused for the console's " +
            "changes that the pull brought in. Send the `basis` that `resource-files` gave.",
          tags: ["authoring"],
          params: WorkspaceParams,
          body: Type.Object({
            resources: Type.Array(
              Type.Object({
                path: Type.String({ maxLength: 255 }),
                hash: Type.String({ maxLength: 64 }),
              }),
              { maxItems: 5000 },
            ),
          }),
          response: { 200: Type.Object({ taken: Type.Integer() }) },
        },
      },
      async ({ ctx, params, body }) => {
        const { workspace } = await enter(ctx, params, "deployment:write");
        await ctx.mutate(async (trx, audit) => {
          await setBasisTo(trx, workspace.id, body.resources);
          await audit({
            action: "resource.basis_set",
            targetType: "workspace",
            targetId: workspace.id,
            tenantId: workspace.tenantId,
            workspaceId: workspace.id,
            details: { resources: body.resources.length },
          });
        });
        return { taken: body.resources.length };
      },
    );

    app.get(
      `${base}/drafts/*`,
      {
        config: {
          access: access.custom(
            "Needs `resource:read` in the workspace, or `interface:read` or `doc:read` alone, which shows only drafts of those kinds.",
          ),
        },
        schema: {
          summary: "One draft, with its body",
          description:
            "The draft of the resource at the path, as it was last saved in the console, with the revision to send back when saving over it.",
          tags: ["authoring"],
          params: PathParams,
          response: { 200: Draft },
        },
      },
      async ({ ctx, params }) => {
        const { workspace, full, held } = await enter(ctx, params, "resource:read");
        const path = pathOf(params);
        const row = await db
          .selectFrom("resource_draft")
          .selectAll()
          .where("workspace_id", "=", workspace.id)
          .where("path", "=", path)
          .executeTakeFirst();
        if (!row || (!full && !(await screenAt(workspace, path, held)))) {
          throw notFound(`A draft at ${path}`);
        }
        const owned = await ownership(workspace.id, [row.key]);
        // What is wrong with it, as when it was saved: a draft read again after a reload is as
        // true as it was after the change.
        const problems =
          row.kind === "interface" && !row.deleted
            ? await interfaceProblems(kernel, workspace, row.body as unknown as InterfaceBody)
            : row.kind === "dashboard" && !row.deleted
              ? await dashboardProblems(kernel, workspace, row.body as unknown as DashboardBody)
              : undefined;
        // What it changes against what runs, found by key as the list finds it.
        const deployed = await db
          .selectFrom("resource")
          .select("body")
          .where("workspace_id", "=", workspace.id)
          .where("key", "=", row.key)
          .executeTakeFirst();
        return {
          ...summarize(
            row,
            owned.get(row.key),
            await folderTitles(db, workspace.id, { drafts: true }),
          ),
          body: row.body,
          about: describeChange(
            row.kind,
            deployed?.body as Record<string, unknown> | undefined,
            row.deleted ? undefined : withoutMark(row.body as Record<string, unknown>),
          ),
          ...(problems ? { problems } : {}),
        };
      },
    );

    app.get(
      `${base}/rename-effects/*`,
      {
        config: {
          access: access.custom(
            "Needs `resource:read` in the workspace, or `interface:read` or `doc:read` alone, which shows only drafts of those kinds.",
          ),
        },
        schema: {
          summary: "What renaming a query would change",
          description:
            "The interfaces and dashboards whose widgets name the query's path. Renaming the query in the " +
            "console drafts the ones made in the console with the new path, in the same " +
            "request, and deletes those drafts when the rename's draft is deleted. A dashboard from " +
            "the repository is changed in the repository: until then its widgets reach the " +
            "query by its key.",
          tags: ["authoring"],
          params: PathParams,
          response: {
            200: Type.Object({
              dashboards: Type.Array(
                Type.Object({
                  kind: Type.Union([Type.Literal("interface"), Type.Literal("dashboard")]),
                  path: Type.String(),
                  title: Type.String(),
                  ownership: Type.Union([Type.Literal("ui"), Type.Literal("code")]),
                  widgets: Type.Integer({ description: "How many of its widgets name the path." }),
                }),
              ),
            }),
          },
        },
      },
      async ({ ctx, params }) => {
        const { workspace, full } = await enter(ctx, params, "resource:read");
        // What a rename drafts is the console's dashboards, which only a caller who may write any resource does.
        const found = full ? await dashboardsNaming(db, workspace.id, pathOf(params)) : [];
        return {
          dashboards: found.map((one) => ({
            kind: one.kind,
            path: one.path,
            title: one.title,
            ownership: one.ownership,
            widgets: one.widgets.length,
          })),
        };
      },
    );

    app.put(
      `${base}/drafts/*`,
      {
        config: {
          access: access.custom(
            "Needs `resource:write` in the workspace, or `interface:write` or `doc:write` alone, which allows only drafts of those kinds.",
          ),
        },
        schema: {
          summary: "Save a draft of the resource at a path",
          description:
            "Only in a dev workspace. The body is checked against the kind's schema. A script, " +
            "connector or trigger source carries its TypeScript in `body.source`, and saving one " +
            "also needs `code:write`. A draft at the path of a resource from the repository " +
            "takes it over when deployed. `deleted` makes a draft that removes the resource. " +
            "Needs `resource:write`. `interface:write` is enough for an interface, and for an " +
            "app that serves one, at a path that holds nothing else.",
          tags: ["authoring"],
          params: PathParams,
          body: Type.Object({
            kind: Type.String(),
            schemaVersion: Type.Integer({ minimum: 1 }),
            body: AnyObject,
            deleted: Type.Optional(Type.Boolean()),
            revision: Type.Optional(Type.Integer({ minimum: 1 })),
            create: Type.Optional(
              Type.Boolean({
                description:
                  "Say that this makes something new. When the path already holds a draft or a " +
                  "deployed resource, it is refused with 409 `path_taken` and nothing is saved. " +
                  "A save names the draft it saw (`revision`), or says it makes something new. A save " +
                  "that does neither over a draft, or names a draft that is gone, is refused with 409 " +
                  "`draft_changed`.",
              }),
            ),
            path: Type.Optional(
              Type.String({
                maxLength: 255,
                description:
                  "The path the resource is to have, when that is not the path in the address: a rename. " +
                  "The draft is then found at this path. Deployed, it is the same resource at a new path: " +
                  "its history, its data and what is bound to it stay, and the old path answers for 90 days.",
              }),
            ),
            title: Type.Optional(
              Type.Union([Type.String({ minLength: 1, maxLength: 200 }), Type.Null()], {
                description:
                  "What people read. Left as it is when not given; `null` takes the title away.",
              }),
            ),
          }),
          response: { 200: Draft },
        },
      },
      async ({ ctx, params, body }) => {
        const workspace = await findWorkspace(kernel, params.t, params.w);
        ctx.workspace = workspace;
        const path = pathOf(params);
        // The one save of a draft, which the assistant's draft tools make too (#266).
        const saved = await saveDraftAs(kernel, ctx, workspace, {
          kind: body.kind,
          schemaVersion: body.schemaVersion,
          body: body.body,
          deleted: body.deleted,
          revision: body.revision,
          create: body.create,
          path,
          ...(body.path !== undefined && body.path !== path
            ? { moveTo: movedPath(body.path) }
            : {}),
          ...(body.title !== undefined ? { title: body.title } : {}),
        });
        const owned = await ownership(workspace.id, [saved.draft.key]);
        return {
          ...summarize(
            saved.draft,
            owned.get(saved.draft.key),
            await folderTitles(db, workspace.id, { drafts: true }),
          ),
          body: saved.draft.body,
          ...(saved.schemaTaskId ? { schemaTaskId: saved.schemaTaskId } : {}),
          ...(saved.problems ? { problems: saved.problems } : {}),
        };
      },
    );

    app.post(
      `${base}/drafts/batch`,
      {
        config: {
          access: access.custom(
            "Needs `resource:write` in the workspace, or `doc:write` alone, which allows only pages of documentation.",
          ),
        },
        schema: {
          summary: "Save, move and remove several drafts at once, or move a folder",
          description:
            "With `move`, moves or renames a folder (decision 0031): one draft for each resource " +
            "whose path is in the folder, of every kind, folder files included, each keeping its " +
            "key, and one for each resource that names a moved path, rewritten: a field that names " +
            "a resource, a table in a model's or a query's SQL, a link in a page of documentation. " +
            "A resource the repository defines gets a draft that changes its path, and those " +
            "references, and nothing else: it stays the repository's (`keptInRepository` on the " +
            "draft). What it does is what `GET …/folders/<path>/move-effects?to=` says, worked " +
            `out again in the same transaction: a draft or a resource in the way is a 409, and a ` +
            `move of more than ${MOVE_LIMIT} changes is a 413 that says how many it needs. Deleting ` +
            "one of the move's drafts deletes the others that are still as the move wrote them. " +
            "Needs `resource:write`, and `code:write` when it re-saves code written in the console. " +
            "Otherwise, for a change to the tree of pages that touches more than one: a folder renamed or " +
            "moved, a page put before another, a folder removed. Every change is made, or none " +
            "is: a revision that is not the draft's now refuses them all. Each is audited as the " +
            "save it is. A page is given whole, as `source`; `to` moves it, `deleted` removes it. " +
            "Where nothing is deployed at the path, `deleted` deletes the draft there: a page that " +
            "was only ever a draft is gone, and one that a draft renamed keeps its deployed path. " +
            "Another kind of resource, " +
            "such as the app that publishes a folder as a site, is given as `kind` and `body`, " +
            "and a folder's file (`<folder>/folder`) with `title` too. " +
            "Needs what saving each needs: `resource:write`, or `doc:write` for pages and apps " +
            "that serve them.",
          tags: ["authoring"],
          params: WorkspaceParams,
          body: Type.Object({
            move: Type.Optional(
              Type.Object(
                {
                  from: Type.String({ maxLength: 255, description: "The folder's path." }),
                  to: Type.String({
                    maxLength: 255,
                    description: "The path it is to have: a new name, a new place, or both.",
                  }),
                },
                { description: "A folder to move. Given alone, without `changes`." },
              ),
            ),
            changes: Type.Optional(
              Type.Array(
                Type.Object({
                  path: Type.String({ maxLength: 255 }),
                  to: Type.Optional(Type.String({ maxLength: 255 })),
                  kind: Type.Optional(Type.String({ description: "`doc` when left out." })),
                  schemaVersion: Type.Optional(Type.Integer({ minimum: 1 })),
                  body: Type.Optional(AnyObject),
                  title: Type.Optional(
                    Type.String({
                      minLength: 1,
                      maxLength: 200,
                      description:
                        "What people read, for a kind that is not a page: a folder's file (`<folder>/folder`) gives the folder's title here.",
                    }),
                  ),
                  source: Type.Optional(Type.String()),
                  deleted: Type.Optional(Type.Boolean()),
                  revision: Type.Optional(Type.Integer({ minimum: 1 })),
                  create: Type.Optional(
                    Type.Boolean({
                      description: "A new one: refused as `path_taken` when the path is held.",
                    }),
                  ),
                }),
                { minItems: 1, maxItems: MOVE_LIMIT },
              ),
            ),
          }),
          response: {
            200: Type.Object({
              paths: Type.Array(Type.String(), { description: "Where each page now is." }),
            }),
          },
        },
      },
      async ({ ctx, params, body }) => {
        const { workspace, full, held } = await enter(ctx, params, "resource:write");
        if ((body.move === undefined) === (body.changes === undefined)) {
          throw badRequest("Give `changes`, or a folder to `move`: one of the two.");
        }
        if (body.move) {
          const { from, to } = body.move;
          // A move drafts resources of every kind, so it is for whoever may write any resource.
          if (!full) throw forbidden("resource:write");
          const planned = await plannedChanges(kernel, db, workspace, from, to);
          if (
            planned.changes.some(
              (change) => !change.repository && isCodeKind(change.kind, change.body),
            )
          ) {
            await mayWriteCode(ctx, workspace);
          }
          await requireStanding(
            kernel,
            ctx,
            workspace,
            planned.changes.map((change) => ({
              kind: change.kind,
              path: change.to,
              body: change.body,
            })),
          );
          const saved = await ctx.mutate((trx, audit) =>
            saveFolderMove(kernel, trx, audit, workspace, ctx.principal, from, to),
          );
          return { paths: saved.paths };
        }
        const changes = body.changes ?? [];
        // The pages the batch saves: a folder's file is documentation's when its folder holds one.
        const made = changes
          .filter((change) => (change.kind ?? "doc") === "doc" && !change.deleted)
          .map((change) => change.to ?? change.path);
        for (const change of changes) {
          for (const path of [change.path, change.to].filter((one) => one !== undefined)) {
            movedPath(path);
            if (!full && (await screenAt(workspace, path, held)) === false) {
              throw forbidden("resource:write");
            }
          }
          const kind = change.kind ?? "doc";
          if (!change.deleted && (kind === "doc" ? change.source : change.body) === undefined) {
            throw badRequest("The manifest is not valid.", [
              {
                path: `/changes/${change.path}`,
                message: kind === "doc" ? "needs its source" : "needs its body",
              },
            ]);
          }
          if (
            !full &&
            !change.deleted &&
            !(await fitsHeldAt(
              kernel,
              workspace,
              held,
              { kind, body: change.body ?? {}, path: change.to ?? change.path },
              made,
            ))
          ) {
            throw forbidden("resource:write");
          }
          if (isCodeKind(kind, change.body)) await mayWriteCode(ctx, workspace);
        }
        await requireStanding(
          kernel,
          ctx,
          workspace,
          changes.map((change) => ({
            kind: change.kind ?? "doc",
            path: change.path,
            body: change.body,
            deleted: change.deleted,
          })),
        );
        const paths = await ctx.mutate(async (trx, audit) => {
          const out: string[] = [];
          for (const change of changes) {
            // What is at a path is deleted as it is there: a deployed resource by a draft that
            // deletes it, and a draft alone (a new page, or one a rename moved here) by deleting
            // the draft. A renamed one keeps the path it is deployed at (#780).
            if (change.deleted) {
              const kind = change.kind ?? "doc";
              const done = await deleteAt(kernel, trx, audit, workspace, ctx.principal, {
                kind,
                schemaVersion: change.schemaVersion ?? 1,
                body: kind === "doc" ? { source: change.source ?? "" } : (change.body ?? {}),
                revision: change.revision,
                path: change.path,
              });
              if (done.deleted === "resource") out.push(done.path);
              continue;
            }
            const kind = change.kind ?? "doc";
            const source = change.source ?? "";
            const title =
              kind === "doc"
                ? frontmatterOf(source)?.title
                : (change.title ?? (change.body as { title?: unknown } | undefined)?.title);
            const saved = await saveDraft(kernel, trx, audit, workspace, ctx.principal, {
              kind,
              schemaVersion: change.schemaVersion ?? 1,
              body: kind === "doc" ? { source } : (change.body ?? {}),
              deleted: change.deleted,
              revision: change.revision,
              create: change.create,
              path: change.path,
              ...(change.to !== undefined && change.to !== change.path
                ? { moveTo: change.to }
                : {}),
              ...(typeof title === "string" && title !== "" ? { title } : {}),
            });
            out.push(saved.draft.path);
          }
          return out;
        });
        return { paths };
      },
    );

    app.get(
      `${base}/draft-history/*`,
      {
        config: {
          access: access.custom(
            "Needs `resource:read` in the workspace, or `interface:read` or `doc:read` alone, which shows only drafts of those kinds.",
          ),
        },
        schema: {
          summary: "Earlier versions of a draft, newest first",
          description:
            "What each save replaced, and each draft that was deleted. The newest thirty " +
            "are kept. They are of the resource that is at the path now, also from when it had " +
            "another path. Needs what reading the draft needs.",
          tags: ["authoring"],
          params: PathParams,
          response: {
            200: Type.Object({
              items: Type.Array(
                Type.Object({
                  id: Id,
                  path: Type.String({ description: "The path it had then." }),
                  kind: Type.String(),
                  revision: Type.Integer(),
                  deleted: Type.Boolean(),
                  reason: Type.String({ description: "`replaced` or `set_aside`." }),
                  savedById: NullableId,
                  savedAt: Time,
                  keptAt: Time,
                  body: AnyObject,
                }),
              ),
            }),
          },
        },
      },
      async ({ ctx, params }) => {
        const { workspace, full, held } = await enter(ctx, params, "resource:read");
        const path = pathOf(params);
        if (!full && !(await screenAt(workspace, path, held))) throw forbidden("resource:read");
        // By key, as every draft is found: another resource may have had this path before. At a path
        // where nothing is now, what was kept there is all there is to go by.
        const key = await keyAt(db, workspace.id, path);
        const rows = await db
          .selectFrom("resource_draft_history")
          .selectAll()
          .where("workspace_id", "=", workspace.id)
          .where(key === undefined ? "path" : "key", "=", key ?? path)
          .orderBy("kept_at", "desc")
          .execute();
        return {
          items: rows.map((row) => ({
            id: row.id,
            path: row.path,
            kind: row.kind,
            revision: row.revision,
            deleted: row.deleted,
            reason: row.reason,
            savedById: row.saved_by_id,
            savedAt: iso(row.saved_at),
            keptAt: iso(row.kept_at),
            body: row.body as Record<string, unknown>,
          })),
        };
      },
    );

    app.get(
      `${base}/group-keys`,
      {
        config: {
          access: access.custom(
            "Needs `resource:read` in the workspace, or `interface:read` alone, as for the drafts a builder sees.",
          ),
        },
        schema: {
          summary: "The keys of the tenant's groups, members' and end users'",
          description:
            "What an action's `runBy` and a widget's `seenBy` name groups by. The builder's " +
            'publish check and its "View as" read it: a group named there that is not here ' +
            "matches nobody. `interface:read` is enough, as it is for the drafts a builder sees.",
          tags: ["authoring"],
          params: WorkspaceParams,
          response: {
            200: listOf(
              Type.Object({
                key: Type.String(),
                name: Type.String(),
                kind: Type.String({ description: "`member` or `end_user`." }),
              }),
            ),
          },
        },
      },
      async ({ ctx, params }) => {
        await enter(ctx, params, "resource:read");
        const [members, endUsers] = await Promise.all([
          db
            .selectFrom("principal_group")
            .select(["key", "name"])
            .where("tenant_id", "=", params.t)
            .orderBy("name")
            .execute(),
          db
            .selectFrom("end_user_group")
            .select(["key", "name"])
            .where("tenant_id", "=", params.t)
            .orderBy("name")
            .execute(),
        ]);
        return {
          items: [
            ...members.map((row) => ({ key: row.key, name: row.name, kind: "member" })),
            ...endUsers.map((row) => ({ key: row.key, name: row.name, kind: "end_user" })),
          ],
        };
      },
    );

    app.post(
      `${base}/draft-history/:id/restore`,
      {
        config: {
          access: access.custom(
            "Needs `resource:write` in the workspace, or `interface:write` or `doc:write` alone, which allows only drafts of those kinds.",
          ),
        },
        schema: {
          summary: "Make an earlier version the draft again",
          description:
            "Saves it as the draft of the same resource, as any save does: what the draft held before " +
            "is kept in the history in turn. It has the path it had, so a deleted " +
            "draft of a rename is the rename again. Refused as `path_taken` when another resource " +
            "has that path now. Needs what saving the draft needs.",
          tags: ["authoring"],
          params: Type.Object({ t: Id, w: Id, id: Id }),
          response: { 200: DraftSummary },
        },
      },
      async ({ ctx, params }) => {
        const kept = await db
          .selectFrom("resource_draft_history")
          .selectAll()
          .where("id", "=", params.id)
          .where("workspace_id", "=", params.w)
          .executeTakeFirst();
        if (!kept) throw notFound("That earlier version");
        const { workspace, full, held } = await enter(ctx, params, "resource:write");
        if (!full) {
          // Where it goes, when something is there, and where the resource it is of is now.
          const there = await screenAt(workspace, kept.path, held);
          const now = await pathNowOf(db, workspace.id, kept.key);
          const theirs = await fitsHeldAt(kernel, workspace, held, kept);
          if (!theirs || there === false) throw forbidden("resource:write");
          if (now !== undefined && !(await screenAt(workspace, now, held)))
            throw forbidden("resource:write");
        }
        if (isCodeKind(kept.kind, kept.body)) await mayWriteCode(ctx, workspace);
        await requireStanding(kernel, ctx, workspace, [
          { kind: kept.kind, path: kept.path, body: kept.body, deleted: kept.deleted },
        ]);
        const draft = await ctx.mutate((trx, audit) =>
          restoreDraft(kernel, trx, audit, workspace, ctx.principal, kept, {
            renameDashboards: full,
          }),
        );
        const owned = await ownership(workspace.id, [draft.key]);
        return summarize(
          draft,
          owned.get(draft.key),
          await folderTitles(db, workspace.id, { drafts: true }),
        );
      },
    );

    app.delete(
      `${base}/drafts/*`,
      {
        config: {
          access: access.custom(
            "Needs `resource:write` in the workspace, or `interface:write` or `doc:write` alone, which allows only drafts of those kinds.",
          ),
        },
        schema: {
          summary: "Discard a draft",
          description: "The resource stays as it was last deployed.",
          tags: ["authoring"],
          params: PathParams,
          response: { 204: Type.Null() },
        },
      },
      async ({ ctx, params }, reply) => {
        const { workspace, full, held } = await enter(ctx, params, "resource:write");
        if (!full && (await screenAt(workspace, pathOf(params), held)) === false) {
          throw forbidden("resource:write");
        }
        await ctx.mutate((trx, audit) => discardDraft(trx, audit, workspace, pathOf(params)));
        return reply.code(204).send(null);
      },
    );

    app.get(
      `${base}/changes/preview`,
      {
        config: {
          access: access.custom(
            "Needs `deployment:read`, or `interface:write` for the interfaces and apps named in `paths`.",
          ),
        },
        schema: {
          summary: "What deploying the drafts would do",
          description:
            "Found by deploying them and taking it all back, so the answer is exactly what a " +
            "deploy would then do, including every refusal: code that does not build, a " +
            "manifest that is not valid, a connection that is not set up here. Needs " +
            "`deployment:read`; `interface:write` is enough for the interfaces and apps named in " +
            "`paths`, as it is to deploy them.",
          tags: ["authoring"],
          params: WorkspaceParams,
          querystring: Type.Object({
            paths: Type.Optional(
              Type.String({
                maxLength: 20_000,
                description: "Only these drafts, separated by commas. Without it, every draft.",
              }),
            ),
          }),
          response: {
            200: Type.Object({
              possible: Type.Boolean(),
              refusal: Type.Union([
                Type.Object({
                  code: Type.String(),
                  detail: Type.String(),
                  errors: Type.Array(ProblemIssue),
                }),
                Type.Null(),
              ]),
              summary: Type.Union([Summary, Type.Null()]),
            }),
          },
        },
      },
      async ({ ctx, params, query }) => {
        const paths = query.paths?.split(",").filter(Boolean);
        const at = await findWorkspace(kernel, params.t, params.w);
        ctx.workspace = at;
        if (
          !(await ctx.allowed("deployment:read", { tenantId: at.tenantId, workspaceId: at.id }))
        ) {
          // The check a builder makes before publishing: what is theirs, named, as the deploy holds them.
          const { held } = await enter(ctx, params, "deployment:write");
          if (!paths?.length) throw forbidden("deployment:read");
          for (const path of paths) {
            if ((await screenAt(at, path, held)) === true) continue;
            throw forbidden("deployment:read");
          }
        }
        return previewDrafts(kernel, ctx, at, paths);
      },
    );

    app.post(
      `${base}/changes/deploy`,
      {
        config: {
          access: access.custom(
            "Needs `deployment:write` in the workspace, or `interface:write` or `doc:write` alone, which deploys only drafts of those kinds.",
          ),
        },
        schema: {
          summary: "Deploy the drafts",
          description:
            "Composes the drafts with the workspace's bundle into a new bundle and deploys " +
            "it as the next version, atomically. The drafts it carried are cleared. Deploying a draft with code in " +
            "it also needs `code:write`. Needs `deployment:write`. `interface:write` is enough " +
            "to deploy interfaces and the apps that serve them, named in `paths`: with it alone " +
            "nothing else is deployed, and a deploy of everything is refused.",
          tags: ["authoring"],
          params: WorkspaceParams,
          body: Type.Object({
            paths: Paths,
            message: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
          }),
          response: {
            201: Type.Object({
              id: Id,
              bundleId: Id,
              bundleVersion: Type.Integer(),
              applied: Type.Array(Type.String()),
              summary: Summary,
            }),
          },
        },
      },
      async ({ ctx, params, body }, reply) => {
        const { workspace, full, held } = await enter(ctx, params, "deployment:write");
        if (!full) {
          // Without paths a deploy carries every draft, and so other people's code.
          if (!body.paths?.length) {
            throw new HttpError(
              403,
              "forbidden",
              "Say which interfaces or pages to deploy. Deploying every draft needs the deployment:write permission.",
            );
          }
          for (const path of body.paths) {
            if ((await screenAt(workspace, path, held)) === true) continue;
            throw forbidden("deployment:write");
          }
        }
        let pending = db
          .selectFrom("resource_draft")
          .select(["kind", "path", "body", "deleted"])
          .where("workspace_id", "=", workspace.id);
        if (body.paths) pending = pending.where("path", "in", body.paths);
        const drafts = await pending.execute();
        if (drafts.some((draft) => isCodeKind(draft.kind, draft.body))) {
          await mayWriteCode(ctx, workspace);
        }
        await requireStanding(kernel, ctx, workspace, drafts, { deploying: true });
        // An extract's columns are read by a worker, before the deploy's transaction (decision 0018).
        await describeExtracts(
          kernel,
          { tenantId: workspace.tenantId, workspaceId: workspace.id },
          drafts.filter((draft) => !draft.deleted),
        );
        const result = await ctx.mutate((trx, audit) =>
          deployDrafts(kernel, trx, audit, workspace, ctx.principal, {
            paths: body.paths,
            message: body.message,
          }),
        );
        // The branch the workspace follows, if any, no longer has what the workspace runs.
        await markAhead(db, workspace.id);
        return reply.code(201).send({
          id: result.deployment.id,
          bundleId: result.bundle.id,
          bundleVersion: result.bundle.version,
          applied: result.applied,
          summary: result.summary,
        });
      },
    );

    /**
     * What testing a flow from one of its steps keeps from an earlier run: the
     * trigger and input, and the steps before that one. Refused when one of them is
     * drawn differently in what will run.
     */
    const testFromPlan = async (
      workspaceId: string,
      flowPath: string,
      testFrom: { flowRunId: string; node: string },
      composed: {
        manifests: { kind: string; path: string; body: Record<string, unknown> }[];
      } | null,
      bundleId: string | undefined,
    ) => {
      const earlier = await db
        .selectFrom("flow_run")
        .innerJoin("bundle", "bundle.id", "flow_run.bundle_id")
        .select([
          "flow_run.id",
          "flow_run.flow_path",
          "flow_run.trigger_node",
          "flow_run.input",
          "flow_run.input_ref",
          "flow_run.trigger_detail",
          "bundle.id as bundle_id",
          "bundle.storage_key",
        ])
        .where("flow_run.id", "=", testFrom.flowRunId)
        .where("flow_run.workspace_id", "=", workspaceId)
        .executeTakeFirst();
      if (!earlier || earlier.flow_path !== flowPath) throw notFound("The flow run to test from");
      const ranOn = (
        await bundleManifest(
          kernel,
          { id: earlier.bundle_id, storage_key: earlier.storage_key },
          "flow",
          flowPath,
        )
      )?.body as unknown as FlowBody | undefined;
      const now = composed
        ? (composed.manifests.find((one) => one.kind === "flow" && one.path === flowPath)
            ?.body as unknown as FlowBody | undefined)
        : bundleId
          ? await (async () => {
              const row = await db
                .selectFrom("bundle")
                .select(["id", "storage_key"])
                .where("id", "=", bundleId)
                .executeTakeFirst();
              return row
                ? ((await bundleManifest(kernel, row, "flow", flowPath))?.body as unknown as
                    | FlowBody
                    | undefined)
                : undefined;
            })()
          : undefined;
      if (!ranOn || !now) throw notFound(`The flow ${flowPath}`);
      if (!now.nodes[testFrom.node]) throw badRequest(`The flow has no step ${testFrom.node}.`);
      const steps = await db
        .selectFrom("step_run")
        .select(["node_id", "item_key", "status", "handled"])
        .where("flow_run_id", "=", earlier.id)
        .execute();
      const kept = keptNodes(ranOn, steps, earlier.trigger_node);
      for (const node of downstreamOf(now, testFrom.node)) kept.delete(node);
      const same = (one: unknown, other: unknown) =>
        JSON.stringify(sorted(one)) === JSON.stringify(sorted(other));
      const changed = [...kept].filter(
        (node) =>
          !same(ranOn.nodes[node], now.nodes[node]) ||
          !same(
            ranOn.edges.filter((edge) => edge.to === node),
            now.edges.filter((edge) => edge.to === node),
          ),
      );
      if (changed.length > 0) {
        throw new HttpError(
          409,
          "conflict",
          `Steps before ${testFrom.node} changed since that run (${changed.join(", ")}). Test the whole flow.`,
        );
      }
      return {
        flowRunId: earlier.id,
        triggerNode: earlier.trigger_node,
        input: await valueToStartFrom(
          kernel,
          earlier.input,
          earlier.input_ref,
          "The input of that run is not in the file storage any more. Test the whole flow with a new input.",
        ),
        // The same input, so the same sample, when the earlier run was started with one.
        sample: (earlier.trigger_detail as { sample?: unknown } | null)?.sample,
      };
    };

    app.post(
      `${base}/test-runs`,
      {
        config: { access: access.workspace("run:write") },
        schema: {
          summary: "Run a script or a flow as its draft has it",
          description:
            "Builds a bundle with the draft and the drafts it names in it (every draft with " +
            "`withAllDrafts`), deploys nothing, and starts one " +
            "run of the script, or of the flow from its manual trigger, from that bundle. Read " +
            "the run as any other. A script needs `code:write`; a flow needs `flow_run:write`, " +
            "and `code:write` too while code is among the drafts, since the flow may run it. " +
            "With no draft to try, what is deployed runs. The run is marked a test " +
            "(`trigger.draft`) only in a dev workspace, and when it runs a draft or a local " +
            "build, or was started by someone with `resource:write`; any other is an ordinary run. " +
            "Outside a dev workspace, a flow's test run starts only at its manual trigger.",
          tags: ["authoring"],
          params: WorkspaceParams,
          body: Type.Object({
            script: Type.Optional(Type.String({ pattern: PATH_PATTERN, maxLength: 255 })),
            flow: Type.Optional(Type.String({ pattern: PATH_PATTERN, maxLength: 255 })),
            input: Type.Optional(Type.Unknown()),
            bundleId: Type.Optional(
              Type.String({
                format: "uuid",
                description:
                  "A bundle uploaded to this workspace with `preview`, such as a local build " +
                  "(`volvel run --remote`): run from it as it is, in a dev workspace only.",
              }),
            ),
            triggerNode: Type.Optional(
              Type.String({
                maxLength: 100,
                description:
                  "For a flow: the trigger to start it from, of any kind, with `input` as what " +
                  "that trigger would receive. Default: its manual trigger.",
              }),
            ),
            sample: Type.Optional(
              Type.String({
                format: "uuid",
                description:
                  "For a flow: the sample (`flow-samples`) that `input` was taken from. It is " +
                  "kept with the run as `trigger.sample`, so the run is said to be that sample's.",
              }),
            ),
            withAllDrafts: Type.Optional(
              Type.Boolean({
                description:
                  "Build with every draft of the workspace, as a deploy of all would, so that " +
                  "any draft that does not build refuses the test. Default: the draft being " +
                  "tested and the drafts it names.",
              }),
            ),
            testFrom: Type.Optional(
              Type.Object(
                { flowRunId: Id, node: Type.String({ maxLength: 100 }) },
                {
                  description:
                    "For a flow: start at this node, keeping what the earlier flow run did " +
                    "before it, with that run's input. Refused when a step it keeps is different " +
                    "in the draft.",
                },
              ),
            ),
          }),
          response: {
            201: Type.Object({
              runId: Id,
              bundleId: Id,
              kind: Type.Union([Type.Literal("script"), Type.Literal("flow")]),
            }),
          },
        },
      },
      async ({ ctx, body }, reply) => {
        const workspace = ctx.workspace as WorkspaceRef;
        if ((body.script === undefined) === (body.flow === undefined)) {
          throw badRequest("Give either a script or a flow to run.");
        }
        const kind = body.flow !== undefined ? ("flow" as const) : ("script" as const);
        const path = (body.flow ?? body.script) as string;
        const dev =
          (
            await db
              .selectFrom("workspace")
              .select("type")
              .where("id", "=", workspace.id)
              .executeTakeFirstOrThrow()
          ).type === "dev";
        if (body.bundleId !== undefined) {
          // Code from a developer's machine, not yet reviewed: tried in a dev workspace only.
          if (!dev) {
            throw new HttpError(
              409,
              "production_workspace",
              "A local build is tried in a dev workspace. Production runs what was promoted to it.",
            );
          }
          const uploaded = await db
            .selectFrom("bundle")
            .select("id")
            .where("id", "=", body.bundleId)
            .where("workspace_id", "=", workspace.id)
            .executeTakeFirst();
          if (!uploaded) throw notFound("The bundle");
          await mayWriteCode(ctx, workspace);
        }
        // Its own draft and those it names; with none of its own, what is deployed.
        const used = body.withAllDrafts ? undefined : await draftsUsedBy(db, workspace, path);
        if (kind === "flow") {
          await ctx.authorize("flow_run:write", {
            tenantId: workspace.tenantId,
            workspaceId: workspace.id,
          });
          if (body.bundleId === undefined) {
            let query = db
              .selectFrom("resource_draft")
              .select("path")
              .where("workspace_id", "=", workspace.id)
              .where("kind", "in", ["script", "connector", "trigger_source"])
              .where("deleted", "=", false);
            if (used) query = query.where("path", "in", used.length > 0 ? used : [""]);
            const code = await query.executeTakeFirst();
            if (code) await mayWriteCode(ctx, workspace);
          }
        } else if (body.bundleId === undefined) {
          await mayWriteCode(ctx, workspace);
        }
        // The drafts, made into a bundle; or the bundle given, as it is. With no drafts at all,
        // what is deployed is what runs.
        let composed: Awaited<ReturnType<typeof composeDrafts>>["bundle"] | null = null;
        let activeId: string | undefined;
        if (body.bundleId === undefined) {
          try {
            if (used && used.length === 0) {
              throw new HttpError(409, "nothing_to_deploy", "There are no drafts to deploy.");
            }
            composed = (await composeDrafts(kernel, db, workspace, used)).bundle;
          } catch (error) {
            if (!(error instanceof HttpError) || error.problemCode !== "nothing_to_deploy")
              throw error;
            activeId =
              (
                await db
                  .selectFrom("workspace")
                  .select("active_bundle_id")
                  .where("id", "=", workspace.id)
                  .executeTakeFirst()
              )?.active_bundle_id ?? undefined;
            if (!activeId) throw error;
          }
        }
        // Testing from a step: what came before it is kept from an earlier run, so it must
        // be the same in what runs now.
        const from =
          kind === "flow" && body.testFrom
            ? await testFromPlan(
                workspace.id,
                path,
                body.testFrom,
                composed,
                body.bundleId ?? activeId,
              )
            : undefined;
        // Outside a dev workspace a test run starts where a run started by hand does: at the
        // flow's manual trigger. Another trigger's input is what its own senders give.
        const startAt = from?.triggerNode ?? body.triggerNode;
        if (!dev && kind === "flow" && startAt !== undefined) {
          const ranFrom = activeId
            ? await db
                .selectFrom("bundle")
                .select(["id", "storage_key"])
                .where("id", "=", activeId)
                .executeTakeFirst()
            : undefined;
          const flowBody = (composed
            ? composed.manifests.find((one) => one.kind === "flow" && one.path === path)
            : ranFrom
              ? await bundleManifest(kernel, ranFrom, "flow", path)
              : undefined
          )?.body as unknown as FlowBody | undefined;
          const node = flowBody?.nodes[startAt] as
            | { type?: string; trigger?: { type?: string } }
            | undefined;
          if (node?.type !== "trigger" || node.trigger?.type !== "manual") {
            throw new HttpError(
              409,
              "production_workspace",
              "Outside a dev workspace, a test run starts at the flow's manual trigger, as a run started by hand does.",
            );
          }
        }
        // A test run refuses the definite type errors of the flow run and of the drafts in the
        // bundle, and of no other flow.
        const enforced = new Set<string>([path]);
        if (composed) {
          for (const one of used ??
            (
              await db
                .selectFrom("resource_draft")
                .select("path")
                .where("workspace_id", "=", workspace.id)
                .where("deleted", "=", false)
                .execute()
            ).map((row) => row.path))
            enforced.add(one);
        }
        // A test of what is deployed, with no draft to try, is a test run only for someone who
        // could have drafted the change (and so decide its approvals as themselves anyway).
        const mayDraft =
          dev &&
          (await ctx.allowed("resource:write", {
            tenantId: workspace.tenantId,
            workspaceId: workspace.id,
          }));
        const result = await ctx.mutate(async (trx, audit) => {
          const stored = composed
            ? (
                await storeBundle(
                  kernel,
                  trx,
                  audit,
                  workspace,
                  ctx.principal,
                  composed,
                  "preview",
                  enforced,
                )
              ).bundle
            : await trx
                .selectFrom("bundle")
                .select(["id", "origin"])
                .where("id", "=", (body.bundleId ?? activeId) as string)
                .where("workspace_id", "=", workspace.id)
                .executeTakeFirstOrThrow();
          const bundleId = stored.id;
          // A test run of a draft, or of a local build, in a dev workspace: its approvals may be
          // decided by the person who started it. A run of what is deployed is an ordinary run.
          const draft = dev && (stored.origin === "preview" || mayDraft);
          const sample = from ? from.sample : body.sample;
          const detail = {
            ...(draft ? { draft: true } : {}),
            ...(body.bundleId !== undefined ? { local: true } : {}),
            ...(kind === "flow" && typeof sample === "string" ? { sample } : {}),
          };
          const startedBy = { type: ctx.principal.type, id: ctx.principal.id };
          if (kind === "flow") {
            const started = await startFlowRun(kernel, trx, {
              tenantId: workspace.tenantId,
              workspaceId: workspace.id,
              flow: path,
              triggerNode: from?.triggerNode ?? body.triggerNode,
              input: from ? from.input : (body.input ?? {}),
              trigger: {
                type: "manual",
                detail: from ? { ...detail, testFrom: body.testFrom } : detail,
              },
              startedBy,
              bundleId,
              ...(from
                ? { retryOf: from.flowRunId, seed: true, rerunFrom: body.testFrom?.node }
                : {}),
            });
            await audit({
              action: "flow_run.started",
              targetType: "flow_run",
              targetId: started.flowRun.id,
              tenantId: workspace.tenantId,
              workspaceId: workspace.id,
              details: { flow: path, ...detail, bundleId },
            });
            return { runId: started.flowRun.id, bundleId, kind };
          }
          const started = await startRun(kernel, trx, {
            tenantId: workspace.tenantId,
            workspaceId: workspace.id,
            script: path,
            input: body.input ?? {},
            trigger: { type: "manual", detail },
            startedBy,
            bundleId,
          });
          await audit({
            action: "run.started",
            targetType: "run",
            targetId: started.run.id,
            tenantId: workspace.tenantId,
            workspaceId: workspace.id,
            details: { script: path, ...detail, bundleId },
          });
          return { runId: started.run.id, bundleId, kind };
        });
        if (result.kind === "flow") kickFlow(kernel, result.runId);
        return reply.code(201).send(result);
      },
    );
  };
}

/** A value with object keys in order, so two equal values compare equal as text. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, inner]) => [key, sorted(inner)]),
    );
  }
  return value;
}
