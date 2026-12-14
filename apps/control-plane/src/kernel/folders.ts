/**
 * A workspace's folders (decision 0031, sections 1 and 10): one tree across kinds, with what each
 * folder's `folder.yaml` says and how much of each kind is in it. The folder page, the kind
 * screens, search, the palette, the breadcrumbs and the assistant read this one answer, so the
 * tree is worked out in one place (#761, POLISH-002).
 *
 * A folder is every path that a resource's path starts with: `inventory/reorder` is in the folder
 * `inventory`. A folder is there because something is in it. The top of the workspace is not a
 * folder. A folder's file is the resource `<folder>/folder` (kind `folder`, or `pipeline` at the
 * folder's own path when it was deployed before 0.13); it names the folder and is not an item in
 * it. The platform's `core/` nodes are not in the tree.
 */
import {
  asFolderFile,
  type BundleManifest,
  FOLDER_KIND,
  folderOfFilePath,
  PIPELINE_KIND,
} from "@volvel/manifest";
import type { Db, Trx } from "./audit.js";
import { keepsRepository } from "./repository-draft.js";
import { keptInOf } from "./resources.js";

/** What each kind of resource is read with: the permission its own list asks for. */
export const READ_PERMISSION: Record<string, string> = {
  script: "script:read",
  flow: "flow:read",
  app: "app:read",
  interface: "interface:read",
  table: "table:read",
  trigger: "trigger:read",
  schedule: "trigger:read",
  connection: "connection:read",
  event: "event:read",
  doc: "doc:read",
  variable: "variable:read",
  // Saved queries are listed with `resource:read`, as `GET .../queries` does.
  query: "resource:read",
  data_source: "data_source:read",
  // A model, and the derived table it builds, read as the model graph is (#485).
  model: "resource:read",
  // A folder's file (decision 0031), read as the resources in the folder are.
  folder: "resource:read",
  // A pipeline's file deployed before 0.13, until the next deploy makes it a folder's file.
  pipeline: "resource:read",
};

/** The permission a kind is read with. A kind not listed is read as every resource is. */
export const readPermissionOf = (kind: string): string => READ_PERMISSION[kind] ?? "resource:read";

/** Whether a kind is a folder's own file, which names a folder and is not an item in it. */
const isFolderFile = (kind: string) => kind === FOLDER_KIND || kind === PIPELINE_KIND;

/** Not in the tree: the platform's own nodes (decision 0031, section 1). */
const outsideTree = (path: string) => path.startsWith("core/");

/** The folder a path is in: `inventory` for `inventory/reorder`, `""` at the top. */
export const folderOf = (path: string): string => {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
};

/** The last part of a path: its name in its folder. */
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** What deploying a draft does to its resource, as the draft summaries say it. */
export type DraftChange = "create" | "update" | "delete" | "take_over" | "rename";

export const changeOf = (
  draft: { path: string; deleted: boolean; body?: unknown },
  deployed: { path: string; ownership: string } | undefined,
): DraftChange =>
  draft.deleted
    ? "delete"
    : deployed?.ownership === "code" && !keepsRepository(draft.body)
      ? "take_over"
      : deployed && deployed.path !== draft.path
        ? "rename"
        : deployed
          ? "update"
          : "create";

/** A deployed resource, as the tree reads it. */
export interface TreeResource {
  id: string;
  kind: string;
  path: string;
  key: string;
  title: string | null;
  ownership: string;
  meta: unknown;
  /** Read only for a folder's file. */
  body?: unknown;
}

/** A draft, as the tree reads it. */
export interface TreeDraft {
  key: string;
  path: string;
  kind: string;
  title: string | null;
  deleted: boolean;
  body: unknown;
}

/** What a caller may see. Decided by the route, from the caller's permissions. */
export interface TreeVisibility {
  resource(row: TreeResource): boolean;
  draft(row: TreeDraft): boolean;
}

/** How much of one kind a folder holds. */
export interface KindCount {
  /** Directly in the folder. */
  here: number;
  /** In the folder and every folder under it. */
  total: number;
  /** Drafts of the kind directly in the folder: what a deploy would change there. */
  draftsHere: number;
  /** Drafts of the kind in the folder and every folder under it. */
  draftsTotal: number;
}

export interface FolderEntry {
  path: string;
  /** The last part of its path. */
  name: string;
  /** The folder it is in, `""` at the top. */
  parent: string;
  title: string | null;
  description: string | null;
  icon: string | null;
  order: string[] | null;
  /** Its folder file's key. Null when it has no file. */
  key: string | null;
  keptIn: "console" | "repository" | null;
  /** Whether a draft changes its folder file. */
  draft: boolean;
  /** Only with drafts: a folder whose drafted file is all that is in it. */
  empty?: true;
  kinds: Record<string, KindCount>;
}

export interface FolderItem {
  kind: string;
  path: string;
  key: string;
  title: string | null;
  ownership: string;
  /** What a draft of it does once deployed. Null when no draft changes it. */
  draft: DraftChange | null;
}

export interface FolderTree {
  /** Every folder, in the order of the tree: each folder before what is in it. */
  folders: FolderEntry[];
  /** Each folder's items, and the top's at `""`, in the folder's order. */
  items: Map<string, FolderItem[]>;
  /** How much of each kind the whole workspace holds, and at its top. */
  top: Record<string, KindCount>;
}

interface FileFacts {
  folder: string;
  key: string;
  title: string | null;
  body: { description?: unknown; icon?: unknown; order?: unknown };
  keptIn: "console" | "repository";
  draft: boolean;
}

/** Each folder's file, by key; with drafts, as they will be once deployed. */
function folderFiles(
  resources: readonly TreeResource[],
  drafts: readonly TreeDraft[],
  options: { drafts: boolean; visible: TreeVisibility },
): Map<string, FileFacts> {
  const byKey = new Map<string, FileFacts>();
  for (const row of resources) {
    if (!isFolderFile(row.kind)) continue;
    // A pipeline's file deployed before 0.13 is read as the folder file it is now.
    const file = asFolderFile({
      kind: row.kind,
      schemaVersion: 1,
      path: row.path,
      key: row.key,
      ownership: row.ownership as BundleManifest["ownership"],
      body: {},
    });
    const folder = folderOfFilePath(file.path);
    if (folder === undefined) continue;
    byKey.set(row.key, {
      folder,
      key: file.key ?? file.path,
      title: row.title,
      body: (row.body ?? {}) as FileFacts["body"],
      keptIn: keptInOf({
        ownership: row.ownership,
        meta: row.meta as { keptIn?: string } | null,
      }),
      draft: false,
    });
  }
  for (const draft of drafts) {
    if (draft.kind !== FOLDER_KIND || !options.visible.draft(draft)) continue;
    const known = byKey.get(draft.key);
    if (!options.drafts) {
      if (known) known.draft = true;
      continue;
    }
    const folder = folderOfFilePath(draft.path);
    if (draft.deleted || folder === undefined) byKey.delete(draft.key);
    else {
      // A file a draft changes is the console's once it is deployed.
      byKey.set(draft.key, {
        folder,
        key: draft.key,
        title: draft.title ?? known?.title ?? null,
        body: (draft.body ?? {}) as FileFacts["body"],
        keptIn: "console",
        draft: true,
      });
    }
  }
  return byKey;
}

/**
 * The titles each folder's file gives, by folder, as deployed or, with `drafts`, as they will be
 * once deployed. For the `folderTitle` of each resource and draft.
 */
export async function folderTitles(
  db: Db | Trx,
  workspaceId: string,
  options: { drafts?: boolean } = {},
): Promise<Map<string, string | null>> {
  const resources = await db
    .selectFrom("resource")
    .select(["id", "kind", "path", "key", "title", "ownership", "meta"])
    .where("workspace_id", "=", workspaceId)
    .where("kind", "in", [FOLDER_KIND, PIPELINE_KIND])
    .execute();
  const drafts = options.drafts
    ? await db
        .selectFrom("resource_draft")
        .select(["key", "path", "kind", "title", "deleted", "body"])
        .where("workspace_id", "=", workspaceId)
        .where("kind", "=", FOLDER_KIND)
        .execute()
    : [];
  const all: TreeVisibility = { resource: () => true, draft: () => true };
  const files = folderFiles(resources, drafts, { drafts: !!options.drafts, visible: all });
  return new Map([...files.values()].map((file) => [file.folder, file.title]));
}

/** The folder and the folder's title of a path, for an answer that lists resources. */
export const placeOf = (path: string, titles: ReadonlyMap<string, string | null>) => {
  const folder = folderOf(path);
  return { folder, folderTitle: folder === "" ? null : (titles.get(folder) ?? null) };
};

const emptyCount = (): KindCount => ({ here: 0, total: 0, draftsHere: 0, draftsTotal: 0 });

/** The parts of a folder, from the top: `a`, `a/b`, `a/b/c` for `a/b/c`. */
function* foldersDown(folder: string): Generator<string> {
  if (folder === "") return;
  let at = folder.indexOf("/");
  while (at >= 0) {
    yield folder.slice(0, at);
    at = folder.indexOf("/", at + 1);
  }
  yield folder;
}

/**
 * Sorts names in a folder: those its `order` lists first, in its order, then the rest by title,
 * then by name (decision 0031, section 2).
 */
function byOrder<T>(
  entries: T[],
  order: readonly string[] | null,
  name: (entry: T) => string,
  title: (entry: T) => string | null,
): T[] {
  const place = new Map((order ?? []).map((one, index) => [one, index]));
  const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
  return entries
    .map((entry) => ({
      entry,
      name: name(entry),
      label: title(entry) ?? name(entry),
    }))
    .sort((a, b) => {
      const at = place.get(a.name) ?? Number.POSITIVE_INFINITY;
      const bt = place.get(b.name) ?? Number.POSITIVE_INFINITY;
      if (at !== bt) return at < bt ? -1 : 1;
      return collator.compare(a.label, b.label) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    })
    .map((one) => one.entry);
}

/**
 * The tree, from the rows: the deployed resources and the drafts. With `drafts`, as it will be
 * once the drafts are deployed: a drafted resource is at its new path, a deleted one is gone, and
 * a folder whose drafted file is all that is in it is there, `empty`. Only what `visible` lets
 * through is in it: a folder whose items the caller may not read is left out, and every count is
 * of what they may read.
 */
export function buildFolderTree(
  resources: readonly TreeResource[],
  drafts: readonly TreeDraft[],
  options: { drafts?: boolean; visible: TreeVisibility },
): FolderTree {
  const withDrafts = !!options.drafts;
  const { visible } = options;
  const files = folderFiles(resources, drafts, { drafts: withDrafts, visible });
  const fileOf = new Map([...files.values()].map((file) => [file.folder, file]));

  // The items, by key: deployed, and with drafts, as they will be.
  const deployed = new Map<string, TreeResource>();
  for (const row of resources) {
    if (isFolderFile(row.kind) || outsideTree(row.path)) continue;
    deployed.set(row.key, row);
  }
  const items = new Map<string, FolderItem>();
  for (const row of deployed.values()) {
    if (!visible.resource(row)) continue;
    items.set(row.key, {
      kind: row.kind,
      path: row.path,
      key: row.key,
      title: row.title,
      ownership: row.ownership,
      draft: null,
    });
  }
  const shownDrafts = drafts.filter(
    (draft) => !isFolderFile(draft.kind) && !outsideTree(draft.path) && visible.draft(draft),
  );
  for (const draft of shownDrafts) {
    const was = deployed.get(draft.key);
    const change = changeOf(draft, was);
    if (!withDrafts) {
      const item = items.get(draft.key);
      if (item) item.draft = change;
      continue;
    }
    if (draft.deleted) {
      items.delete(draft.key);
      continue;
    }
    items.set(draft.key, {
      kind: draft.kind,
      path: draft.path,
      key: draft.key,
      title: draft.title,
      ownership: was?.ownership ?? "ui",
      draft: change,
    });
  }

  // The folders, and how much of each kind is in each.
  const counts = new Map<string, Record<string, KindCount>>();
  const top: Record<string, KindCount> = {};
  const countIn = (folder: string, kind: string, field: "here" | "draftsHere") => {
    const total = field === "here" ? "total" : "draftsTotal";
    const at = (place: Record<string, KindCount>) => {
      place[kind] ??= emptyCount();
      return place[kind];
    };
    at(top)[total] += 1;
    if (folder === "") at(top)[field] += 1;
    for (const one of foldersDown(folder)) {
      let place = counts.get(one);
      if (!place) {
        place = {};
        counts.set(one, place);
      }
      at(place)[total] += 1;
      if (one === folder) at(place)[field] += 1;
    }
  };
  const byFolder = new Map<string, FolderItem[]>();
  for (const item of items.values()) {
    const folder = folderOf(item.path);
    countIn(folder, item.kind, "here");
    let list = byFolder.get(folder);
    if (!list) {
      list = [];
      byFolder.set(folder, list);
    }
    list.push(item);
  }
  for (const draft of shownDrafts) countIn(folderOf(draft.path), draft.kind, "draftsHere");

  // A folder exists because something is in it. With drafts, a drafted file can stand alone.
  const present = new Set<string>();
  for (const [folder, kinds] of counts) {
    if (Object.values(kinds).some((count) => count.total > 0)) present.add(folder);
  }
  const empty = new Set<string>();
  if (withDrafts) {
    for (const file of files.values()) {
      if (!file.draft) continue;
      for (const one of foldersDown(file.folder)) {
        if (!present.has(one)) empty.add(one);
      }
    }
  }

  const children = new Map<string, string[]>();
  for (const folder of [...present, ...empty]) {
    const parent = folderOf(folder);
    let list = children.get(parent);
    if (!list) {
      list = [];
      children.set(parent, list);
    }
    list.push(folder);
  }
  const entry = (folder: string): FolderEntry => {
    const file = fileOf.get(folder);
    const body = file?.body ?? {};
    return {
      path: folder,
      name: nameOf(folder),
      parent: folderOf(folder),
      title: file?.title ?? null,
      description: typeof body.description === "string" ? body.description : null,
      icon: typeof body.icon === "string" ? body.icon : null,
      order: Array.isArray(body.order) ? (body.order as string[]) : null,
      key: file?.key ?? null,
      keptIn: file?.keptIn ?? null,
      draft: file?.draft ?? false,
      ...(empty.has(folder) ? { empty: true as const } : {}),
      kinds: counts.get(folder) ?? {},
    };
  };
  const folders: FolderEntry[] = [];
  const walk = (parent: string, order: readonly string[] | null) => {
    const entries = (children.get(parent) ?? []).map(entry);
    for (const one of byOrder(
      entries,
      order,
      (folder) => folder.name,
      (folder) => folder.title,
    )) {
      folders.push(one);
      walk(one.path, one.order);
    }
  };
  walk("", null);

  const ordered = new Map<string, FolderItem[]>();
  for (const [folder, list] of byFolder) {
    const order = folder === "" ? null : (fileOf.get(folder)?.body.order as string[] | undefined);
    ordered.set(
      folder,
      byOrder(
        list,
        Array.isArray(order) ? order : null,
        (item) => nameOf(item.path),
        (item) => item.title,
      ),
    );
  }
  return { folders, items: ordered, top };
}

/** Keeps the folders that hold one of `kinds` at any depth, and so their parents. */
export function foldersHolding(folders: readonly FolderEntry[], kinds: readonly string[]) {
  return folders.filter((folder) => kinds.some((kind) => (folder.kinds[kind]?.total ?? 0) > 0));
}

/** The rows the tree is built from: every deployed resource of the workspace, and its drafts. */
export async function folderRows(
  db: Db | Trx,
  workspaceId: string,
): Promise<{ resources: TreeResource[]; drafts: TreeDraft[] }> {
  const [resources, drafts] = await Promise.all([
    db
      .selectFrom("resource")
      .select((eb) => [
        "id",
        "kind",
        "path",
        "key",
        "title",
        "ownership",
        "meta",
        // Only a folder's file says anything the tree shows in its body.
        eb
          .case()
          .when("kind", "in", [FOLDER_KIND, PIPELINE_KIND])
          .then(eb.ref("body"))
          .else(null)
          .end()
          .as("body"),
      ])
      .where("workspace_id", "=", workspaceId)
      .execute(),
    db
      .selectFrom("resource_draft")
      .select(["key", "path", "kind", "title", "deleted", "body"])
      .where("workspace_id", "=", workspaceId)
      .execute(),
  ]);
  return { resources: resources as TreeResource[], drafts };
}
