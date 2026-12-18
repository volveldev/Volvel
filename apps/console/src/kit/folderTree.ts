/**
 * The workspace's one folder tree, as a kind's screen shows it (#764, decision 0031 section 10).
 * A folder is a part of a path: `inventory/reorder` is in the folder `inventory`. A screen lists
 * its kind's items, and this puts them in their folders, with the titles, icons and order that
 * each folder's `folder.yaml` gives (`GET …/folders`, #761). It is worked out here, apart from
 * the screen, so the rules are tested once and every kind screen draws the same tree (POLISH-002,
 * POLISH-013).
 *
 * - A folder is shown when it holds one of the screen's items, at any depth. A folder with none of
 *   the screen's kind is not, and nor is an empty draft folder: it shows on the folder page only.
 * - Folders come first, in their parent's `order:`, then by title. The items at the top of the
 *   workspace come last, under no folder row.
 * - Inside a folder, the items named in its `order:` come first, in that order. The rest keep the
 *   order the screen gave them, so a column's sort still holds inside each folder.
 */

import { trimTrailingSlashes } from "@volvel/markup/slashes";

/** A folder, as `GET …/folders` answers it (#761). */
export interface FolderInfo {
  path: string;
  name: string;
  parent: string;
  title: string | null;
  description: string | null;
  icon: string | null;
  order: string[] | null;
  key: string | null;
  keptIn: "repository" | "console" | null;
  draft: boolean;
  empty?: true;
  kinds: Record<string, { here: number; total: number; draftsHere: number; draftsTotal: number }>;
}

/** What the screen knows of its workspace's folders. Empty while they load, or when they cannot be read. */
export interface FolderFacts {
  /** Each folder the server gave, by path. */
  byPath: ReadonlyMap<string, FolderInfo>;
  /** The folders that only a draft holds: not there until the drafts are deployed. */
  draftOnly: ReadonlySet<string>;
}

export const NO_FOLDERS: FolderFacts = { byPath: new Map(), draftOnly: new Set() };

/** The folder a path is in: `inventory` for `inventory/reorder`, `""` at the top. */
export const folderOf = (path: string): string => {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
};

/** The last part of a path: its name in its folder. */
export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** Every folder a path is in, from the top: `a`, `a/b` for `a/b/c`. */
export function foldersAbove(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

/** How a folder is named: its title, or the last part of its path when it has none. */
export const folderTitle = (path: string, facts: FolderFacts): string =>
  facts.byPath.get(path)?.title || nameOf(path);

/**
 * The words a search finds an item by, beyond its own: the titles of the folders it is in. A
 * search for "Stock" finds what is in the folder titled Stock (decision 0031, section 11).
 */
export function folderWords(path: string, facts: FolderFacts): string {
  return foldersAbove(path)
    .map((folder) => facts.byPath.get(folder)?.title ?? "")
    .filter(Boolean)
    .join(" ");
}

/** A folder of the tree, with what it holds of the screen's kind. */
export interface FolderNode<Row> {
  path: string;
  name: string;
  /** Its title, or the last part of its path. */
  title: string;
  icon: string | null;
  description: string | null;
  /** Only a draft holds it: it is not there until the drafts are deployed. */
  draft: boolean;
  /** Its sub-folders, in order. */
  folders: FolderNode<Row>[];
  /** Its items, in order. */
  items: Row[];
  /** How many of the screen's items it holds, at any depth, before a search or a filter. */
  count: number;
  /** The screen's items it holds, at any depth, before a search or a filter: its summary's. */
  under: Row[];
}

export interface Tree<Row> {
  folders: FolderNode<Row>[];
  /** The items at the top of the workspace, in no folder. */
  top: Row[];
}

const byTitle = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** Where a name is in a folder's `order:`: first the names it lists, then the rest. */
const placeIn = (order: readonly string[] | null | undefined, name: string) => {
  const at = order ? order.indexOf(name) : -1;
  return at < 0 ? Number.MAX_SAFE_INTEGER : at;
};

/**
 * How a list orders what is in each folder (#858): **Your order**, the folders' `order:`, or
 * **A–Z**, by name, folders first. A–Z is the person's view only: it writes nothing.
 */
export type FolderOrder = "yours" | "az";

/**
 * The tree of the rows shown, in the workspace's folders.
 *
 * - `rows`: what the screen shows, after its search and filters.
 * - `all`: every row the screen has, which each folder's count is taken from. `rows` when absent.
 * - `sorted`: the person sorted the list by a column, so `order:` does not move the items.
 * - `order`: `az` sorts each folder's sub-folders by title and its items by name, the top's too.
 * - `folders`: folders shown though they hold none of the rows: an empty pipeline (#872).
 */
export function folderTree<Row>(
  rows: readonly Row[],
  pathOf: (row: Row) => string,
  facts: FolderFacts,
  options: {
    all?: readonly Row[] | undefined;
    sorted?: boolean;
    order?: FolderOrder;
    folders?: readonly string[] | undefined;
  } = {},
): Tree<Row> {
  const az = options.order === "az";
  const nodes = new Map<string, FolderNode<Row>>();
  const node = (path: string): FolderNode<Row> => {
    let found = nodes.get(path);
    if (!found) {
      const info = facts.byPath.get(path);
      found = {
        path,
        name: nameOf(path),
        title: info?.title || nameOf(path),
        icon: info?.icon ?? null,
        description: info?.description ?? null,
        draft: facts.draftOnly.has(path),
        folders: [],
        items: [],
        count: 0,
        under: [],
      };
      nodes.set(path, found);
    }
    return found;
  };
  const top: Row[] = [];
  for (const row of rows) {
    const folder = folderOf(pathOf(row));
    if (folder === "") top.push(row);
    else {
      for (const above of foldersAbove(pathOf(row))) node(above);
      node(folder).items.push(row);
    }
  }
  for (const path of options.folders ?? []) {
    if (path !== "") for (const above of foldersAbove(`${path}/-`)) node(above);
  }
  for (const row of options.all ?? rows) {
    for (const above of foldersAbove(pathOf(row))) {
      const found = nodes.get(above);
      if (found) {
        found.count += 1;
        found.under.push(row);
      }
    }
  }
  const roots: FolderNode<Row>[] = [];
  for (const found of nodes.values()) {
    const parent = folderOf(found.path);
    if (parent === "") roots.push(found);
    else node(parent).folders.push(found);
  }
  const byName = (a: Row, b: Row) =>
    byTitle.compare(nameOf(pathOf(a)), nameOf(pathOf(b))) || byTitle.compare(pathOf(a), pathOf(b));
  const order = (list: FolderNode<Row>[], parent: string) => {
    const said = az ? undefined : facts.byPath.get(parent)?.order;
    list.sort(
      (a, b) =>
        placeIn(said, a.name) - placeIn(said, b.name) ||
        byTitle.compare(a.title, b.title) ||
        byTitle.compare(a.name, b.name),
    );
    for (const one of list) {
      order(one.folders, one.path);
      if (az && !options.sorted) {
        one.items.sort(byName);
        continue;
      }
      const own = facts.byPath.get(one.path)?.order;
      if (own && !options.sorted) {
        // A stable sort: what `order:` leaves out keeps the screen's own order.
        one.items = one.items
          .map((row, index) => ({ row, index }))
          .sort(
            (a, b) =>
              placeIn(own, nameOf(pathOf(a.row))) - placeIn(own, nameOf(pathOf(b.row))) ||
              a.index - b.index,
          )
          .map((one) => one.row);
      }
    }
  };
  order(roots, "");
  if (az && !options.sorted) top.sort(byName);
  return { folders: roots, top };
}

/** A row the list draws: a folder, which opens in place, or one of the screen's items. */
export type TreeRow<Row> =
  | { type: "folder"; node: FolderNode<Row>; depth: number; open: boolean; parent: string }
  | { type: "item"; row: Row; depth: number; parent: string };

/** The rows that show, top to bottom: a folder's contents only while it is open. */
export function treeRows<Row>(tree: Tree<Row>, isOpen: (path: string) => boolean): TreeRow<Row>[] {
  const out: TreeRow<Row>[] = [];
  const visit = (node: FolderNode<Row>, depth: number) => {
    const open = isOpen(node.path);
    out.push({ type: "folder", node, depth, open, parent: folderOf(node.path) });
    if (!open) return;
    for (const one of node.folders) visit(one, depth + 1);
    for (const row of node.items)
      out.push({ type: "item", row, depth: depth + 1, parent: node.path });
  };
  for (const node of tree.folders) visit(node, 0);
  for (const row of tree.top) out.push({ type: "item", row, depth: 0, parent: "" });
  return out;
}

/** The key of a folder's row: apart from any item's, which a path's `:` cannot make. */
export const folderKey = (path: string) => `folder:${path}`;
export const isFolderKey = (key: string) => key.startsWith("folder:");

/**
 * A folder's path as a phone shows it: whole near the top, and as its last part after "…" deeper
 * than two steps, where the indent stops growing (#764).
 */
export const phonePath = (path: string, depth: number): string =>
  depth > 2 ? `…/${nameOf(path)}` : path;

/**
 * A folder's order after one of its names moves (#858): `names` are those the list shows in the
 * folder, in the order it shows them, and `name` moves to the place of `to` among them. The other
 * names of the folder's `order:` (a kind this list does not show) keep their places, and the names
 * shown take the places the shown names had, so another kind's list keeps its order.
 */
export function movedOrder(
  said: readonly string[] | null | undefined,
  names: readonly string[],
  name: string,
  to: number,
): string[] {
  const from = names.indexOf(name);
  if (from < 0 || to < 0 || to >= names.length || to === from) return [...(said ?? names)];
  const next = [...names];
  next.splice(from, 1);
  next.splice(to, 0, name);
  // The order as it is drawn now: what `order:` names, then what it leaves out, as shown.
  const whole = [...(said ?? [])];
  for (const one of names) if (!whole.includes(one)) whole.push(one);
  const shown = new Set(names);
  let at = 0;
  return whole.map((one) => (shown.has(one) ? (next[at++] as string) : one));
}

/**
 * A folder's whole order after some of its names are put in a new order (#859): the names of one
 * kind, ordered on their own. Each of them takes a place one of them had, in the new order. The
 * other names keep their places.
 */
export function orderWithin(whole: readonly string[], next: readonly string[]): string[] {
  const shown = new Set(next);
  let at = 0;
  return whole.map((one) => (shown.has(one) ? (next[at++] as string) : one));
}

/** Where the folder lists of this tab keep which folders are closed (#858): forgotten on sign-out. */
export const FOLDERS_KEPT = "vx-folders:";

/** "6 scripts", "1 script". */
export const countWords = (count: number, noun: readonly [string, string]) =>
  `${count} ${count === 1 ? noun[0] : noun[1]}`;

/** What a screen reader hears for a folder's row: "Inventory, folder, 6 scripts". */
export const folderLabel = (
  node: Pick<FolderNode<unknown>, "title" | "count" | "draft">,
  noun: readonly [string, string],
) => `${node.title}, folder, ${countWords(node.count, noun)}${node.draft ? ", draft" : ""}`;

/** The folders a narrowed list opens: every folder above a row it shows. */
export function foldersOf<Row>(rows: readonly Row[], pathOf: (row: Row) => string): Set<string> {
  const out = new Set<string>();
  for (const row of rows) for (const above of foldersAbove(pathOf(row))) out.add(above);
  return out;
}

/**
 * The facts from `GET …/folders` with drafts (`now`) and without (`deployed`): a folder in the
 * first and not the second is held by a draft only.
 */
export function folderFacts(
  now: readonly FolderInfo[] | undefined,
  deployed: readonly FolderInfo[] | undefined,
): FolderFacts {
  if (!now) return NO_FOLDERS;
  const there = deployed ? new Set(deployed.map((one) => one.path)) : undefined;
  return {
    byPath: new Map(now.map((one) => [one.path, one])),
    draftOnly: new Set(
      there ? now.filter((one) => !there.has(one.path)).map((one) => one.path) : [],
    ),
  };
}

/**
 * The path a new item starts with, when it was asked for in a folder (New … here): the editors
 * read `?in=<folder>` from the address, and start the path with the folder.
 */
export function startPathIn(search: string): string {
  const folder = new URLSearchParams(search).get("in");
  return folder && /^[a-z0-9][a-z0-9_/-]*$/.test(folder) ? `${trimTrailingSlashes(folder)}/` : "";
}
