import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

/*
 * After a folder is moved in the console (decision 0031, section 9), the resources the repository
 * defines are at their new paths in the workspace, and the repository still says the old ones. A
 * deploy of the repository that says them is refused until it says the new paths. `volvel pull`
 * lists each line of the repository's TypeScript that says a moved path, with what to write, as
 * `volvel upgrade` lists the approval edges it cannot rewrite, and each YAML file to move.
 */

/** A resource of the repository that the console moved, as `resource-files` says it. */
export interface MovedResource {
  kind: string;
  key: string;
  from: string;
  to: string;
  file?: string | undefined;
  code: boolean;
  drafted: boolean;
}

/** A line that says a moved path, and what to write in its place. */
export interface MovedLine {
  file: string;
  line: number;
  from: string;
  write: string;
}

const SKIPPED = new Set(["node_modules", ".git", "dist", ".platform", ".next", "coverage"]);

async function typescriptFiles(directory: string, root: string, found: string[]): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.isDirectory()) {
      if (!SKIPPED.has(entry.name) && !entry.name.startsWith(".")) {
        await typescriptFiles(join(directory, entry.name), root, found);
      }
    } else if (
      entry.isFile() &&
      /\.(ts|tsx|mts)$/.test(entry.name) &&
      !/\.d\.ts$/.test(entry.name)
    ) {
      found.push(relative(root, join(directory, entry.name)).split(sep).join("/"));
    }
  }
}

/** The start of a definition in TypeScript: `defineScript({`, `defineFlow({`. */
const DEFINE = /\bdefine[A-Z]\w*\s*\(/;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Each line of the repository's TypeScript that says a moved path in quotes. A line that gives a
 * resource its path (`path: "inventory/quote"`) is to say the new path and keep the key; any other
 * is to say the new path.
 */
export async function movedLines(
  directory: string,
  moved: readonly MovedResource[],
): Promise<MovedLine[]> {
  if (moved.length === 0) return [];
  const byPath = new Map(moved.map((one) => [one.from, one]));
  const pattern = new RegExp(
    `(["'\`])(${[...byPath.keys()]
      .sort((a, b) => b.length - a.length)
      .map(escaped)
      .join("|")})\\1`,
    "g",
  );
  const files: string[] = [];
  await typescriptFiles(directory, directory, files);
  const found: MovedLine[] = [];
  for (const file of files) {
    const text = await readFile(join(directory, file), "utf8").catch(() => "");
    const all = text.split("\n");
    all.forEach((line, index) => {
      for (const match of line.matchAll(pattern)) {
        const one = byPath.get(match[2] as string) as MovedResource;
        // The line that gives the resource its path: in the file that defines it, at the top of
        // a `define…({` call, not a step or an action that names it.
        const definition =
          (one.file === undefined || one.file === file) &&
          new RegExp(`\\bpath\\s*:\\s*${escaped(match[0])}`).test(line) &&
          all.slice(Math.max(0, index - 2), index + 1).some((near) => DEFINE.test(near));
        found.push({
          file,
          line: index + 1,
          from: one.from,
          write: definition ? `path: "${one.to}", key: "${one.key}"` : `"${one.to}"`,
        });
      }
    });
  }
  return found;
}

/** The YAML file of a moved resource, named for the path it had: where it goes, and the key to write. */
export function movedFiles(
  moved: readonly MovedResource[],
): { file: string; to: string; key: string }[] {
  return moved.flatMap((one) => {
    if (one.code || !one.file) return [];
    const named = `/${one.from}.${one.kind}.yaml`;
    const to = one.file.endsWith(named)
      ? `${one.file.slice(0, -named.length)}/${one.to}.${one.kind}.yaml`
      : undefined;
    return to ? [{ file: one.file, to, key: one.key }] : [];
  });
}

/** What `volvel pull` says about the resources the console moved, one line each. */
export async function movedReport(
  directory: string,
  moved: readonly MovedResource[],
): Promise<string[]> {
  if (moved.length === 0) return [];
  const lines = await movedLines(directory, moved);
  const files = movedFiles(moved);
  const out = [
    `The console moved ${moved.length} ${moved.length === 1 ? "resource" : "resources"} that this repository defines. Change the repository to say the new ${moved.length === 1 ? "path" : "paths"}, with the key, or a deploy is refused:`,
  ];
  for (const one of lines) out.push(`  ${one.file}:${one.line}  ${one.from}  write ${one.write}`);
  for (const one of files)
    out.push(`  ${one.file}  move it to ${one.to}, and write key: ${one.key} in it`);
  const listed = new Set([...lines.map((one) => one.from), ...files.map((one) => one.file)]);
  for (const one of moved) {
    if (listed.has(one.from) || (one.file && listed.has(one.file))) continue;
    out.push(
      `  ${one.kind} ${one.from} is now ${one.to}: write path: "${one.to}", key: "${one.key}"${one.file ? ` in ${one.file}` : ""}`,
    );
  }
  if (moved.some((one) => one.drafted)) {
    out.push("Some of these moves are drafts: they take effect when the drafts are deployed.");
  }
  return out;
}
