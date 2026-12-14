import {
  buildDocSet,
  changelogOf,
  childrenOf,
  type DocEntry,
  type DocSet,
  type FolderInfo,
  frontmatterOf,
  type Manifest,
  orderOf,
  type PageIndex,
  type PageSource,
  readPage,
  resolveLink,
} from "@volvel/docs-engine";
import * as fuzzy from "@volvel/markup/fuzzy";
import type { Described } from "../../help/glossary.tsx";

/** A page, as the workspace's list of documentation gives it. */
export interface DocPage {
  path: string;
  title: string;
  description: string | null;
  /** Before 0.13, on a folder's own page: the order of what is in the folder. Now in its folder's file. */
  pages: string[] | null;
  topic: string | null;
  /** The docs app that serves it, by the app's path. */
  app: string | null;
  url: string | null;
  state: "deployed" | "changed" | "new" | "removed";
  /** For a page kept in a folder of the repository's own: its file. */
  file: string | null;
  /** The path it is deployed at, when a draft renames it. */
  renamedFrom?: string;
  headings: string[];
  terms: { id: string; term: string; aliases: string[]; short: string }[];
  /** The page's whole file, as it is being written. */
  source: string;
  /** The draft's revision, to send back with a save. Null while there is no draft. */
  revision: number | null;
}

export interface DocsApp {
  path: string;
  /** The app's key, which a rename keeps: what its readers' answers are filed under. */
  key: string;
  title: string;
  /** The folder of pages it serves. */
  docs: string;
  /** The table its readers' answers to whether a page helped are kept in, when it asks. */
  feedback?: string | null;
  /** False when the site is switched off: it is not served, and its pages and app are kept. */
  published: boolean;
  /** The app's whole body, so that one setting of it is changed and the rest sent back as it is. */
  body: Record<string, unknown>;
  deployed: boolean;
  /** Whether a draft changes the app, or makes it: it goes with the next deploy. */
  drafted: boolean;
  /** Where the app is served, once it is deployed. */
  url?: string;
  /** Where the app is shown with the workspace's drafts, to its writers alone. */
  preview?: string;
}

/** A table of the workspace's: the one an app keeps its readers' answers in, or one whose path is taken. */
export interface DocsTable {
  path: string;
  state: DocPage["state"];
}

/** A folder's file, `folder.yaml`: what the folder is called, and the order of what is in it (decision 0031). */
export interface DocFolder {
  /** The folder's path. Its file's path is `<path>/folder`. */
  path: string;
  title: string | null;
  description: string | null;
  icon: string | null;
  order: string[] | null;
  state: DocPage["state"];
  /** For a file kept in the repository: where it is. */
  file: string | null;
  /** The draft's revision, to send back with a save. Null while there is no draft. */
  revision: number | null;
}

export interface DocsList {
  apps: DocsApp[];
  /** Deployed apps a draft removes: a deploy of the documentation carries the removal. */
  removedApps?: string[];
  pages: DocPage[];
  /** The files of the folders that hold pages. An instance before 0.13 sends none. */
  folders?: DocFolder[];
  /** Pages that take a term or a topic the product's own help has, as the server found them. */
  issues?: { app: string; path: string; code: string; message: string }[];
  /** The workspace's tables. To someone who may read only the documentation, the ones its apps name. */
  tables: DocsTable[];
}

/**
 * What a deploy of the documentation carries: each page and app that is not
 * deployed as it is, and each draft table an app keeps its readers' answers
 * in, without which the app does not deploy.
 */
export function pendingOf(list: DocsList) {
  const pages = list.pages.filter((page) => page.state !== "deployed");
  // A folder's file goes with its pages: its title and order are the documentation's.
  const folders = (list.folders ?? [])
    .filter((folder) => folder.state !== "deployed")
    .map((folder) => ({ ...folder, path: `${folder.path}/folder` }));
  const apps = list.apps.filter((app) => !app.deployed || app.drafted);
  const named = new Set(list.apps.map((app) => app.feedback).filter(Boolean));
  const tables = list.tables.filter(
    (table) => table.state !== "deployed" && table.state !== "removed" && named.has(table.path),
  );
  // A removal of an app is a change like any other, and a page removed beside it needs it.
  const removed = list.removedApps ?? [];
  return {
    pages,
    apps,
    tables,
    folders,
    paths: [...pages, ...folders, ...apps, ...tables].map((one) => one.path).concat(removed),
    count: pages.length + folders.length + apps.length + tables.length + removed.length,
  };
}

/** The app whose folder holds a page's path, deployed or not. */
export const appFor = (apps: readonly DocsApp[], path: string) =>
  apps.find((app) => path.startsWith(`${app.docs}/`));

/** A page's path under its app's folder: what its links are written from. */
export const inApp = (app: DocsApp | undefined, path: string) =>
  app ? path.slice(app.docs.length + 1) : path;

/** What a page's links, topics and terms are checked against: the other pages of its app. */
export function indexOf(list: DocsList, app: DocsApp | undefined): PageIndex[] {
  if (!app) return [];
  return list.pages
    .filter((page) => page.state !== "removed" && page.path.startsWith(`${app.docs}/`))
    .map((page) => {
      // What it says of its type and its place is read from its source, which the list carries:
      // an instance that lists no more than a page's topic and terms is understood the same.
      const top = frontmatterOf(page.source);
      const strings = (value: unknown) =>
        Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];
      return {
        path: inApp(app, page.path),
        topic: page.topic,
        terms: page.terms.map((term) => term.id),
        headings: page.headings,
        type: typeof top?.type === "string" ? top.type : null,
        subjects: strings(top?.subjects),
        moved_from: strings(top?.moved_from),
      };
    });
}

/** The subjects the pages of an app name, with how many pages name each: what a page's own can be chosen from. */
export function subjectsOf(index: readonly PageIndex[]): { subject: string; pages: number }[] {
  const counts = new Map<string, number>();
  for (const page of index) {
    for (const subject of new Set(page.subjects ?? [])) {
      counts.set(subject, (counts.get(subject) ?? 0) + 1);
    }
  }
  return [...counts]
    .map(([subject, pages]) => ({ subject, pages }))
    .sort((a, b) => b.pages - a.pages || a.subject.localeCompare(b.subject));
}

/** Each folder's file that is not on its way out, by the folder's path in the workspace. */
export function folderFilesOf(list: DocsList): Map<string, FolderInfo> {
  return new Map(
    (list.folders ?? [])
      .filter((folder) => folder.state !== "removed")
      .map((folder) => [
        folder.path,
        {
          ...(folder.title ? { title: folder.title } : {}),
          ...(folder.description ? { description: folder.description } : {}),
          ...(folder.icon ? { icon: folder.icon } : {}),
          ...(folder.order ? { order: folder.order } : {}),
        },
      ]),
  );
}

/** The files of an app's folders, by each folder's path under the app's: `""` for its own. */
export function appFoldersOf(list: DocsList, app: DocsApp | undefined): Map<string, FolderInfo> {
  const out = new Map<string, FolderInfo>();
  if (!app) return out;
  for (const [path, info] of folderFilesOf(list)) {
    if (path === app.docs) out.set("", info);
    else if (path.startsWith(`${app.docs}/`)) out.set(inApp(app, path), info);
  }
  return out;
}

/** The file of the folder a page is in, by the page's path in the workspace. */
export const folderOfPage = (list: DocsList, path: string): FolderInfo | undefined =>
  folderFilesOf(list).get(path.split("/").slice(0, -1).join("/"));

/**
 * An app's pages as the site will be: the navigation, the types and what is related. The pages
 * other than the one being written are read once for the list; the one being written is read
 * as it is typed.
 */
export function entriesOf(list: DocsList, app: DocsApp | undefined): DocEntry[] {
  if (!app) return [];
  const folders = folderFilesOf(list);
  return list.pages
    .filter((page) => page.state !== "removed" && page.path.startsWith(`${app.docs}/`))
    .map((page) => {
      const folder = folders.get(page.path.split("/").slice(0, -1).join("/"));
      return readPage(inApp(app, page.path), page.source, folder ? { folder } : {}).entry;
    });
}

export function setOf(
  others: readonly DocEntry[],
  current: DocEntry,
  folders?: ReadonlyMap<string, FolderInfo>,
): DocSet {
  return buildDocSet([...others.filter((one) => one.path !== current.path), current], {
    ...(folders ? { folders } : {}),
  }).set;
}

/** Every term the workspace's pages define, whichever app they are in. */
export const termsOf = (list: DocsList) =>
  list.pages
    .filter((page) => page.state !== "removed")
    .flatMap((page) => page.terms.map((term) => ({ ...term, page })));

/** Whether a page can be moved or renamed from here: one written here, that is not on its way out. */
export const movable = (page: DocPage | undefined): page is DocPage =>
  page !== undefined && page.file === null && page.state !== "removed";

/** The pages as a tree's changes are planned over: every page that is not on its way out. */
export function sourcesOf(list: DocsList): PageSource[] {
  return list.pages
    .filter((page) => page.state !== "removed")
    .map((page) => ({ path: page.path, source: page.source }));
}

/** The pages and their folders' files, as a tree's changes are planned over. */
export function treeOf(list: DocsList): { pages: PageSource[]; folders: Map<string, FolderInfo> } {
  return { pages: sourcesOf(list), folders: folderFilesOf(list) };
}

/** A row of the tree of pages: a folder, or a page. */
export interface DocRow {
  /** A page's path, or `dir:` and a folder's path. */
  id: string;
  kind: "page" | "folder";
  path: string;
  name: string;
  title: string;
  /** For a page: itself. For a folder: its own page, when it has one. */
  page: DocPage | undefined;
  /** For a folder: its file, when it has one. */
  folder?: DocFolder | undefined;
  /** For a folder: the docs app that publishes it as a site, when it is a top-level one. */
  site: DocsApp | undefined;
  /** For a folder: what is in it, in order. */
  children?: DocRow[];
}

export const folderId = (path: string) => `dir:${path}`;
export const isFolderId = (id: string) => id.startsWith("dir:");
export const pathOfId = (id: string) => (isFolderId(id) ? id.slice("dir:".length) : id);

/**
 * The pages as their folders, from the top: each top-level folder, and in
 * each folder what its file lists first, then the rest by title. A folder is
 * named by its file's title (decision 0031), else by its own page's title,
 * else from its name.
 */
export function rowsOf(list: DocsList): DocRow[] {
  const sources = treeOf(list);
  const files = new Map((list.folders ?? []).map((one) => [one.path, one]));
  const byPath = new Map(list.pages.map((page) => [page.path, page]));
  const removed = list.pages.filter((page) => page.state === "removed");
  const join = (folder: string, name: string) => (folder === "" ? name : `${folder}/${name}`);
  const folder = (path: string): DocRow[] => {
    const held = new Map(childrenOf(sources, path).map((one) => [one.name, one]));
    const rows = orderOf(sources, path).map((name): DocRow => {
      const one = held.get(name) as { name: string; title: string; folder: boolean };
      const at = join(path, name);
      if (!one.folder) {
        return {
          id: at,
          kind: "page",
          path: at,
          name,
          title: one.title,
          page: byPath.get(at),
          site: undefined,
        };
      }
      return {
        id: folderId(at),
        kind: "folder",
        path: at,
        name,
        title: one.title,
        page: byPath.get(`${at}/index`),
        folder: files.get(at),
        site: path === "" ? list.apps.find((app) => app.docs === at) : undefined,
        children: folder(at),
      };
    });
    // What a draft removes is still shown, at the end of its folder, until it is deployed.
    for (const page of removed) {
      const parent = page.path.split("/").slice(0, -1).join("/");
      const name = page.path.split("/").at(-1) as string;
      if (parent === path && name !== "index") {
        rows.push({
          id: page.path,
          kind: "page",
          path: page.path,
          name,
          title: page.title,
          page,
          site: undefined,
        });
      }
    }
    return rows;
  };
  return folder("");
}

/** Every folder of the tree, by path, outermost first: where something can be moved to. */
export function foldersOf(rows: readonly DocRow[]): DocRow[] {
  return rows.flatMap((row) =>
    row.kind === "folder" ? [row, ...foldersOf(row.children ?? [])] : [],
  );
}

/** The row with an id, wherever it is in the tree. */
export function findRow(rows: readonly DocRow[], id: string): DocRow | undefined {
  for (const row of rows) {
    if (row.id === id) return row;
    const found = row.children ? findRow(row.children, id) : undefined;
    if (found) return found;
  }
  return undefined;
}

/**
 * Where Move up or Move down takes a row (#837): before the row above it in its folder, or after
 * the row below it, as a drag there would. None at the ends of its folder, and none for a
 * top-level folder, as the top level is listed by name. A page a draft removes is drawn at the end
 * of its folder but is not in its order: it is not moved, and nothing is moved past it.
 */
export function stepOf(
  rows: readonly DocRow[],
  id: string,
  by: -1 | 1,
): { target: string; position: "before" | "after" } | undefined {
  const removed = (row: DocRow) => row.kind === "page" && row.page?.state === "removed";
  const holder = (list: readonly DocRow[]): readonly DocRow[] | undefined => {
    for (const row of list) {
      if (row.children?.some((one) => one.id === id)) return row.children;
      const found = row.children ? holder(row.children) : undefined;
      if (found) return found;
    }
    return undefined;
  };
  const beside = holder(rows);
  const own = beside?.find((row) => row.id === id);
  if (!beside || !own || removed(own)) return undefined;
  const ordered = beside.filter((row) => !removed(row));
  const next = ordered[ordered.indexOf(own) + by];
  if (!next) return undefined;
  return { target: next.id, position: by < 0 ? "before" : "after" };
}

/** The rows whose title or name has what is typed, with the folders they are in. */
export function filterRows(rows: readonly DocRow[], typed: string): DocRow[] {
  const wanted = typed.trim().toLowerCase();
  if (wanted === "") return [...rows];
  return rows.flatMap((row) => {
    const own = fuzzy.matches(wanted, row.title, row.name);
    if (row.kind === "page") return own ? [row] : [];
    const inside = filterRows(row.children ?? [], wanted);
    return own || inside.length > 0
      ? [{ ...row, children: own ? (row.children ?? []) : inside }]
      : [];
  });
}

/** What a page of the workspace is drawn with: where its links lead, and what its terms mean. */
export function resolvers(options: {
  list: DocsList;
  page: Pick<DocPage, "path">;
  /** The console's address of a page of documentation, by the page's path in the workspace. */
  address: (path: string) => string;
  /** The product's own help, for its terms. */
  product: Manifest | undefined;
  /** What the workspace's resources are for, as far as the reader may know. */
  described: readonly Described[];
}) {
  const { list, page, address, product, described } = options;
  const app = appFor(list.apps, page.path);
  const index = indexOf(list, app);
  const set = {
    pages: new Set(index.map((one) => one.path)),
    topics: Object.fromEntries(index.flatMap((one) => (one.topic ? [[one.topic, one.path]] : []))),
  };
  const terms = termsOf(list);
  return {
    link: (href: string) => {
      if (/^(https?:|mailto:)/i.test(href)) return href;
      if (!app) return null;
      const target = resolveLink(set, inApp(app, page.path), href);
      if ("missing" in target) return null;
      return `${address(`${app.docs}/${target.path}`)}${target.anchor ? `#${target.anchor}` : ""}`;
    },
    term: (props: Record<string, string>) => {
      if (props.id) {
        const own = terms.find((term) => term.id === props.id);
        if (own) {
          return own.page.path === page.path
            ? { short: own.short }
            : { short: own.short, href: address(own.page.path) };
        }
        const theirs = product?.terms[props.id];
        return theirs ? { short: theirs.short } : null;
      }
      // A resource: what it is for, when the reader may know.
      const kind = ["table", "script", "flow", "app", "connection", "query"].find(
        (one) => props[one],
      );
      const found = kind
        ? described.find((one) => one.kind === kind && one.path === props[kind])
        : undefined;
      if (!found) return null;
      const short = props.column
        ? found.columns?.find((column) => column.name === props.column)?.description
        : found.description;
      return short ? { short } : null;
    },
  };
}

/**
 * The terms `::glossary` lists on a page in the console: those defined by the
 * pages of the page's collection, in its site, or by every page of the site.
 */
export function glossaryFor(
  list: DocsList,
  page: Pick<DocPage, "path">,
  scope: "collection" | "site",
  address: (path: string) => string,
) {
  const app = appFor(list.apps, page.path);
  const root = app ? `${app.docs}/` : `${page.path.split("/")[0]}/`;
  const inside = page.path.startsWith(root) ? page.path.slice(root.length) : page.path;
  const collection = inside.includes("/") ? `${root}${inside.split("/")[0]}/` : undefined;
  return termsOf(list)
    .filter((term) => term.page.path.startsWith(root))
    .filter(
      (term) =>
        scope === "site" || collection === undefined || term.page.path.startsWith(collection),
    )
    .map((term) => ({
      id: term.id,
      term: term.term,
      short: term.short,
      ...(term.aliases.length > 0 ? { aliases: term.aliases } : {}),
      href: address(term.page.path),
      page: term.page.title,
    }));
}

/**
 * The entries `::changelog` lists on a page in the console: the changelog of the page's own site,
 * newest first, as the site will draw it. A page in the list carries no last-updated day, so an
 * entry with no `date:` and none in its name is drawn without one here.
 */
export function changelogFor(
  list: DocsList,
  page: Pick<DocPage, "path">,
  query: { folder?: string; subject?: string },
  address: (path: string) => string,
) {
  const app = appFor(list.apps, page.path);
  // A folder no app names yet is the root of the site it will be: its top folder, as an app's docs is.
  const docs = app?.docs ?? page.path.split("/")[0] ?? "";
  if (docs === "" || !page.path.includes("/")) return [];
  const pages = new Map(
    list.pages
      .filter((one) => one.state !== "removed" && one.path.startsWith(`${docs}/`))
      .map((one) => {
        const entry = readPage(one.path.slice(docs.length + 1), one.source).entry;
        return [entry.path, entry] as const;
      }),
  );
  return changelogOf({ pages }, query).map((entry) => ({
    id: entry.path.replace(/[^a-z0-9_-]+/g, "-"),
    title: entry.title,
    href: address(`${docs}/${entry.path}`),
    ...(entry.date ? { date: entry.date } : {}),
    tree: entry.page.tree,
  }));
}
