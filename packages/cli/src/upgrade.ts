import { access, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import {
  FOLDER_FILE_NAME,
  moveFolderFrontmatter,
  readFolderFile,
  writeFolderFile,
} from "@volvel/docs-engine";
import {
  approvalEdgesInCode,
  docsRoots,
  FOLDER_FILE,
  FOLDER_KIND,
  newFileOf,
  PIPELINE_FILE,
  pagesOnlyFolders,
  parseRepositoryFiles,
  resourceFileName,
  upgradeFlowFile,
} from "@volvel/manifest";
import { placesOf, resourceFiles, WORKSPACE_KINDS } from "./build.js";

/*
 * `volvel upgrade`: brings the repository's files to the shape the flow model of 0.8 reads. An
 * approval leaves by `approved`, `refused` or `timed_out`, each an edge that says which. A flow
 * file is rewritten, with what `upgradeFlowBody` in @volvel/manifest does: the control plane runs
 * the same on what it holds, so a flow that is not upgraded here still deploys and runs as it did.
 * A flow written in TypeScript with `defineFlow` is not rewritten: each edge is listed, by file and
 * line, with what to write.
 *
 * From 0.13 it also renames each pipeline's `pipeline.yaml` to `folder.yaml`, the file of every
 * folder (decision 0031), with the same text. A `pipeline.yaml` is renamed only where a build reads
 * it as a folder's file: in a folder under the resource folder or one of `roots`.
 *
 * And it moves what each docs folder's `index.md` says of the folder into the `folder.yaml` beside
 * it: `pages:` becomes `order`, and `icon` moves. The title and the description move too, unless
 * a `folder.yaml` there already says another: then the page keeps its own. It is the move the
 * codemod made for Volvel's own documentation (`moveFolderFrontmatter` in @volvel/docs-engine).
 *
 * And it moves the `folder.yaml` of a folder that holds only pages from the resource folder, where
 * the console wrote it before (`platform/guide/folder.yaml`), to beside its pages under the docs
 * root (`platform/docs/guide/folder.yaml`), where the console writes it now (decision 0031, #846).
 */

export interface UpgradeResult {
  dryRun: boolean;
  /** The flow files rewritten, or that would be. */
  files: string[];
  /** Edges in code that leave an approval without an outcome. */
  code: { file: string; line: number; edge: string; write: string }[];
  /** Each `pipeline.yaml` renamed to the `folder.yaml` beside it, or that would be. */
  renamed: string[];
  /** Each `pipeline.yaml` left as it is, since a `folder.yaml` is beside it already. */
  both: string[];
  /** Each docs folder's `index.md` whose frontmatter moved into its `folder.yaml`, or would. */
  docs: string[];
  /** Each folder file of a folder of pages only moved beside its pages, or that would be: from, to. */
  placed: { from: string; to: string }[];
  /** Each `index.md` or `folder.yaml` that could not be read, so nothing moved. */
  unreadable: string[];
}

const SKIPPED = new Set(["node_modules", ".git", "dist", ".platform", ".next", "coverage"]);

async function walk(directory: string, root: string, found: string[]): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.isDirectory()) {
      if (!SKIPPED.has(entry.name) && !entry.name.startsWith(".")) {
        await walk(join(directory, entry.name), root, found);
      }
    } else if (
      entry.isFile() &&
      (/\.flow\.yaml$|\.ts$/.test(entry.name) ||
        entry.name === PIPELINE_FILE ||
        entry.name === "index.md") &&
      !/\.d\.ts$/.test(entry.name)
    ) {
      found.push(relative(root, join(directory, entry.name)).split(sep).join("/"));
    }
  }
}

/** Upgrades the flow files of a repository, and lists what in its code needs a person. */
export async function upgradeRepository(options: {
  directory: string;
  dryRun: boolean;
}): Promise<UpgradeResult> {
  const files: string[] = [];
  await walk(options.directory, options.directory, files);
  const result: UpgradeResult = {
    dryRun: options.dryRun,
    files: [],
    code: [],
    renamed: [],
    both: [],
    docs: [],
    placed: [],
    unreadable: [],
  };
  const { config, resources } = await placesOf({ directory: options.directory });
  const docs = docsRoots(config, resources);
  const roots = [resources, ...config.roots, ...docs];
  // A folder file the console wrote in the resource folder moves beside its pages first, so what an
  // index.md says of its folder moves into that file, where it is now. A dry run reads it where it is.
  result.placed = await placeFolderFiles(options, resources, config, docs);
  const placedFrom = new Map(
    result.placed.map((one) => [
      join(options.directory, one.to),
      join(options.directory, one.from),
    ]),
  );
  for (const file of files) {
    const path = join(options.directory, file);
    if (file === "index.md" || file.endsWith("/index.md")) {
      // A docs folder's own page, in a folder under a docs root: the top of one is no folder.
      const folder = file.slice(0, Math.max(0, file.length - "/index.md".length));
      if (!docs.some((root) => folder.startsWith(`${root}/`))) continue;
      const beside = join(options.directory, folder, FOLDER_FILE_NAME);
      const before = await readFile(
        options.dryRun ? (placedFrom.get(beside) ?? beside) : beside,
        "utf8",
      ).catch(() => undefined);
      const existing = before === undefined ? {} : readFolderFile(before);
      const moved =
        existing === undefined
          ? undefined
          : moveFolderFrontmatter(await readFile(path, "utf8"), existing);
      if (moved === undefined) {
        result.unreadable.push(existing === undefined ? `${folder}/${FOLDER_FILE_NAME}` : file);
        continue;
      }
      if (!moved.moved) continue;
      result.docs.push(file);
      if (!options.dryRun) {
        await writeFile(beside, writeFolderFile(moved.folder, before));
        await writeFile(path, moved.index);
      }
      continue;
    }
    if (file === PIPELINE_FILE || file.endsWith(`/${PIPELINE_FILE}`)) {
      // Only a folder's file a build reads: not at the top of a root, and not outside every one.
      const folder = file.slice(0, Math.max(0, file.length - `/${PIPELINE_FILE}`.length));
      if (!roots.some((root) => folder.startsWith(`${root}/`))) continue;
      const beside = join(options.directory, folder, FOLDER_FILE);
      if (
        await access(beside).then(
          () => true,
          () => false,
        )
      ) {
        result.both.push(file);
        continue;
      }
      result.renamed.push(file);
      if (!options.dryRun) await rename(path, beside);
      continue;
    }
    const text = await readFile(path, "utf8");
    if (file.endsWith(".flow.yaml")) {
      const upgraded = upgradeFlowFile(text);
      if (upgraded === undefined) continue;
      result.files.push(file);
      if (!options.dryRun) await writeFile(path, upgraded);
    } else if (text.includes("defineFlow") && text.includes("step.approval")) {
      for (const one of approvalEdgesInCode(text)) {
        result.code.push({ file, line: one.line, edge: one.edge, write: one.write });
      }
    }
  }
  return result;
}

/**
 * Moves the file of each folder that holds only pages from where the console wrote it before 0.13.0
 * (`<resources>/<folder>/folder.yaml`) to beside its pages (`<resources>/docs/<folder>/folder.yaml`,
 * or in the folder that `docs:` names), by the rule the console writes by (`newFileOf` with
 * `pagesOnlyFolders`). A repository that does not build is left as it is: the build says why.
 */
async function placeFolderFiles(
  options: { directory: string; dryRun: boolean },
  resources: string,
  config: Awaited<ReturnType<typeof placesOf>>["config"],
  docs: readonly string[],
): Promise<{ from: string; to: string }[]> {
  const parsed = parseRepositoryFiles(await resourceFiles(options.directory, config, docs), {
    folder: resources,
    roots: config.roots,
    kinds: WORKSPACE_KINDS,
    docs,
  });
  if (parsed.problems.length > 0) return [];
  const pagesOnly = pagesOnlyFolders(parsed.manifests);
  const placed: { from: string; to: string }[] = [];
  for (const manifest of parsed.manifests) {
    if (manifest.kind !== FOLDER_KIND) continue;
    const from = parsed.files.get(manifest.key ?? manifest.path);
    const was = `${resources}/${resourceFileName(manifest.kind, manifest.path)}`;
    const to = newFileOf(manifest, resources, pagesOnly, docs);
    if (from !== was || to === was) continue;
    placed.push({ from, to });
    if (!options.dryRun) {
      await mkdir(dirname(join(options.directory, to)), { recursive: true });
      await rename(join(options.directory, from), join(options.directory, to));
    }
  }
  return placed;
}

export function describeUpgrade(result: UpgradeResult): string[] {
  const lines: string[] = [];
  if (
    result.files.length === 0 &&
    result.code.length === 0 &&
    result.renamed.length === 0 &&
    result.both.length === 0 &&
    result.docs.length === 0 &&
    result.placed.length === 0 &&
    result.unreadable.length === 0
  ) {
    return [
      "Nothing to upgrade: no edge leaves an approval without saying which outcome it is, no folder has a pipeline.yaml, no docs folder's index.md says what its folder.yaml says, and each docs folder's folder.yaml is beside its pages.",
    ];
  }
  const files = (count: number) => `${count} pipeline.yaml file${count === 1 ? "" : "s"}`;
  if (result.renamed.length > 0) {
    lines.push(
      result.dryRun
        ? `${files(result.renamed.length)} would be renamed to folder.yaml (nothing was changed):`
        : `Renamed ${files(result.renamed.length)} to folder.yaml:`,
    );
    for (const file of result.renamed) lines.push(`  ${file}`);
  }
  if (result.both.length > 0) {
    lines.push(
      `${files(result.both.length)} not renamed, because a folder.yaml is beside each. Copy what you want to keep into the folder.yaml, then remove the pipeline.yaml:`,
    );
    for (const file of result.both) lines.push(`  ${file}`);
  }
  if (result.docs.length > 0) {
    const folders = (count: number) => `${count} docs folder${count === 1 ? "" : "s"}`;
    lines.push(
      result.dryRun
        ? `The title, description, icon and order of ${folders(result.docs.length)} would move from index.md into folder.yaml (nothing was changed):`
        : `Moved the title, description, icon and order of ${folders(result.docs.length)} from index.md into folder.yaml:`,
    );
    for (const file of result.docs) lines.push(`  ${file}`);
    lines.push("A folder's pages: is now order: in its folder.yaml.");
  }
  if (result.placed.length > 0) {
    const count = `${result.placed.length} docs folder${result.placed.length === 1 ? "" : "s"}`;
    lines.push(
      result.dryRun
        ? `The folder.yaml of ${count} would move beside its pages (nothing was changed):`
        : `Moved the folder.yaml of ${count} beside its pages:`,
    );
    for (const one of result.placed) lines.push(`  ${one.from} -> ${one.to}`);
  }
  if (result.unreadable.length > 0) {
    lines.push(
      `${result.unreadable.length} file${result.unreadable.length === 1 ? "" : "s"} could not be read, so nothing moved for ${result.unreadable.length === 1 ? "its folder" : "their folders"}. Mend each, then run volvel upgrade again:`,
    );
    for (const file of result.unreadable) lines.push(`  ${file}`);
  }
  if (result.files.length > 0) {
    lines.push(
      result.dryRun
        ? `${result.files.length} flow file${result.files.length === 1 ? "" : "s"} would be rewritten (nothing was changed):`
        : `Rewrote ${result.files.length} flow file${result.files.length === 1 ? "" : "s"}:`,
    );
    for (const file of result.files) lines.push(`  ${file}`);
    lines.push(
      "An edge out of an approval that said nothing is now `approved`, and its `error` edge is now a `refused` edge and a `timed_out` edge to the same step.",
    );
  }
  if (result.code.length > 0) {
    lines.push(
      `${result.code.length} edge${result.code.length === 1 ? "" : "s"} in code cannot be rewritten here. Write each by hand:`,
    );
    for (const one of result.code) {
      lines.push(`  ${one.file}:${one.line}  ${one.edge}  ->  ${one.write}`);
    }
  }
  return lines;
}
