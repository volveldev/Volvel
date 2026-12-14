import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

/*
 * After a folder is moved in the console (decision 0031, section 9), the resources the repository
 * defines are at their new paths in the workspace, and the repository still says the old ones. A
 * deploy of the repository that says them is refused until it says the new paths. `volvel pull`
 * lists each line of the repository's TypeScript that says a moved path, with what to write, as
 * `volvel upgrade` lists the approval edges it cannot rewrite, and each YAML file to move.
 *
 * The code may also name a resource the console keeps (`runFlow("inventory/reorder")`): such a
 * line works while the old path answers, and is listed too (#829), so that the pull lists the
 * same lines as the move's review.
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
  /** The console's own resource, which the repository's code only names. */
  console?: boolean;
}

/** One of the console's own resources with a new path, as `resource-files` says it. */
export interface ConsoleMovedResource {
  kind: string;
  key: string;
  from: string;
  to: string;
  drafted: boolean;
}

/** The console's own resources, said as moved resources that the repository only names. */
export const ofConsole = (moved: readonly ConsoleMovedResource[]): MovedResource[] =>
  moved.map((one) => ({ ...one, code: false, console: true }));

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
          !one.console &&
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
    if (one.code || one.console || !one.file) return [];
    const named = `/${one.from}.${one.kind}.yaml`;
    const to = one.file.endsWith(named)
      ? `${one.file.slice(0, -named.length)}/${one.to}.${one.kind}.yaml`
      : undefined;
    return to ? [{ file: one.file, to, key: one.key }] : [];
  });
}

const resources = (count: number) => (count === 1 ? "1 resource" : `${count} resources`);

/**
 * What `volvel pull` says about the resources the console moved, one line each: the repository's
 * own, and the console's that a line of the repository's code names.
 */
export async function movedReport(
  directory: string,
  moved: readonly MovedResource[],
  consoleMoved: readonly ConsoleMovedResource[] = [],
): Promise<string[]> {
  const own = moved.filter((one) => !one.console);
  // A path the repository defines is its own, whatever an alias of the console's says.
  const defined = new Set(own.map((one) => one.from));
  const all = [...own, ...ofConsole(consoleMoved).filter((one) => !defined.has(one.from))];
  if (all.length === 0) return [];
  const lines = await movedLines(directory, all);
  const files = movedFiles(own);
  const named = new Set(
    lines.flatMap((line) => all.filter((one) => one.console && one.from === line.from)),
  );
  if (own.length === 0 && named.size === 0) return [];
  const counted = new Set([...named].map((one) => one.key)).size;
  const out = [
    `The console moved ${resources(own.length + counted)} that this repository defines or names. Change these lines to say the new paths:`,
  ];
  for (const one of lines) out.push(`  ${one.file}:${one.line}  ${one.from}  write ${one.write}`);
  for (const one of files)
    out.push(`  ${one.file}  move it to ${one.to}, and write key: ${one.key} in it`);
  const listed = new Set([...lines.map((one) => one.from), ...files.map((one) => one.file)]);
  for (const one of own) {
    if (listed.has(one.from) || (one.file && listed.has(one.file))) continue;
    out.push(
      `  ${one.kind} ${one.from} is now ${one.to}: write path: "${one.to}", key: "${one.key}"${one.file ? ` in ${one.file}` : ""}`,
    );
  }
  if (own.length > 0) {
    out.push(
      `A deploy is refused until the repository says the new path and the key of ${own.length === 1 ? "the resource" : `each of the ${own.length} resources`} that it defines.`,
    );
  }
  if (counted > 0) {
    out.push(
      "A line that names a resource of the console works while its old path answers: for 90 days after the move is deployed.",
    );
  }
  if (own.some((one) => one.drafted) || [...named].some((one) => one.drafted)) {
    out.push("Some of these moves are drafts: they take effect when the drafts are deployed.");
  }
  return out;
}
