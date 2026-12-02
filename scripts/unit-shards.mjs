#!/usr/bin/env node
/**
 * The full lane's unit tests run in shards cut by how long each test file takes, so that
 * the shards finish together (CONTRIBUTING.md, "How CI runs").
 *
 * The times are measured on `main`'s full runs and kept in `scripts/unit-times.json`: a test
 * file's milliseconds, averaged over the Postgres versions. A file with no time yet counts as
 * the average. Files are dealt out longest first, each to the shard with the least time so far.
 *
 *   node scripts/unit-shards.mjs check <count>
 *     Lists the files of each of <count> shards through Vitest itself and fails if a test file
 *     is in no shard, or in more than one.
 *
 *   node scripts/unit-shards.mjs record <run id or directory>
 *     Writes `unit-times.json` from the times a full run's shards wrote: downloaded with `gh`
 *     from the run of CI with that id (a run on `main`, say), or read from a directory of them.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const TIMES = fileURLToPath(new URL("./unit-times.json", import.meta.url));

/** The recorded times, by test file relative to the repository's root. */
export function readTimes(path = TIMES) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

/** What a file is expected to take: its recorded time, or the average of those recorded. */
export function estimator(times) {
  const known = Object.values(times);
  const average = known.length ? known.reduce((sum, ms) => sum + ms, 0) / known.length : 1;
  return (file) => times[file] ?? average;
}

/**
 * Deals the files out to `count` shards: longest first, each to the shard with the least time
 * so far (the lowest-numbered one on a tie). The same files and times always give the same
 * shards, wherever they run. Returns the files of each shard, longest first.
 */
export function assign(files, times, count) {
  const cost = estimator(times);
  const order = [...new Set(files)].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1));
  const shards = Array.from({ length: count }, () => ({ total: 0, files: [] }));
  for (const file of order) {
    let least = shards[0];
    for (const shard of shards) if (shard.total < least.total) least = shard;
    least.files.push(file);
    least.total += cost(file);
  }
  return shards;
}

/** The times the shards of one run wrote, averaged per file over the Postgres versions. */
export function merge(records) {
  const seen = new Map();
  for (const record of records) {
    for (const [file, ms] of Object.entries(record)) {
      const runs = seen.get(file) ?? [];
      runs.push(ms);
      seen.set(file, runs);
    }
  }
  return Object.fromEntries(
    [...seen.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([file, runs]) => [
        file,
        Math.round(runs.reduce((sum, ms) => sum + ms, 0) / runs.length),
      ]),
  );
}

function jsonFiles(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return jsonFiles(path);
    return name.endsWith(".json") ? [path] : [];
  });
}

function vitestFiles(args) {
  const out = execFileSync("pnpm", ["exec", "vitest", "list", "--filesOnly", "--json", ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out).map((entry) => entry.file);
}

function check(count) {
  const all = vitestFiles([]);
  const placed = new Map();
  for (let index = 1; index <= count; index++) {
    const files = vitestFiles([`--shard=${index}/${count}`]);
    console.log(`Shard ${index} of ${count}: ${files.length} files`);
    for (const file of files) placed.set(file, [...(placed.get(file) ?? []), index]);
  }
  const problems = [];
  for (const file of all) {
    const shards = placed.get(file) ?? [];
    if (shards.length === 0) problems.push(`${file} is in no shard`);
    if (shards.length > 1) problems.push(`${file} is in shards ${shards.join(" and ")}`);
  }
  for (const file of placed.keys()) {
    if (!all.includes(file)) problems.push(`${file} is in a shard but not in the suite`);
  }
  if (problems.length) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  console.log(`Each of the ${all.length} test files is in exactly one of ${count} shards.`);
}

function record(from) {
  let directory = from;
  if (/^\d+$/.test(from)) {
    directory = mkdtempSync(join(tmpdir(), "unit-times-"));
    execFileSync("gh", ["run", "download", from, "--pattern", "unit-times-*", "--dir", directory], {
      stdio: "inherit",
    });
  }
  const times = merge(jsonFiles(directory).map((path) => JSON.parse(readFileSync(path, "utf8"))));
  if (directory !== from) rmSync(directory, { recursive: true, force: true });
  if (Object.keys(times).length === 0) {
    console.error(`No times in ${from}`);
    process.exit(1);
  }
  writeFileSync(TIMES, `${JSON.stringify(times, null, 2)}\n`);
  console.log(`Recorded ${Object.keys(times).length} test files in ${TIMES}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, argument] = process.argv.slice(2);
  if (command === "check" && Number(argument) > 0) check(Number(argument));
  else if (command === "record" && argument) record(argument);
  else {
    console.error("Usage: unit-shards.mjs check <count> | record <run id or directory>");
    process.exit(2);
  }
}
