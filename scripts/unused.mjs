#!/usr/bin/env node
/**
 * Unused files, exports and dependencies, found by knip, may only go down (#438). An abandoned
 * attempt leaves files nobody imports, exports nobody calls and dependencies nobody uses: code a
 * reader must still understand, and a package that is still installed and updated. Biome finds
 * what is unused inside a file; knip finds what is unused across files and packages.
 *
 * `knip.jsonc` says where each workspace starts: its entry points, the exports of a published
 * package among them, so knip never asks to remove what tenants import. What knip cannot see (a
 * dependency read by a config file, a binary on the host) is ignored there, each with why.
 *
 * `scripts/unused.json` is the baseline: what knip reports today, by kind and by file. Something
 * new fails, named, with what to do instead. Something in the baseline that knip no longer reports
 * also fails, so the list only shrinks: take it off the list. Files and dependencies start empty;
 * exports and types start with what was there on 2026-12-18. Build first (`pnpm -s tsc -b`): see
 * `unbuilt` below.
 *
 *   node scripts/unused.mjs check
 *     Runs knip and compares what it reports with scripts/unused.json.
 *
 *   node scripts/unused.mjs record
 *     Runs knip and writes what it reports to scripts/unused.json.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeBaseline } from "./baseline.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const BASELINE = join(ROOT, "scripts/unused.json");

const RECORD = "run `node scripts/unused.mjs record` and commit scripts/unused.json";

/** The kinds of knip's report this checks, each with what to do about a new one. */
export const KINDS = {
  files:
    "Import the file where it is used, or delete it. If something outside the imports starts from it (a binary, a config, a script run by name), add it to `entry` in knip.jsonc.",
  dependencies:
    "Remove it from the package.json. If something knip cannot see uses it (a config file, a path), add it to `ignoreDependencies` in knip.jsonc with why.",
  devDependencies:
    "Remove it from the package.json. If something knip cannot see uses it (a config file, a path), add it to `ignoreDependencies` in knip.jsonc with why.",
  optionalPeerDependencies: "Remove it from the package.json, or import it where it is used.",
  unlisted: "Add it to the package.json of the workspace that imports it.",
  binaries:
    "Add the package that installs it to the package.json. If the host provides it, add it to `ignoreBinaries` in knip.jsonc with why.",
  unresolved: "Correct the import: knip cannot find what it names.",
  exports:
    "Remove the `export`, or the code if nothing uses it. If it is the public API of a published package, export it from the package's entry (`exports` in its package.json), not the baseline.",
  types:
    "Remove the `export`, or the type if nothing uses it. If it is the public API of a published package, export it from the package's entry (`exports` in its package.json), not the baseline.",
  enumMembers: "Remove the member, or use it.",
  namespaceMembers: "Remove the member, or use it.",
  duplicates: "Export it under one name, and import that name everywhere.",
};

/** The name of one entry of knip's report: a duplicate export is the names it has, joined. */
const nameOf = (kind, item) =>
  kind === "duplicates" ? item.map((one) => one.name).join(" | ") : item.name;

/**
 * knip's JSON report as the baseline holds it: for each kind, the files that have some, sorted,
 * each with its names, sorted. A kind or a file with none is left out.
 */
export function collect(report) {
  const out = {};
  for (const kind of Object.keys(KINDS)) {
    const files = {};
    for (const issue of report.issues) {
      const names = (issue[kind] ?? []).map((item) => nameOf(kind, item));
      if (names.length > 0) files[issue.file] = [...new Set(names)].sort();
    }
    const sorted = Object.keys(files).sort();
    if (sorted.length > 0)
      out[kind] = Object.fromEntries(sorted.map((file) => [file, files[file]]));
  }
  return out;
}

/** Every entry of a collected report, as `[kind, file, name]`. */
const entries = (collected) =>
  Object.entries(collected).flatMap(([kind, files]) =>
    Object.entries(files).flatMap(([file, names]) => names.map((name) => [kind, file, name])),
  );

const key = ([kind, file, name]) => `${kind}\0${file}\0${name}`;

/** `files` names the file itself; every other kind names a thing in it. */
const line = ([kind, file, name]) => (kind === "files" ? `  ${file}` : `  ${file}: ${name}`);

/** How many entries a collected report has, by kind. */
export function counts(collected) {
  return Object.fromEntries(
    Object.entries(collected).map(([kind, files]) => [
      kind,
      Object.values(files).reduce((sum, names) => sum + names.length, 0),
    ]),
  );
}

/**
 * What is wrong with what knip reports now, against the baseline. Both are collected reports.
 * Returns the problems, as lines; none when they match.
 */
export function compare(now, baseline) {
  const had = new Set(entries(baseline).map(key));
  const has = new Set(entries(now).map(key));
  const added = entries(now).filter((entry) => !had.has(key(entry)));
  const gone = entries(baseline).filter((entry) => !has.has(key(entry)));
  const problems = [];
  for (const kind of Object.keys(KINDS)) {
    const mine = added.filter(([k]) => k === kind);
    if (mine.length === 0) continue;
    problems.push(`New unused ${kind} (${mine.length}):`, ...mine.map(line), KINDS[kind]);
  }
  if (gone.length > 0) {
    problems.push(
      `No longer unused, but still in scripts/unused.json (${gone.length}):`,
      ...gone.map((entry) => `${line(entry)} (${entry[0]})`),
      `Take them off the list: ${RECORD}.`,
    );
  }
  return problems;
}

/**
 * The docs' generators, the fuzz targets and some tests import other packages' built files
 * (`../../cli/dist/commands.js`). knip follows such an import to the source only when the built
 * file is there, so knip runs after `tsc -b`, as it does in CI after `pnpm build`.
 */
function unbuilt() {
  const { references } = JSON.parse(readFileSync(join(ROOT, "tsconfig.json"), "utf8"));
  return references.map(({ path }) => path).filter((path) => !existsSync(join(ROOT, path, "dist")));
}

/** Runs knip with knip.jsonc and returns its JSON report. */
function scan() {
  const missing = unbuilt();
  if (missing.length > 0) {
    throw new Error(
      `Not built: ${missing.join(", ")}. Run \`pnpm -s tsc -b\` first: knip follows an import of a built file only when it is there.`,
    );
  }
  const knip = join(ROOT, "node_modules/.bin/knip");
  const result = spawnSync(knip, ["--reporter", "json", "--no-progress"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    // vitest.mutation.config.ts refuses to load without a test to mutate; knip only reads it.
    env: { ...process.env, MUTATION_TESTS: "knip" },
  });
  if (result.error) throw result.error;
  // knip exits 1 when it reports something, and 2 when it could not run.
  if (result.status !== 0 && result.status !== 1) {
    process.stderr.write(result.stderr);
    throw new Error(`knip exited ${result.status}`);
  }
  if (result.stderr.trim()) {
    process.stderr.write(result.stderr);
    throw new Error("knip wrote errors: correct knip.jsonc or what it names.");
  }
  return collect(JSON.parse(result.stdout));
}

const summary = (collected) =>
  Object.entries(counts(collected))
    .map(([kind, count]) => `${count} ${kind}`)
    .join(", ") || "nothing";

/** `scan`, or the reason it could not run, without a stack, and exit 2. */
function scanOrStop() {
  try {
    return scan();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const command = process.argv[2];
  if (command === "check") {
    const now = scanOrStop();
    const problems = compare(now, JSON.parse(readFileSync(BASELINE, "utf8")));
    if (problems.length > 0) {
      console.error(problems.join("\n"));
      process.exit(1);
    }
    console.log(`knip: ${summary(now)} unused, as the baseline says.`);
  } else if (command === "record") {
    const now = scanOrStop();
    writeBaseline(BASELINE, now);
    console.log(`scripts/unused.json: ${summary(now)}.`);
  } else {
    console.error("Usage: node scripts/unused.mjs check | record");
    process.exit(2);
  }
}
