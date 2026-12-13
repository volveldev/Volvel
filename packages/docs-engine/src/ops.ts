import { linkKind, parse, topicOf, walk } from "@volvel/markup";
import { CHANGELOG_NAME } from "./changelog.js";
import { CHANGELOG_TEMPLATE, DOC_TEMPLATES, type DocType, folderType } from "./diataxis.js";
import { FOLDER_PATH_NAME, moveFolderFrontmatter } from "./folder.js";
import { frontmatterOf, setFrontmatter, splitFrontmatter, titleOf } from "./page.js";
import type { FolderInfo } from "./schema.js";
import { resolveLink } from "./set.js";

/**
 * What a change to the tree of pages writes. A tree is changed by a person in
 * the console: a page or a folder renamed, moved, put before another, made,
 * copied or removed. Each of those is worked out here, from the pages there
 * are, into the drafts that make it so, so that it can be shown, saved as one,
 * and undone. Nothing here saves anything.
 *
 * Paths are the workspace's: `handbook/support/refunds`. A folder is the
 * pages under it, its own page is `<folder>/index`, and its file, which names
 * it and orders what is in it, is `<folder>/folder` (decision 0031).
 */

/** A page as it is now, drafts included. */
export interface PageSource {
  path: string;
  source: string;
}

/** The pages, and the folder files of their folders by each folder's path, drafts included. */
export interface DocTree {
  pages: readonly PageSource[];
  folders?: ReadonlyMap<string, FolderInfo> | undefined;
}

/** A tree with its folder files, as the operations work on it. */
interface FullTree {
  pages: readonly PageSource[];
  folders: ReadonlyMap<string, FolderInfo>;
}

/** What a tree's operations are given: its pages alone, or its pages and its folder files. */
export type TreeInput = readonly PageSource[] | DocTree;

const treeOf = (input: TreeInput): FullTree =>
  "pages" in input && !Array.isArray(input)
    ? { pages: (input as DocTree).pages, folders: (input as DocTree).folders ?? new Map() }
    : { pages: input as readonly PageSource[], folders: new Map() };

/** One page's draft, or one folder file's. */
export interface Change {
  /** The page's path now, or the path of a page that is new. For a folder file, `<folder>/folder`. */
  path: string;
  /** Where it goes, when it moves. */
  to?: string;
  /** Its whole source, as it is to be. Given for every page that is not removed. */
  source?: string;
  deleted?: true;
  /** A page that was not there. */
  created?: true;
  /** Set for a folder's file, which is a resource of its own kind. */
  kind?: "folder";
  /** For a folder's file: what it is to say. Given for every folder file that is not removed. */
  folder?: FolderInfo;
}

/** A folder file's resource path: `handbook/support/folder` for the folder `handbook/support`. */
export const folderFileOf = (folder: string) => `${folder}/${FOLDER_PATH_NAME}`;

export type Plan = { changes: Change[] } | { problem: string };

/** Where something is put among the items of a folder. */
export type Place =
  | { folder: string }
  | { folder: string; before: string }
  | { folder: string; after: string };

export const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

/** A name made from a title, as a file would be named: `Customer Support!` is `customer-support`. */
export function slugOf(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-");
  // Trimmed by hand: a pattern anchored at the end is slow on a long run of dashes.
  let start = 0;
  let end = slug.length;
  while (start < end && (slug[start] === "-" || slug[start] === "_")) start += 1;
  while (end > start && (slug[end - 1] === "-" || slug[end - 1] === "_")) end -= 1;
  return slug.slice(start, end).slice(0, 80);
}

/** What is wrong with a name, or nothing. */
export function nameProblem(name: string): string | undefined {
  if (name === "") return "A name is needed.";
  if (!NAME_PATTERN.test(name)) {
    const fixed = slugOf(name);
    return `Use lowercase letters, numbers, - and _.${fixed ? ` Use ${fixed}` : ""}`;
  }
  // A folder's file has that name: `<folder>/folder` (decision 0031).
  if (name === FOLDER_PATH_NAME) return "folder is the name of a folder's file. Use another name.";
  return undefined;
}

const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
const lastOf = (path: string) => path.split("/").at(-1) as string;
const join = (folder: string, name: string) => (folder === "" ? name : `${folder}/${name}`);
const indexOf = (folder: string) => join(folder, "index");

/** A page's own title, as its frontmatter says it. */
function ownTitle(source: string | undefined): string | undefined {
  const said = source === undefined ? undefined : frontmatterOf(source)?.title;
  return typeof said === "string" && said !== "" ? said : undefined;
}

/** A page's title, as its frontmatter says it or as its path makes it. */
function titleIn(path: string, source: string): string {
  return ownTitle(source) ?? titleOf(path);
}

/** A folder's title: its file's, else its own page's, else its name made into words. */
function folderTitle(folder: string, file: FolderInfo | undefined, index: string | undefined) {
  return file?.title ?? ownTitle(index) ?? titleOf(folder);
}

/**
 * The order a folder's file gives what is in it. Before 0.13 its own page gave it, as `pages:`,
 * and that is still read while the folder has no file.
 */
function listedIn(file: FolderInfo | undefined, index: string | undefined): string[] | undefined {
  if (file) return file.order;
  const listed = index === undefined ? undefined : frontmatterOf(index)?.pages;
  return Array.isArray(listed)
    ? listed.filter((one): one is string => typeof one === "string")
    : undefined;
}

/** What a folder holds: its pages and its folders, each by name. Its own page is not among them. */
export function childrenOf(
  input: TreeInput,
  folder: string,
): { name: string; title: string; folder: boolean }[] {
  const { pages, folders } = treeOf(input);
  const prefix = folder === "" ? "" : `${folder}/`;
  const byName = new Map<string, { name: string; title: string; folder: boolean }>();
  const sourceOf = new Map(pages.map((page) => [page.path, page.source]));
  for (const page of pages) {
    if (!page.path.startsWith(prefix)) continue;
    const rest = page.path.slice(prefix.length).split("/");
    const name = rest[0] as string;
    if (rest.length === 1) {
      if (name !== "index")
        byName.set(name, { name, title: titleIn(page.path, page.source), folder: false });
    } else if (!byName.get(name)?.folder) {
      const at = join(folder, name);
      byName.set(name, {
        name,
        title: folderTitle(at, folders.get(at), sourceOf.get(indexOf(at))),
        folder: true,
      });
    }
  }
  return [...byName.values()];
}

/** The names of what a folder holds, in the order a reader meets them. */
export function orderOf(input: TreeInput, folder: string): string[] {
  const tree = treeOf(input);
  const own = tree.pages.find((page) => page.path === indexOf(folder));
  const listed = listedIn(tree.folders.get(folder), own?.source);
  const at = new Map((listed ?? []).map((name, place) => [name, place] as const));
  const place = (name: string) => at.get(name) ?? Number.POSITIVE_INFINITY;
  return childrenOf(tree, folder)
    .sort(
      (a, b) =>
        place(a.name) - place(b.name) ||
        a.title.localeCompare(b.title, "en", { sensitivity: "base" }),
    )
    .map((one) => one.name);
}

/**
 * A new page's source: its title, and nothing written under it. Given a type,
 * the page starts from that type's template, with `type:` on it only when the
 * folder does not already say it (`inherited`).
 */
export function newPageSource(title: string, type?: DocType, inherited?: DocType): string {
  const top = setFrontmatter("", {
    title,
    ...(type && type !== inherited ? { type } : {}),
  });
  const head = top ?? `---\ntitle: ${JSON.stringify(title)}\n---\n`;
  return type ? `${head}\n${DOC_TEMPLATES[type]}` : head;
}

/** A changelog entry's file name: the day it is made, then its title. `2026-11-24-new-intake`. */
export function changelogEntryName(title: string, today: string): string {
  const slug = slugOf(title);
  return slug === "" ? today : `${today}-${slug}`.slice(0, 80);
}

/**
 * A new changelog entry for the site `folder` is in: under its `changelog/` folder (or the one
 * `folder` is already in), named with today's day, from the changelog template. It is no type of
 * page, so it says none.
 */
export function planNewChangelogEntry(
  input: TreeInput,
  folder: string,
  next: { title: string; today: string; name?: string },
): Plan {
  const { pages } = treeOf(input);
  if (next.title.trim() === "") return { problem: "A title is needed." };
  if (folder === "")
    return { problem: "A page goes in a folder. Top-level folders are the sites." };
  const parts = folder.split("/");
  const at = parts.indexOf(CHANGELOG_NAME);
  const into = at === -1 ? `${parts[0]}/${CHANGELOG_NAME}` : parts.slice(0, at + 1).join("/");
  const name = next.name ?? changelogEntryName(next.title, next.today);
  const problem = nameProblem(name);
  if (problem) return { problem };
  const path = join(into, name);
  if (pages.some((page) => page.path === path)) {
    return { problem: `There is already an entry named ${name}. Change its title or its name.` };
  }
  const top = setFrontmatter("", { title: next.title.trim() });
  const head = top ?? `---\ntitle: ${JSON.stringify(next.title.trim())}\n---\n`;
  return { changes: [{ path, source: `${head}\n${CHANGELOG_TEMPLATE}`, created: true }] };
}

/**
 * Things kept by path, with what is planned for them: written, moved, made or removed. Each is
 * kept under the path it had, so that a thing moved and changed is one draft.
 */
class Planned<Value> {
  readonly values: Map<string, Value>;
  private readonly moves = new Map<string, string>();
  private readonly created = new Set<string>();
  private readonly removed = new Set<string>();

  constructor(entries: Iterable<readonly [string, Value]>) {
    this.values = new Map(entries);
  }

  /** Each thing as it is with what is planned so far, by where it will be. */
  now(): [string, Value][] {
    const out: [string, Value][] = [];
    for (const [path, value] of this.values) {
      if (this.removed.has(path)) continue;
      out.push([this.moves.get(path) ?? path, value]);
    }
    return out;
  }

  /** The path a thing has now, from where it will be. */
  private from(at: string): string | undefined {
    for (const [from, to] of this.moves) if (to === at) return from;
    if (this.values.has(at) && !this.moves.has(at) && !this.removed.has(at)) return at;
    return undefined;
  }

  has(at: string): boolean {
    return this.from(at) !== undefined;
  }

  read(at: string): Value | undefined {
    const from = this.from(at);
    return from === undefined ? undefined : this.values.get(from);
  }

  write(at: string, value: Value): void {
    const from = this.from(at);
    if (from === undefined) {
      this.values.set(at, value);
      this.created.add(at);
    } else this.values.set(from, value);
  }

  move(from: string, to: string): void {
    if (this.created.has(from)) {
      const value = this.values.get(from) as Value;
      this.values.delete(from);
      this.created.delete(from);
      this.values.set(to, value);
      this.created.add(to);
      return;
    }
    this.moves.set(from, to);
  }

  remove(at: string): void {
    const from = this.from(at);
    if (from === undefined) return;
    if (this.created.has(from)) {
      this.values.delete(from);
      this.created.delete(from);
    } else this.removed.add(from);
  }

  /** The paths there will be, of things that were there or are made. */
  paths(): string[] {
    return this.now().map(([path]) => path);
  }

  changes(
    before: ReadonlyMap<string, Value>,
    same: (one: Value, other: Value | undefined) => boolean,
  ): { path: string; to?: string; value?: Value; deleted?: true; created?: true }[] {
    const out: { path: string; to?: string; value?: Value; deleted?: true; created?: true }[] = [];
    for (const [path, value] of this.values) {
      if (this.removed.has(path)) {
        out.push({ path, deleted: true });
        continue;
      }
      const to = this.moves.get(path);
      if (this.created.has(path)) out.push({ path, value, created: true });
      else if (to !== undefined && to !== path) out.push({ path, to, value });
      else if (!same(value, before.get(path))) out.push({ path, value });
    }
    return out;
  }
}

const sameFolder = (one: FolderInfo, other: FolderInfo | undefined) =>
  other !== undefined && JSON.stringify(folderOrder(one)) === JSON.stringify(folderOrder(other));

/** A folder file's keys in one order, to compare two. */
const folderOrder = (info: FolderInfo): FolderInfo => ({
  ...(info.title !== undefined ? { title: info.title } : {}),
  ...(info.description !== undefined ? { description: info.description } : {}),
  ...(info.icon !== undefined ? { icon: info.icon } : {}),
  ...(info.order !== undefined ? { order: info.order } : {}),
});

/**
 * Collects changes by page and by folder file, so that a page moved, re-listed and with links
 * rewritten is one draft, and a folder's file moved and re-ordered is one too.
 */
class Draft {
  private readonly pages: Planned<string>;
  /** Folder files, by their folder's path. */
  private readonly files: Planned<FolderInfo>;

  constructor(tree: FullTree) {
    this.pages = new Planned(tree.pages.map((page) => [page.path, page.source] as const));
    this.files = new Planned(tree.folders);
  }

  /** The pages and folder files as they are with what is planned so far. */
  now(): FullTree {
    return {
      pages: this.pages.now().map(([path, source]) => ({ path, source })),
      folders: new Map(this.files.now()),
    };
  }

  has(at: string): boolean {
    return this.pages.has(at);
  }

  read(at: string): string | undefined {
    return this.pages.read(at);
  }

  write(at: string, source: string): void {
    this.pages.write(at, source);
  }

  move(from: string, to: string): void {
    this.pages.move(from, to);
  }

  remove(at: string): void {
    this.pages.remove(at);
  }

  /** The folders that have a file, under one (its own included). */
  filesUnder(folder: string): string[] {
    return this.files.paths().filter((one) => one === folder || one.startsWith(`${folder}/`));
  }

  readFile(folder: string): FolderInfo | undefined {
    return this.files.read(folder);
  }

  /** Writes a folder's file. The top of the workspace is no folder, and has none. */
  writeFile(folder: string, info: FolderInfo): void {
    if (folder === "") return;
    const there = this.files.read(folder);
    if (there !== undefined && sameFolder(info, there)) return;
    this.files.write(folder, info);
  }

  moveFile(from: string, to: string): void {
    this.files.move(from, to);
  }

  removeFile(folder: string): void {
    this.files.remove(folder);
  }

  changes(before: FullTree): Change[] {
    const pages = new Map(before.pages.map((page) => [page.path, page.source]));
    const out: Change[] = this.pages
      .changes(pages, (one, other) => one === other)
      .map(({ value, ...rest }) => ({
        ...rest,
        ...(value !== undefined ? { source: value } : {}),
      }));
    for (const { path, to, value, ...rest } of this.files.changes(before.folders, sameFolder)) {
      out.push({
        path: folderFileOf(path),
        ...(to !== undefined ? { to: folderFileOf(to) } : {}),
        ...rest,
        kind: "folder",
        ...(value !== undefined ? { folder: folderOrder(value) } : {}),
      });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }
}

/**
 * A folder's file as it is to be at its next change. What its own page still says of the folder
 * (before 0.13: `pages:`, `icon:`, and its title and description) moves into the file in the same
 * change, as `volvel upgrade` moves it (decision 0031).
 */
function fileFor(draft: Draft, folder: string): FolderInfo {
  const file = draft.readFile(folder);
  const own = draft.read(indexOf(folder));
  if (own === undefined || folder === "") return file ?? {};
  const moved = moveFolderFrontmatter(own, file ?? {});
  if (!moved) return file ?? {};
  if (moved.moved) draft.write(indexOf(folder), moved.index);
  return moved.folder;
}

/** Changes a folder's file, giving the folder one when it has none. */
function changeFile(draft: Draft, folder: string, change: (info: FolderInfo) => FolderInfo): void {
  if (folder === "") return;
  draft.writeFile(folder, change(fileFor(draft, folder)));
}

/** Changes a folder's list of what it holds, in its file. */
function setListing(draft: Draft, folder: string, names: string[]): void {
  changeFile(draft, folder, (info) => ({ ...info, order: names }));
}

/** What a folder's file lists now, or what its own page listed before 0.13. */
const listedNow = (draft: Draft, folder: string) =>
  listedIn(draft.readFile(folder), draft.read(indexOf(folder)));

/** Takes a name out of its folder's list, when the folder lists it. */
function unlist(draft: Draft, folder: string, name: string): void {
  const listed = listedNow(draft, folder);
  if (!listed?.includes(name)) return;
  setListing(
    draft,
    folder,
    listed.filter((one) => one !== name),
  );
}

/** Renames a name in its folder's list, when the folder lists it. */
function relist(draft: Draft, folder: string, from: string, to: string): void {
  const listed = listedNow(draft, folder);
  if (!listed?.includes(from)) return;
  setListing(
    draft,
    folder,
    listed.map((one) => (one === from ? to : one)),
  );
}

/** A relative link from one page to another, as a person would write it. */
export function relativeHref(from: string, to: string): string {
  const fromDir = from.split("/").slice(0, -1);
  const target = to === "index" ? "" : to.endsWith("/index") ? to.slice(0, -"/index".length) : to;
  const parts = target === "" ? [] : target.split("/");
  let same = 0;
  while (same < fromDir.length && same < parts.length && fromDir[same] === parts[same]) same++;
  const written = [...Array(fromDir.length - same).fill(".."), ...parts.slice(same)];
  return written.length === 0 ? "." : written.join("/");
}

/**
 * Rewrites the relative links of every page, so that each still leads where
 * it led once the moves are made. A moved page's own links are rewritten from
 * where it now is. A link written from the root (`/…`) and a topic are left.
 */
function rewriteLinks(
  draft: Draft,
  before: readonly PageSource[],
  moved: ReadonlyMap<string, string>,
): void {
  if (moved.size === 0) return;
  const old = { pages: new Set(before.map((page) => page.path)), topics: {} };
  const where = (path: string) => moved.get(path) ?? path;
  for (const page of before) {
    const now = where(page.path);
    const source = draft.read(now);
    if (source === undefined) continue;
    const { yaml, body, offset } = splitFrontmatter(source);
    let next = body;
    const seen = new Set<string>();
    for (const { node } of walk(parse(body))) {
      if (node.type !== "link") continue;
      const href = node.href;
      if (seen.has(href)) continue;
      seen.add(href);
      if (
        linkKind(href) !== "relative" ||
        topicOf(href) ||
        href.startsWith("/") ||
        href.startsWith("#")
      ) {
        continue;
      }
      const target = resolveLink(old, page.path, href);
      if ("missing" in target) continue;
      const goes = where(target.path);
      if (goes === target.path && now === page.path) continue;
      const [written = ""] = href.split("#");
      let fresh = goes === now ? "" : relativeHref(now, goes);
      if (written.endsWith(".md") && !goes.endsWith("/index") && goes !== "index" && fresh !== "") {
        fresh = `${fresh}.md`;
      }
      if (target.anchor !== undefined) fresh = `${fresh}#${target.anchor}`;
      if (fresh === "") fresh = ".";
      if (fresh === href) continue;
      next = next.split(`](${href})`).join(`](${fresh})`).split(`](${href} `).join(`](${fresh} `);
    }
    if (next !== body) {
      draft.write(now, offset === 0 ? next : `---\n${yaml}\n---\n${next}`);
    }
  }
}

/** Every page under a folder, its own included. */
function under(pages: readonly PageSource[], folder: string): PageSource[] {
  return pages.filter((page) => page.path.startsWith(`${folder}/`));
}

const isFolder = (pages: readonly PageSource[], path: string) =>
  pages.some((page) => page.path.startsWith(`${path}/`));

/** Moves the files of a folder and of every folder in it, as the folder moves to `target`. */
function moveFiles(draft: Draft, path: string, target: string): void {
  for (const one of draft.filesUnder(path))
    draft.moveFile(one, `${target}${one.slice(path.length)}`);
}

/** Puts a name at a place in a folder's order, and writes the order when it is a change. */
function place(draft: Draft, where: Place, name: string): void {
  if (!("before" in where) && !("after" in where)) return;
  // Top-level folders are listed by name: the top of the workspace has no file to order them.
  if (where.folder === "") return;
  const names = orderOf(draft.now(), where.folder).filter((one) => one !== name);
  const beside = "before" in where ? where.before : where.after;
  let at = names.indexOf(beside);
  if (at === -1) at = names.length;
  else if ("after" in where) at += 1;
  names.splice(at, 0, name);
  const listed = listedNow(draft, where.folder);
  if (listed && listed.join("/") === names.join("/") && draft.readFile(where.folder)) return;
  setListing(draft, where.folder, names);
}

/**
 * Moves a page or a folder to a folder, and among what is there when a place
 * beside another is given. Both folders' lists follow, a folder's file goes
 * with it, and links to and from what moved are rewritten.
 */
export function planMove(input: TreeInput, path: string, where: Place): Plan {
  const tree = treeOf(input);
  const { pages } = tree;
  const folder = isFolder(pages, path);
  const exists = folder || pages.some((page) => page.path === path);
  if (!exists) return { problem: `There is nothing at ${path}.` };
  const name = lastOf(path);
  const from = parentOf(path);
  if (where.folder === "" && ("before" in where || "after" in where) && from === "") {
    return { problem: "Top-level folders are listed by name." };
  }
  if (folder && (where.folder === path || where.folder.startsWith(`${path}/`))) {
    return { problem: "A folder cannot go inside itself." };
  }
  if (where.folder === "" && !folder) {
    return { problem: "A page goes in a folder. Top-level folders are the sites." };
  }
  const draft = new Draft(tree);
  const target = join(where.folder, name);
  const moved = new Map<string, string>();
  if (target !== path) {
    if (pages.some((page) => page.path === target || page.path.startsWith(`${target}/`))) {
      return {
        problem: `There is already something named ${name} in ${where.folder || "the top level"}.`,
      };
    }
    if (folder) {
      for (const page of under(pages, path))
        moved.set(page.path, `${target}${page.path.slice(path.length)}`);
    } else moved.set(path, target);
    unlist(draft, from, name);
    for (const [one, to] of moved) draft.move(one, to);
    if (folder) moveFiles(draft, path, target);
  }
  place(draft, where, name);
  rewriteLinks(draft, pages, moved);
  return { changes: draft.changes(tree) };
}

/** Renames a page or a folder: its title, its name, or both. A folder's title is its file's. */
export function planRename(
  input: TreeInput,
  path: string,
  next: { title?: string; name?: string },
): Plan {
  const tree = treeOf(input);
  const { pages } = tree;
  const folder = isFolder(pages, path);
  const isPage = pages.some((page) => page.path === path);
  if (!folder && !isPage) return { problem: `There is nothing at ${path}.` };
  if (next.title !== undefined && next.title.trim() === "")
    return { problem: "A title is needed." };
  const draft = new Draft(tree);
  const name = lastOf(path);
  const parent = parentOf(path);

  const moved = new Map<string, string>();
  if (next.name !== undefined && next.name !== name) {
    const problem = nameProblem(next.name);
    if (problem) return { problem };
    if (name === "index" && !folder)
      return { problem: "A folder's own page is always named index." };
    const target = join(parent, next.name);
    if (pages.some((page) => page.path === target || page.path.startsWith(`${target}/`))) {
      return {
        problem:
          next.name === "index"
            ? "This folder already has its own page. A folder can have one."
            : `There is already something named ${next.name} here.`,
      };
    }
    if (folder) {
      for (const page of under(pages, path))
        moved.set(page.path, `${target}${page.path.slice(path.length)}`);
    } else moved.set(path, target);
    for (const [one, to] of moved) draft.move(one, to);
    if (folder) moveFiles(draft, path, target);
    if (next.name === "index") unlist(draft, parent, name);
    else relist(draft, parent, name, next.name);
  }
  const at = moved.size === 0 ? path : join(parent, next.name as string);
  if (next.title !== undefined) {
    const title = next.title.trim();
    if (folder) {
      const now = folderTitle(at, draft.readFile(at), draft.read(indexOf(at)));
      if (now !== title || !draft.readFile(at)) {
        const own = draft.read(indexOf(at));
        if (own !== undefined && frontmatterOf(own) === undefined) {
          return {
            problem: "The top of this folder's page cannot be read. Mend it in the editor first.",
          };
        }
        changeFile(draft, at, (info) => ({ ...info, title }));
      }
    } else {
      const source = draft.read(at) ?? newPageSource(title);
      if (titleIn(at, source) !== title || !draft.has(at)) {
        const written = setFrontmatter(source, { title });
        if (written === undefined) {
          return { problem: "The top of this page cannot be read. Mend it in the editor first." };
        }
        draft.write(at, written);
      }
    }
  }

  rewriteLinks(draft, pages, moved);
  return { changes: draft.changes(tree) };
}

/** A new page in a folder, with nothing under its title. */
export function planNewPage(
  input: TreeInput,
  folder: string,
  next: { title: string; name: string; type?: DocType },
): Plan {
  const { pages } = treeOf(input);
  if (next.title.trim() === "") return { problem: "A title is needed." };
  const problem = nameProblem(next.name);
  if (problem) return { problem };
  if (folder === "")
    return { problem: "A page goes in a folder. Top-level folders are the sites." };
  const path = join(folder, next.name);
  if (pages.some((page) => page.path === path || page.path.startsWith(`${path}/`))) {
    return {
      problem:
        next.name === "index"
          ? "This folder already has its own page. A folder can have one."
          : `There is already something named ${next.name} here.`,
    };
  }
  const inherited = folderType(
    path,
    (at) => frontmatterOf(pages.find((page) => page.path === at)?.source ?? "")?.type,
  );
  // A page left to the folder's type starts from that type's template too, and says nothing of it.
  const source = newPageSource(next.title.trim(), next.type ?? inherited, inherited);
  return { changes: [{ path, source, created: true }] };
}

/**
 * A new folder: its own page, with nothing written in it, so that it lists
 * what is put in it until someone writes there, and its file, with its title.
 * The page takes the folder's title.
 */
export function planNewFolder(
  input: TreeInput,
  parent: string,
  next: { title: string; name: string },
): Plan {
  const { pages, folders } = treeOf(input);
  if (next.title.trim() === "") return { problem: "A title is needed." };
  const problem = nameProblem(next.name);
  if (problem) return { problem };
  if (next.name === "index") return { problem: "A folder cannot be named index." };
  const path = join(parent, next.name);
  if (pages.some((page) => page.path === path || page.path.startsWith(`${path}/`))) {
    return { problem: `There is already something named ${next.name} here.` };
  }
  // A folder file left with no pages beside it is the folder's still: the same name is taken.
  const kept = folders.get(path);
  return {
    changes: [
      {
        path: folderFileOf(path),
        kind: "folder",
        folder: folderOrder({ ...kept, title: next.title.trim() }),
        ...(kept ? {} : { created: true as const }),
      },
      { path: indexOf(path), source: "", created: true },
    ],
  };
}

/**
 * A folder's icon, written in its file, which it is given when it has none. An empty name takes
 * the icon away. What its own page still said of the folder moves into the file with it.
 */
export function planFolderIcon(input: TreeInput, folder: string, icon: string): Plan {
  const tree = treeOf(input);
  if (folder === "" || !isFolder(tree.pages, folder)) {
    return { problem: `There is no folder at ${folder || "the top level"}.` };
  }
  const name = icon.trim();
  if (name !== "" && (!NAME_PATTERN.test(name) || name.length > 40)) {
    return {
      problem: "Write an icon's name in lowercase letters, numbers, - and _, such as book-open.",
    };
  }
  const draft = new Draft(tree);
  changeFile(draft, folder, ({ icon: _was, ...info }) =>
    name === "" ? info : { ...info, icon: name },
  );
  return { changes: draft.changes(tree) };
}

/** Removes a page, or a folder with everything in it and its file. */
export function planDelete(input: TreeInput, path: string): Plan {
  const tree = treeOf(input);
  const { pages } = tree;
  const folder = isFolder(pages, path);
  const gone = folder ? under(pages, path) : pages.filter((page) => page.path === path);
  if (gone.length === 0) return { problem: `There is nothing at ${path}.` };
  const draft = new Draft(tree);
  for (const page of gone) draft.remove(page.path);
  if (folder) for (const one of draft.filesUnder(path)) draft.removeFile(one);
  const name = lastOf(path);
  if (name !== "index") unlist(draft, parentOf(path), name);
  return { changes: draft.changes(tree) };
}

/**
 * A copy of a page or a folder beside it. A copy takes no topic, terms or
 * key: those belong to one page. A folder's copy takes its files too, and
 * its title says it is a copy.
 */
export function planDuplicate(input: TreeInput, path: string): Plan {
  const tree = treeOf(input);
  const { pages } = tree;
  const folder = isFolder(pages, path);
  const copied = folder ? under(pages, path) : pages.filter((page) => page.path === path);
  if (copied.length === 0) return { problem: `There is nothing at ${path}.` };
  const name = lastOf(path);
  if (name === "index") return { problem: "A folder's own page is copied with its folder." };
  const parent = parentOf(path);
  const taken = (one: string) =>
    pages.some(
      (page) => page.path === join(parent, one) || page.path.startsWith(`${join(parent, one)}/`),
    );
  let copy = `${name}-copy`;
  for (let n = 2; taken(copy); n++) copy = `${name}-copy-${n}`;
  const target = join(parent, copy);
  const draft = new Draft(tree);
  for (const page of copied) {
    const to = folder ? `${target}${page.path.slice(path.length)}` : target;
    const own = page.path === path || (page.path === indexOf(path) && ownTitle(page.source));
    const top = frontmatterOf(page.source);
    const takes = own || ["topic", "terms", "key"].some((key) => top?.[key] !== undefined);
    const source = takes
      ? setFrontmatter(page.source, {
          topic: undefined,
          terms: undefined,
          key: undefined,
          ...(own ? { title: `${titleIn(page.path, page.source)} (copy)` } : {}),
        })
      : page.source;
    if (source === undefined) return { problem: `The top of ${page.path} cannot be read.` };
    draft.write(to, source);
  }
  if (folder) {
    for (const one of draft.filesUnder(path)) {
      draft.writeFile(`${target}${one.slice(path.length)}`, draft.readFile(one) as FolderInfo);
    }
    const title = folderTitle(path, tree.folders.get(path), draft.read(indexOf(path)));
    const own = draft.read(indexOf(target));
    // The copy's own page says the copy's title when it says one: else its file does.
    if (!ownTitle(own)) {
      draft.writeFile(target, { ...draft.readFile(target), title: `${title} (copy)` });
    } else if (draft.readFile(target)?.title !== undefined) {
      draft.writeFile(target, {
        ...draft.readFile(target),
        title: `${draft.readFile(target)?.title} (copy)`,
      });
    }
  }
  return { changes: draft.changes(tree) };
}

/** What a plan undoes: the changes that put the pages and the folder files back as they were. */
export function inverseOf(input: TreeInput, changes: readonly Change[]): Change[] {
  const { pages, folders } = treeOf(input);
  const before = new Map(pages.map((page) => [page.path, page.source]));
  const folderOf = (file: string) => file.slice(0, -`/${FOLDER_PATH_NAME}`.length);
  return changes.map((change): Change => {
    if (change.kind === "folder") {
      if (change.created) return { path: change.path, kind: "folder", deleted: true };
      const folder = folders.get(folderOf(change.path)) ?? {};
      if (change.deleted) return { path: change.path, kind: "folder", folder, created: true };
      if (change.to !== undefined)
        return { path: change.to, to: change.path, kind: "folder", folder };
      return { path: change.path, kind: "folder", folder };
    }
    if (change.created) return { path: change.path, deleted: true };
    const source = before.get(change.path) as string;
    if (change.deleted) return { path: change.path, source, created: true };
    if (change.to !== undefined) return { path: change.to, to: change.path, source };
    return { path: change.path, source };
  });
}
