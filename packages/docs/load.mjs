// Reads the product's pages into a set. The build and the check both start here.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildDocSet,
  FOLDER_FILE_NAME,
  frontmatterOf,
  pagePath,
  readFolderFile,
  readPage,
  redirectMap,
} from "@volvel/docs-engine";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const VERSION = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8")).version;

/** Where pages come from, and the folder under the docs root each is read into. */
const ROOTS = [
  { folder: join(HERE, "content"), under: "" },
  // Written by the generators, never by hand: `pnpm docs:generate`. They are written where they
  // are shown (`develop/reference/errors.md`), so both folders mount at the root.
  { folder: join(HERE, "generated"), under: "" },
];

function filesUnder(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .sort()
    .flatMap((name) => {
      const full = join(folder, name);
      return statSync(full).isDirectory() ? filesUnder(full) : [full];
    });
}

/** The folder a `folder.yaml` names, by its name under the docs root: `""` for the root's own. */
const folderOfFile = (name) =>
  name === FOLDER_FILE_NAME ? "" : name.slice(0, -`/${FOLDER_FILE_NAME}`.length);

/** Every page, read, with what is wrong with any of them. */
export function loadDocs() {
  const issues = [];
  const entries = [];
  const assets = new Set();
  // Each folder's file, `folder.yaml`: its title, description, icon and order (decision 0031).
  const folders = new Map();
  for (const { folder, under } of ROOTS) {
    for (const file of filesUnder(folder)) {
      const name = join(under, relative(folder, file)).split("\\").join("/");
      if (name !== FOLDER_FILE_NAME && !name.endsWith(`/${FOLDER_FILE_NAME}`)) continue;
      const at = folderOfFile(name);
      const read = readFolderFile(readFileSync(file, "utf8"));
      if (read === undefined || folders.has(at)) {
        issues.push({
          path: at === "" ? "folder" : `${at}/folder`,
          kind: "folder",
          line: 1,
          column: 1,
          code: read === undefined ? "folder_unreadable" : "path_twice",
          message:
            read === undefined
              ? `${name} cannot be read. It is YAML: title, schemaVersion: 1, and a body.`
              : `${name} is both in content and in generated. Generated files are never written by hand: take the one you wrote out.`,
          severity: "error",
        });
        continue;
      }
      folders.set(at, read);
    }
  }
  // Each page as written, for "Copy as Markdown" on /docs.
  const sources = new Map();
  // Where pages were, read from the frontmatter as written, so that a page that moved is
  // understood by any version of the schema.
  const moved = [];
  const seen = new Set();
  const written = new Set();
  for (const { folder, under } of ROOTS) {
    for (const file of filesUnder(folder)) {
      const name = join(under, relative(folder, file)).split("\\").join("/");
      // The API's description is kept beside its page for the website. Every instance
      // serves its own, so the console carries no copy.
      if (name.endsWith("openapi.json")) continue;
      if (name === FOLDER_FILE_NAME || name.endsWith(`/${FOLDER_FILE_NAME}`)) continue;
      if (!name.endsWith(".md")) {
        assets.add(name);
        continue;
      }
      const named = pagePath(name);
      if ("problem" in named) {
        issues.push({
          path: name,
          line: 1,
          column: 1,
          code: "path_invalid",
          message: named.problem,
          severity: "error",
        });
        continue;
      }
      const text = readFileSync(file, "utf8");
      const was = frontmatterOf(text)?.moved_from;
      if (Array.isArray(was)) {
        moved.push({ path: named.path, movedFrom: was.filter((one) => typeof one === "string") });
      }
      if (seen.has(named.path)) {
        issues.push({
          path: named.path,
          line: 1,
          column: 1,
          code: "path_twice",
          message: `A page of content and a generated page are both at ${named.path}. Generated pages are never written by hand: move or rename the page you wrote.`,
          severity: "error",
        });
        continue;
      }
      seen.add(named.path);
      if (folder === join(HERE, "content")) written.add(named.path);
      sources.set(named.path, text);
      const parent = named.path.split("/").slice(0, -1).join("/");
      const read = readPage(named.path, text, {
        profile: "product",
        folder: folders.get(parent),
      });
      entries.push(read.entry);
      issues.push(...read.issues);
    }
  }
  const built = buildDocSet(entries, { folders, asset: (path) => assets.has(path) });
  issues.push(...built.issues);
  // Pages that were deleted are said in a file: old path to the page that answers for it.
  const file = join(HERE, "redirects.json");
  const deleted = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const { redirects, problems } = redirectMap(new Set(built.set.pages.keys()), moved, deleted);
  for (const one of problems) {
    issues.push({
      path: one.path,
      line: 1,
      column: 1,
      code: one.code,
      message: one.message,
      severity: "error",
    });
  }
  return { set: built.set, issues, assets, redirects, sources, written, folders };
}

export function report(issues) {
  for (const issue of issues) {
    const file = issue.kind === "folder" ? `${issue.path}.yaml` : `${issue.path}.md`;
    console.error(`${file}:${issue.line}:${issue.column}  ${issue.message}`);
  }
}
