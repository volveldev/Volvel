import { isMap, parseDocument, parse as parseYaml, stringify } from "yaml";
import { frontmatterOf, setFrontmatter } from "./page.js";
import type { FolderInfo } from "./schema.js";

/**
 * A folder's file, `folder.yaml`, as documentation reads it (decision 0031). It is the same file
 * every folder of a workspace has: its title at the top, and its description, icon and order in
 * its body.
 *
 *   title: Front desk
 *   schemaVersion: 1
 *   body:
 *     description: Checking clients in and out.
 *     icon: book-open
 *     order: [checking-in, payments]
 *
 * Before 0.13 a folder of pages said these in the frontmatter of its `index.md`, with its order as
 * `pages:`. `moveFolderFrontmatter` moves them, for the codemod of Volvel's own pages, for
 * `volvel upgrade` and for the console's tree.
 */

/** The name of a folder's file, in the folder it names. */
export const FOLDER_FILE_NAME = "folder.yaml";

/** The last part of a folder file's resource path: `handbook/front-desk/folder`. */
export const FOLDER_PATH_NAME = "folder";

const said = (value: unknown): value is string => typeof value === "string" && value !== "";
const names = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : undefined;

/** What a folder's file says, from its title and its body as a resource holds them. */
export function folderInfoOf(resource: { title?: unknown; body?: unknown }): FolderInfo {
  const body = (resource.body ?? {}) as Record<string, unknown>;
  const order = names(body.order);
  return {
    ...(said(resource.title) ? { title: resource.title } : {}),
    ...(said(body.description) ? { description: body.description } : {}),
    ...(said(body.icon) ? { icon: body.icon } : {}),
    ...(order ? { order } : {}),
  };
}

/** A folder's file read from its text. Undefined when it cannot be read as one. */
export function readFolderFile(text: string): FolderInfo | undefined {
  try {
    const read: unknown = parseYaml(text, { version: "1.2" });
    if (read === null || read === undefined) return {};
    if (typeof read !== "object" || Array.isArray(read)) return undefined;
    return folderInfoOf(read as { title?: unknown; body?: unknown });
  } catch {
    return undefined;
  }
}

/** A folder's title and body, as a draft of the folder kind is saved. */
export function folderResourceOf(info: FolderInfo): {
  title?: string;
  body: { description?: string; icon?: string; order?: string[] };
} {
  return {
    ...(said(info.title) ? { title: info.title } : {}),
    body: {
      ...(said(info.description) ? { description: info.description } : {}),
      ...(said(info.icon) ? { icon: info.icon } : {}),
      ...(info.order && info.order.length > 0 ? { order: info.order } : {}),
    },
  };
}

/**
 * A folder's file as text, as `volvel pull` writes one. Given the text it had, what it says
 * besides is kept: comments, and keys this does not know.
 */
export function writeFolderFile(info: FolderInfo, before?: string): string {
  const { title, body } = folderResourceOf(info);
  const fresh = () =>
    stringify(
      { ...(title !== undefined ? { title } : {}), schemaVersion: 1, body },
      { lineWidth: 0 },
    );
  if (before === undefined || before.trim() === "") return fresh();
  const document = parseDocument(before);
  if (document.errors.length > 0 || !isMap(document.contents)) return fresh();
  if (title === undefined) document.delete("title");
  else document.set("title", title);
  document.set("schemaVersion", 1);
  const kept = document.get("body");
  if (!isMap(kept)) document.set("body", body);
  else {
    // `body: {}` grows into lines, as a file is written by hand.
    kept.flow = false;
    for (const key of ["description", "icon", "order"] as const) {
      const value = body[key];
      if (value === undefined) kept.delete(key);
      else kept.set(key, value);
    }
  }
  return document.toString({ lineWidth: 0 });
}

/** What moving a folder's index frontmatter into its folder file gives. */
export interface MovedFrontmatter {
  /** The index page's source with what moved taken out. */
  index: string;
  /** The folder's file as it is to be. */
  folder: FolderInfo;
  /** Whether anything moved: false when the index page said nothing of its folder. */
  moved: boolean;
}

/**
 * Moves what a folder's `index.md` says of its folder into the folder's file (decision 0031): its
 * `pages:` becomes the file's `order`, and its `icon` the file's. Its `title` and `description`
 * move too, and are taken off the page, unless the folder's file already says another: then the
 * page keeps its own (owner, open decision 4). What the folder's file already says is kept.
 * Undefined when the top of the page cannot be read.
 */
export function moveFolderFrontmatter(
  source: string,
  existing: FolderInfo = {},
): MovedFrontmatter | undefined {
  const top = frontmatterOf(source);
  if (top === undefined) return undefined;
  const folder: FolderInfo = { ...existing };
  const changes: Record<string, unknown> = {};
  let moved = false;
  const pages = names(top.pages);
  if (top.pages !== undefined) {
    if (folder.order === undefined && pages && pages.length > 0) folder.order = pages;
    changes.pages = undefined;
    moved = true;
  }
  if (top.icon !== undefined) {
    if (folder.icon === undefined && said(top.icon)) folder.icon = top.icon;
    changes.icon = undefined;
    moved = true;
  }
  for (const key of ["title", "description"] as const) {
    const value = top[key];
    if (!said(value)) continue;
    if (folder[key] === undefined) folder[key] = value;
    // The same words in both places are written once, in the folder's file.
    if (folder[key] === value) {
      changes[key] = undefined;
      moved = true;
    }
  }
  if (!moved) return { index: source, folder, moved: false };
  const written = setFrontmatter(source, changes);
  if (written === undefined) return undefined;
  // A page with nothing left at its top is its Markdown alone.
  const index = written.startsWith("---\n---\n")
    ? written.slice("---\n---\n".length).replace(/^\n/, "")
    : written;
  return { index, folder, moved: true };
}
