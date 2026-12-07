#!/usr/bin/env node
/**
 * The unit tests that need MySQL and SQL Server (#586), and which of them a change reaches
 * (CONTRIBUTING.md, "How CI runs").
 *
 * A test needs them when it makes a throwaway database with `createTestMysql` or
 * `createTestMssql` (`packages/db/src/testing-sources.ts`). Elsewhere such a test skips itself:
 * the unit job starts neither database. The job "Unit tests against MySQL and SQL Server" starts
 * both and runs them: every one of them on the full lane, and on the fast lane those the change
 * reaches by imports, as `vitest --changed` follows them. A test reaches what it imports by a
 * relative path, and a workspace package (`@volvel/db/testing-sources`) by the source file its
 * export is built from, or the whole package when that cannot be told; and so on down. A change
 * that reaches none starts neither database.
 *
 *   node scripts/source-engines.mjs list
 *     Prints every such test, separated by spaces.
 *
 *   git diff --name-only origin/main...HEAD | node scripts/source-engines.mjs plan
 *     Prints those the change reaches, separated by spaces (nothing when it reaches none).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** What marks a test as one that needs the engines: a call of either helper. */
export const USES = /\bcreateTestM(?:ysql|ssql)\s*\(/;

/** Changes that reach every such test: this plan, and the helpers' own package setup. */
const EVERY = [/^scripts\/source-engines\.mjs$/, /^packages\/db\/package\.json$/];

const TEST = /\.test\.(ts|tsx|mjs)$/;

/** Every test file the repository tracks, from the root. */
export function testFiles(root = ROOT) {
  const listed = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "apps", "packages", "scripts"],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  return listed.split("\n").filter((file) => TEST.test(file) && existsSync(join(root, file)));
}

/** The tests that make a throwaway MySQL or SQL Server database. */
export function engineTests(root = ROOT, files = testFiles(root)) {
  return files.filter((file) => USES.test(readFileSync(join(root, file), "utf8"))).sort();
}

/** The workspace's packages: name -> directory (from the root) and exports. */
export function workspacePackages(root = ROOT) {
  const packages = new Map();
  for (const parent of ["apps", "packages"]) {
    if (!existsSync(join(root, parent))) continue;
    for (const name of readdirSync(join(root, parent))) {
      const manifest = join(root, parent, name, "package.json");
      if (!existsSync(manifest)) continue;
      const json = JSON.parse(readFileSync(manifest, "utf8"));
      packages.set(json.name, { dir: `${parent}/${name}`, exports: json.exports });
    }
  }
  return packages;
}

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bvi\.mock\(\s*)["']([^"'\n]+)["']/g;

/** The modules a file imports, by specifier. */
export function importsOf(text) {
  return [...text.matchAll(SPECIFIER)].map((match) => match[1]);
}

/** A source file for `path` (from the root, without or with a built extension), if one exists. */
function sourceFile(root, path) {
  const bare = path.replace(/\.(js|mjs|jsx|ts|tsx)$/, "");
  const tries = [
    path,
    `${bare}.ts`,
    `${bare}.tsx`,
    `${bare}.mjs`,
    `${bare}.js`,
    `${path}/index.ts`,
    `${path}/index.tsx`,
  ];
  return tries.find((one) => statSync(join(root, one), { throwIfNoEntry: false })?.isFile());
}

/**
 * Where a specifier imported by `from` leads: `{ file }` for a file of the repository, `{ dir }`
 * for a whole package when its file cannot be told, or nothing for a module outside it.
 */
export function resolve(specifier, from, root, packages) {
  if (specifier.startsWith(".")) {
    const file = sourceFile(root, normalize(join(dirname(from), specifier)));
    return file ? { file } : undefined;
  }
  const match = specifier.match(/^(@volvel\/[^/]+)(?:\/(.+))?$/);
  const pkg = match && packages.get(match[1]);
  if (!pkg) return undefined;
  const entry = pkg.exports?.[match[2] ? `./${match[2]}` : "."];
  const target = typeof entry === "string" ? entry : entry?.default;
  if (typeof target === "string" && !target.includes("*")) {
    const built = target.replace(/^\.\/dist\//, "./src/");
    const file = sourceFile(root, normalize(join(pkg.dir, built)));
    if (file) return { file };
  }
  return { dir: `${pkg.dir}/` };
}

/** What a test reaches by imports: files and whole package directories, from the root. */
export function reachOf(test, root = ROOT, packages = workspacePackages(root)) {
  const files = new Set([test]);
  const dirs = new Set();
  const queue = [test];
  while (queue.length) {
    const file = queue.pop();
    let text;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch {
      continue;
    }
    for (const specifier of importsOf(text)) {
      const found = resolve(specifier, file, root, packages);
      if (found?.dir) dirs.add(found.dir);
      if (found?.file && !files.has(found.file)) {
        files.add(found.file);
        queue.push(found.file);
      }
    }
  }
  return { files, dirs };
}

/** The tests among `tests` that the `changed` paths reach. */
export function plan(changed, root = ROOT, tests = engineTests(root)) {
  const paths = changed.map((one) => one.trim()).filter(Boolean);
  if (paths.some((path) => EVERY.some((one) => one.test(path)))) return tests;
  const packages = workspacePackages(root);
  return tests.filter((test) => {
    const { files, dirs } = reachOf(test, root, packages);
    return paths.some((path) => files.has(path) || [...dirs].some((dir) => path.startsWith(dir)));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command] = process.argv.slice(2);
  if (command === "list") console.log(engineTests().join(" "));
  else if (command === "plan") {
    const changed = readFileSync(0, "utf8").split("\n");
    console.log(plan(changed).join(" "));
  } else {
    console.error("Usage: source-engines.mjs list | plan (changed paths on stdin)");
    process.exit(2);
  }
}
