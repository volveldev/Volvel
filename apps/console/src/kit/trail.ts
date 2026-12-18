/**
 * The breadcrumb's folders (decision 0031, section 11; #767): between the section and the open
 * object, the trail names each folder the object is in, by its title, with its path in a tooltip.
 * Worked out here, apart from the shell, so the rules are tested once: every screen's trail is the
 * shell's one `Crumbs` (POLISH-013).
 */

import { trimTrailingSlashes } from "@volvel/markup/slashes";
import { pipelineHref } from "../pipelines/pipelineRows.ts";
import { openedAt } from "../recent.ts";
import { type FolderFacts, foldersAbove, folderTitle, nameOf } from "./folderTree.ts";
import { folderHref } from "./objects.tsx";

/** What is open, by its path, and whether it is a folder itself (a folder's page, a pipeline's). */
export interface Place {
  path: string;
  folder: boolean;
}

const IN_WORKSPACE = /^\/t\/[^/]+\/workspaces\/[^/]+\/(.+)$/;

/**
 * The path of what an address opens, for the trail. Undefined for a page that is in no folder: a
 * list, a run, a setting. `openAt` is the address's `?folder=`: Documentation opened at a folder
 * shows that folder's own page, so the trail is that folder's.
 */
export function placeAt(
  address: string,
  query?: string | null,
  openAt?: string | null,
): Place | undefined {
  const rest = IN_WORKSPACE.exec(address)?.[1];
  if (!rest) return undefined;
  const decoded = (text: string) => trimTrailingSlashes(decodeURIComponent(text));
  if (rest === "docs" && openAt) return { path: trimTrailingSlashes(openAt), folder: true };
  const folder = /^(?:resources\/f|pipelines\/p)\/(.+)$/.exec(rest)?.[1];
  if (folder) return { path: decoded(folder), folder: true };
  const item =
    /^pipelines\/edit\/(.+)$/.exec(rest)?.[1] ??
    /^resources\/edit\/[^/]+\/(.+)$/.exec(rest)?.[1] ??
    /^dashboards\/at\/(.+)$/.exec(rest)?.[1];
  if (item) return { path: decoded(item), folder: false };
  const opened = openedAt(address, query);
  return opened && opened.kind !== "folder" ? { path: opened.ref, folder: false } : undefined;
}

/**
 * The screens that draw the workspace's folders as a tree (#764), and Documentation's tree of
 * pages: `?folder=` opens each at that folder.
 */
const TREE_SECTIONS = new Set([
  "docs",
  "scripts",
  "flows",
  "screens",
  "apps",
  "extensions",
  "triggers",
  "tables",
  "queries",
  "sources",
  "dashboards",
  "connections",
  "variables",
]);

/**
 * Where a folder's crumb leads: on the folder page, to that folder's page; on Pipelines, to that
 * pipeline's page, since a folder that holds a pipeline is one; on a screen with a folder tree, to
 * that screen's tree opened at that folder; elsewhere, to its folder page.
 */
export function folderCrumbHref(link: string, section: string, folder: string): string {
  if (section === "pipelines") return pipelineHref(link, folder);
  if (TREE_SECTIONS.has(section)) {
    return `${link}/${section}?folder=${encodeURIComponent(folder)}`;
  }
  return folderHref(link, folder);
}

/** One crumb of the trail. */
export interface Crumb {
  /** What it says: a folder's title, else the last part of its path. */
  label: string;
  /** Its path, said in its tooltip. */
  path: string;
  href: string;
}

/** The folders a place is in, from the top, each as a crumb. A folder's own page is not one. */
export function folderCrumbs(
  place: Place,
  facts: FolderFacts,
  hrefOf: (folder: string) => string,
): Crumb[] {
  return foldersAbove(place.path).map((folder) => ({
    label: folderTitle(folder, facts),
    path: folder,
    href: hrefOf(folder),
  }));
}

/**
 * What the open object's crumb says, once the folders above it are crumbs of their own: a name
 * the page gave it, unless that is only its path; else, for a folder, its title; else the last
 * part of its path.
 */
export function objectLabel(place: Place, named: string | undefined, facts: FolderFacts): string {
  if (named && named !== place.path) return named;
  return place.folder ? folderTitle(place.path, facts) : nameOf(place.path);
}

/** The crumbs kept from the start, and from the end, when a trail folds. */
export const KEEP_FIRST = 1;
export const KEEP_LAST = 2;

/**
 * A long trail folded: the first crumb and the last two are kept, and the ones between become
 * one "…" that opens a menu of them. A trail of three or fewer is not folded. `crumbs` is the whole
 * trail: the section, the folders and the object.
 */
export function foldTrail<T>(crumbs: readonly T[]): { kept: T[]; folded: T[]; at: number } {
  if (crumbs.length <= KEEP_FIRST + KEEP_LAST) {
    return { kept: [...crumbs], folded: [], at: -1 };
  }
  return {
    kept: [...crumbs.slice(0, KEEP_FIRST), ...crumbs.slice(-KEEP_LAST)],
    folded: crumbs.slice(KEEP_FIRST, -KEEP_LAST),
    at: KEEP_FIRST,
  };
}
