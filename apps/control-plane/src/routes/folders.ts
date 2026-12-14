import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { PATH_PATTERN } from "@volvel/manifest";
import { Type } from "typebox";
import { fitsHeld } from "../kernel/drafts.js";
import { badRequest, notFound } from "../kernel/errors.js";
import { planFolderMove } from "../kernel/folder-move.js";
import {
  buildFolderTree,
  type FolderEntry,
  type FolderTree,
  folderOf,
  folderRows,
  foldersHolding,
  READ_PERMISSION,
  readPermissionOf,
  type TreeDraft,
  type TreeResource,
  type TreeVisibility,
} from "../kernel/folders.js";
import { access, findWorkspace, type RequestContext, type WorkspaceRef } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { folderMovedTo } from "../kernel/resolve.js";
import { Id, WorkspaceParams } from "./shared.js";

/** What decision 0031 says a folder is, for each route's description. */
const WHAT_A_FOLDER_IS =
  "A folder is a part of a path: the resource `inventory/reorder` is in the folder `inventory`. " +
  "There is one tree for the workspace, across kinds, and a folder is there because something is " +
  "in it. The top of the workspace is not a folder. A folder's optional `folder.yaml` (the " +
  "resource `<folder>/folder`) gives it a title, a description, an icon and an order. The file " +
  "names the folder, and it is not an item in it. Volvel's own nodes under `core/` are not in the tree.";

const ACCESS =
  "Needs a permission to read some kind of resource in the workspace, such as `resource:read`, " +
  "`doc:read` or `table:read`, or a binding to one resource. It shows only what the caller can read.";

const KindCount = Type.Object({
  here: Type.Integer({ description: "Deployed, directly in the folder." }),
  total: Type.Integer({ description: "Deployed, in the folder and every folder under it." }),
  draftsHere: Type.Integer({
    description: "Drafts directly in the folder: what a deploy would change there.",
  }),
  draftsTotal: Type.Integer({ description: "Drafts in the folder and every folder under it." }),
});
const Kinds = Type.Record(Type.String(), KindCount, {
  description:
    "How much of each kind it holds, by kind. Only what the caller can read is counted. With " +
    "`drafts`, `here` and `total` count what there will be once the drafts are deployed.",
});

const Folder = Type.Object({
  path: Type.String({ description: "The folder's path. It is its identity." }),
  name: Type.String({ description: "The last part of its path." }),
  parent: Type.String({ description: 'The folder it is in. `""` at the top of the workspace.' }),
  title: Type.Union([Type.String(), Type.Null()], {
    description: "The title its `folder.yaml` gives it. Null when it has no file, or no title.",
  }),
  description: Type.Union([Type.String(), Type.Null()]),
  icon: Type.Union([Type.String(), Type.Null()]),
  order: Type.Union([Type.Array(Type.String()), Type.Null()], {
    description:
      "The names its file puts first, in order: a sub-folder by its name, an item by the last part of its path. What the list leaves out comes after it, by title, then by name.",
  }),
  key: Type.Union([Type.String(), Type.Null()], {
    description: "Its folder file's key. Null when it has no file.",
  }),
  keptIn: Type.Union([Type.Literal("repository"), Type.Literal("console"), Type.Null()], {
    description: "Where its folder file is kept. Null when it has no file.",
  }),
  draft: Type.Boolean({ description: "Whether a draft changes its folder file." }),
  empty: Type.Optional(
    Type.Literal(true, {
      description:
        "Only with `drafts`: nothing is in it but its drafted `folder.yaml` (New folder). A deploy refuses such a file until something is in the folder.",
    }),
  ),
  kinds: Kinds,
});

const Item = Type.Object({
  kind: Type.String(),
  path: Type.String(),
  key: Type.String({ description: "Its identity, which a rename does not change." }),
  title: Type.Union([Type.String(), Type.Null()]),
  ownership: Type.Union([Type.Literal("code"), Type.Literal("ui")]),
  draft: Type.Union(
    [
      Type.Literal("create"),
      Type.Literal("update"),
      Type.Literal("delete"),
      Type.Literal("take_over"),
      Type.Literal("rename"),
      Type.Null(),
    ],
    { description: "What deploying its draft does, as the draft list says. Null with no draft." },
  ),
});

const TreeQuery = Type.Object({
  kind: Type.Optional(
    Type.String({
      pattern: "^[a-z_]+(,[a-z_]+)*$",
      description:
        "Only the folders that hold one of these kinds at any depth, and their parents: `script` or `script,flow`.",
    }),
  ),
  drafts: Type.Optional(
    Type.Boolean({
      description:
        "As the tree will be once the workspace's drafts are deployed, as `…/models/graph?drafts` is.",
    }),
  ),
});

const FolderParams = Type.Object({ t: Id, w: Id, "*": Type.String() });

const OneQuery = Type.Object({
  ...TreeQuery.properties,
  deep: Type.Optional(
    Type.Boolean({
      description:
        "The items in the folder and in every folder under it, not only those directly in it: what a search of the folder looks through. Each item's path says its folder.",
    }),
  ),
});

const Place = Type.Object({
  where: Type.String({
    description: "A JSON pointer into its body, `SQL line 3, column 8`, or `a link`.",
  }),
  from: Type.String(),
  to: Type.String(),
});
const Ownership = Type.Union([Type.Literal("ui"), Type.Literal("code")], {
  description: "`code` when the repository defines it: its draft keeps it the repository's.",
});
const MoveReview = Type.Object(
  {
    from: Type.String(),
    to: Type.String(),
    moves: Type.Array(
      Type.Object({
        kind: Type.String(),
        key: Type.String(),
        path: Type.String(),
        to: Type.String(),
        title: Type.Union([Type.String(), Type.Null()]),
        ownership: Ownership,
        file: Type.Union([Type.String(), Type.Null()], {
          description: "The repository's file that defines it.",
        }),
        places: Type.Array(Place, { description: "What in it names a moved path." }),
      }),
      { description: "Each resource that moves, deployed or drafted, folder files included." },
    ),
    kinds: Type.Record(Type.String(), Type.Integer(), {
      description: "How many of each kind move.",
    }),
    rewrites: Type.Array(
      Type.Object({
        kind: Type.String(),
        path: Type.String(),
        title: Type.Union([Type.String(), Type.Null()]),
        ownership: Ownership,
        file: Type.Union([Type.String(), Type.Null()]),
        places: Type.Array(Place),
      }),
      { description: "Each resource outside the folder that names a moved path, and where." },
    ),
    code: Type.Array(
      Type.Object({
        kind: Type.String(),
        path: Type.String(),
        to: Type.String(),
        key: Type.String(),
        file: Type.Union([Type.String(), Type.Null()]),
        code: Type.Boolean({
          description: "Defined in TypeScript, which says its path. Otherwise a YAML file.",
        }),
        moveTo: Type.Union([Type.String(), Type.Null()], {
          description: "For a YAML file: where it goes, so its name says the new path.",
        }),
        write: Type.String({
          description: 'What to write: `path: "stock/check", key: "inventory/check"`.',
        }),
      }),
      { description: "For each resource of the repository that moves: what to change there." },
    ),
    lines: Type.Array(
      Type.Object({
        file: Type.String(),
        line: Type.Integer(),
        text: Type.String(),
        from: Type.String(),
        to: Type.String(),
      }),
      {
        description:
          "Lines of TypeScript, the repository's and the console's, that say a moved path. The move cannot change them; they reach the resource by its old path while that answers (90 days).",
      },
    ),
    moreLines: Type.Integer({ description: "How many lines there are beyond those listed." }),
    beside: Type.Array(
      Type.Object({
        kind: Type.String(),
        path: Type.String(),
        title: Type.Union([Type.String(), Type.Null()]),
      }),
      { description: "What is at the folder's own path: beside it, not in it. It stays." },
    ),
    blocked: Type.Array(
      Type.Object({ path: Type.String(), kind: Type.String(), reason: Type.String() }),
      { description: "What stops the move: each draft or resource in the way." },
    ),
    changes: Type.Integer({ description: "How many drafts the move saves." }),
    limit: Type.Integer({ description: "The most one move saves." }),
    problem: Type.Union([Type.String(), Type.Null()], {
      description: "Why the move cannot be made. Null when it can.",
    }),
  },
  { description: "What moving the folder does, before anything is saved." },
);
const pathPattern = new RegExp(PATH_PATTERN);

const kindsOf = (query: { kind?: string | undefined }) =>
  query.kind ? query.kind.split(",").filter((one) => one !== "") : [];

/**
 * What the caller may see in a workspace: a deployed resource whose kind they read there, or
 * that they are bound to alone; and a draft whose kind they read, when they may see drafts
 * (`resource:read`, or `interface:read` or `doc:read` for those kinds, as `GET …/drafts`).
 * Refuses, as every other route does, someone who may read nothing there.
 */
async function visibilityFor(
  ctx: RequestContext,
  workspace: WorkspaceRef,
  rows: { resources: TreeResource[]; drafts: TreeDraft[] },
): Promise<TreeVisibility> {
  const at = { tenantId: workspace.tenantId, workspaceId: workspace.id };
  const known = new Map<string, Promise<boolean>>();
  const may = (permission: string) => {
    let answer = known.get(permission);
    if (!answer) {
      answer = ctx.allowed(permission, at);
      known.set(permission, answer);
    }
    return answer;
  };
  const full = await may("resource:read");
  const readable = new Map<string, boolean>();
  const kinds = new Set([
    ...rows.resources.map((row) => row.kind),
    ...rows.drafts.map((row) => row.kind),
  ]);
  for (const kind of kinds) {
    readable.set(kind, (await may(readPermissionOf(kind))) || (kind === "interface" && full));
  }
  // Someone bound to a resource alone may still read it: asked once for each kind, not each row.
  const bound = new Set<string>();
  const byKind = new Map<string, TreeResource[]>();
  for (const row of rows.resources) {
    if (readable.get(row.kind)) continue;
    let list = byKind.get(row.kind);
    if (!list) {
      list = [];
      byKind.set(row.kind, list);
    }
    list.push(row);
  }
  for (const [kind, list] of byKind) {
    const answers = await ctx.allowedMany(
      readPermissionOf(kind),
      list.map((row) => ({ ...at, resourceId: row.id })),
    );
    list.forEach((row, index) => {
      if (answers[index]) bound.add(row.id);
    });
  }
  const held = full
    ? { interface: true, doc: true }
    : { interface: await may("interface:read"), doc: await may("doc:read") };
  const anything =
    full ||
    bound.size > 0 ||
    [...readable.values()].some(Boolean) ||
    (await Promise.all([...new Set(Object.values(READ_PERMISSION))].map(may))).some(Boolean);
  // The words and the status every other route uses for someone who may read nothing here.
  if (!anything) await ctx.authorize("resource:read", at);
  // A folder's file is documentation's when its folder holds pages (#762), as `fitsHeldAt` says
  // for drafts: someone who reads documentation alone reads the file of a folder of pages.
  const docFolders = new Set<string>();
  if (!full && held.doc) {
    const pages = [
      ...rows.resources.filter((row) => row.kind === "doc").map((row) => row.path),
      ...rows.drafts.filter((row) => row.kind === "doc" && !row.deleted).map((row) => row.path),
    ];
    for (const page of pages) {
      const parts = page.split("/");
      for (let end = 1; end < parts.length; end += 1) docFolders.add(parts.slice(0, end).join("/"));
    }
  }
  const docsFile = (row: { kind: string; path: string }) =>
    row.kind === "folder" && docFolders.has(folderOf(row.path));
  return {
    resource: (row) => readable.get(row.kind) === true || bound.has(row.id) || docsFile(row),
    draft: (row) =>
      (readable.get(row.kind) === true &&
        (full || (row.kind !== "folder" && fitsHeld(held, row.kind, row.body, row.path)))) ||
      docsFile(row),
  };
}

const counted = (tree: FolderTree, kinds: string[]) =>
  kinds.length === 0 ? tree.folders : foldersHolding(tree.folders, kinds);

/**
 * A workspace's folders (#761, decision 0031): the tree, and one folder with what is in it. One
 * answer that the folder page, the kind screens, search, the palette, the breadcrumbs and the
 * assistant all read.
 */
export function folderRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const { db } = kernel;

    const treeOf = async (
      ctx: RequestContext,
      params: { t: string; w: string },
      drafts: boolean,
    ) => {
      const workspace = await findWorkspace(kernel, params.t, params.w);
      ctx.workspace = workspace;
      const rows = await folderRows(db, workspace.id);
      const visible = await visibilityFor(ctx, workspace, rows);
      return buildFolderTree(rows.resources, rows.drafts, { drafts, visible });
    };

    app.get(
      "/tenants/:t/workspaces/:w/folders",
      {
        config: { access: access.custom(ACCESS) },
        schema: {
          summary: "The workspace's folders",
          description:
            `${WHAT_A_FOLDER_IS} ` +
            "This is the whole tree: each folder with what its file says and how much of each kind " +
            "is in it and under it, deployed and in drafts. A folder comes before the folders in " +
            "it, in its parent's order. A folder that holds nothing the caller can read is left out. " +
            "With `drafts`, a drafted folder file with nothing in its folder yet is in the tree, `empty`.",
          tags: ["resources"],
          params: WorkspaceParams,
          querystring: TreeQuery,
          response: {
            200: Type.Object(
              {
                items: Type.Array(Folder),
                top: Type.Object(
                  { kinds: Kinds },
                  {
                    description: "The top of the workspace: what is at it, and in the whole tree.",
                  },
                ),
              },
              {
                description: "Every folder there is. The list has no cursor.",
              },
            ),
          },
        },
      },
      async ({ ctx, params, query }) => {
        const tree = await treeOf(ctx, params, query.drafts === true);
        return { items: counted(tree, kindsOf(query)), top: { kinds: tree.top } };
      },
    );

    app.get(
      "/tenants/:t/workspaces/:w/move-effects/*",
      {
        config: { access: access.workspace("resource:read") },
        schema: {
          summary: "What moving or renaming a folder would do",
          description:
            `${WHAT_A_FOLDER_IS} ` +
            "Moving a folder moves every resource in it, of every kind, each keeping its key, in " +
            "one batch of drafts (`POST …/drafts/batch` with `move`). This says, before anything " +
            "is saved: what moves, what outside the folder names a moved path and is rewritten, " +
            "what the repository is to change for each resource it defines, the lines of " +
            "TypeScript that say a moved path, what is beside the folder and stays, and what is in " +
            "the way. Changes nothing.",
          tags: ["resources"],
          params: FolderParams,
          querystring: Type.Object({
            to: Type.String({ maxLength: 255, description: "The path the folder is to have." }),
          }),
          response: { 200: MoveReview },
        },
      },
      async ({ ctx, params, query }) => {
        const workspace = await findWorkspace(kernel, params.t, params.w);
        ctx.workspace = workspace;
        let from = params["*"];
        while (from.endsWith("/")) from = from.slice(0, -1);
        return planFolderMove(kernel, db, workspace, from, query.to.trim());
      },
    );

    app.get(
      "/tenants/:t/workspaces/:w/folders/*",
      {
        config: { access: access.custom(ACCESS) },
        schema: {
          summary: "One folder, by path",
          description:
            `${WHAT_A_FOLDER_IS} ` +
            "This is one folder: what its file says, the folders above it from the top, its " +
            "sub-folders, and its items in its order, each with whether a draft changes it. A " +
            "folder that is not there is a 404 that names it. A folder that was moved answers as " +
            "the folder it is now, while the old paths of what moved with it answer (90 days), " +
            "with the headers a renamed resource's old path gives. An empty path (`…/folders/`) " +
            "answers the top of the workspace in the same shape: it has no file, its folders are " +
            "the ones at the top, and its items are the resources in no folder.",
          tags: ["resources"],
          params: FolderParams,
          querystring: OneQuery,
          response: {
            200: Type.Object(
              {
                ...Folder.properties,
                parents: Type.Array(
                  Type.Object({
                    path: Type.String(),
                    title: Type.Union([Type.String(), Type.Null()]),
                  }),
                  { description: "The folders it is in, from the top." },
                ),
                folders: Type.Array(Folder, { description: "Its sub-folders, in its order." }),
                items: Type.Array(Item, {
                  description:
                    "What is directly in it, in its order, or with `deep` what is under it at any depth. Its own file is not one.",
                }),
              },
              {
                description:
                  "The folder, with everything directly in it. The list of items has no cursor.",
              },
            ),
          },
        },
      },
      async ({ ctx, params, query }) => {
        let path = params["*"];
        // A trailing slash, as an address may have it, is not part of the folder's path.
        while (path.endsWith("/")) path = path.slice(0, -1);
        if (path !== "" && (!pathPattern.test(path) || path.length > 255)) {
          throw badRequest("The folder path is not valid.");
        }
        const tree = await treeOf(ctx, params, query.drafts === true);
        const kinds = kindsOf(query);
        const shown = counted(tree, kinds);
        const itemsOf = (folder: string) => {
          const lists = query.deep
            ? [...tree.items]
                .filter(([at]) => folder === "" || at === folder || at.startsWith(`${folder}/`))
                // Each folder's items stay together, in the order of the tree: the folder's own first.
                .sort(([a], [b]) => (a === folder ? -1 : b === folder ? 1 : a < b ? -1 : 1))
                .map(([, list]) => list)
            : [tree.items.get(folder) ?? []];
          return lists
            .flat()
            .filter((item) => kinds.length === 0 || kinds.includes(item.kind))
            .map((item) => ({ ...item, ownership: item.ownership as "code" | "ui" }));
        };
        if (path === "") {
          // The top of the workspace: not a folder, so it has no file, no title and no order.
          return {
            path: "",
            name: "",
            parent: "",
            title: null,
            description: null,
            icon: null,
            order: null,
            key: null,
            keptIn: null,
            draft: false,
            kinds: tree.top,
            parents: [],
            folders: shown.filter((one) => one.parent === ""),
            items: itemsOf(""),
          };
        }
        const byPath = new Map(shown.map((folder) => [folder.path, folder]));
        let folder = byPath.get(path);
        if (!folder) {
          const moved = await folderMovedTo(db, params.w, path);
          const now = moved ? byPath.get(moved.now) : undefined;
          if (!moved || !now) throw notFound(`The folder ${path}`);
          ctx.moved = moved;
          folder = now;
        }
        const found = folder as FolderEntry;
        const parents = [];
        for (let at = found.parent; at !== ""; at = byPath.get(at)?.parent ?? "") {
          const parent = byPath.get(at);
          if (!parent) break;
          parents.unshift({ path: parent.path, title: parent.title });
        }
        return {
          ...found,
          parents,
          folders: shown.filter((one) => one.parent === found.path),
          items: itemsOf(found.path),
        };
      },
    );
  };
}
