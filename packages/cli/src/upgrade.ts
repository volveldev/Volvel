import { access, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  approvalEdgesInCode,
  docsRoots,
  FOLDER_FILE,
  PIPELINE_FILE,
  upgradeFlowFile,
} from "@volvel/manifest";
import { placesOf } from "./build.js";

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
      (/\.flow\.yaml$|\.ts$/.test(entry.name) || entry.name === PIPELINE_FILE) &&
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
  };
  const { config, resources } = await placesOf({ directory: options.directory });
  const roots = [resources, ...config.roots, ...docsRoots(config, resources)];
  for (const file of files) {
    const path = join(options.directory, file);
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

export function describeUpgrade(result: UpgradeResult): string[] {
  const lines: string[] = [];
  if (
    result.files.length === 0 &&
    result.code.length === 0 &&
    result.renamed.length === 0 &&
    result.both.length === 0
  ) {
    return [
      "Nothing to upgrade: no edge leaves an approval without saying which outcome it is, and no folder has a pipeline.yaml.",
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
