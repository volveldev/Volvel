#!/usr/bin/env node
/**
 * Duplicated code, measured by jscpd, may only go down (#437). A copied block is how a fix made in
 * one place misses its twin (POLISH-013 in CLAUDE.md, "The polish gate"). `.jscpd.json` says what is
 * scanned: the source of apps/ and packages/, without tests, `dist`, generated files and fixtures.
 *
 * `scripts/duplication.json` is the baseline: how many clones there are, how many lines they
 * duplicate, and the lines of each pair of files that share a clone. More clones or more lines than
 * the baseline fails, naming the clones of each pair of files that grew, so the author can reuse
 * the first copy instead. Fewer also fails, so the number never drifts back up: bring the baseline down.
 *
 *   node scripts/duplication.mjs check
 *     Runs jscpd and compares what it finds with scripts/duplication.json.
 *
 *   node scripts/duplication.mjs record
 *     Runs jscpd and writes what it finds to scripts/duplication.json.
 *
 * jscpd writes its report under node_modules/.cache/jscpd, never into a tracked folder.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeBaseline } from "./baseline.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const BASELINE = join(ROOT, "scripts/duplication.json");
const REPORT = join(ROOT, "node_modules/.cache/jscpd/jscpd-report.json");

/** What to do about a new clone, in every message that names one. */
const INSTEAD =
  "Reuse the code that was there first, or move it into one function that both places call. Where the two copies must stay apart, say why in the pull request and run `node scripts/duplication.mjs record`.";

/** The key of the pair of files a clone joins, the same whichever file jscpd names first. */
const pairOf = (clone) => [clone.first.path, clone.second.path].sort().join(" ");

const place = (side) => `${side.path}:${side.start}-${side.end}`;

/**
 * What jscpd found, as the baseline holds it. `clones` is a list of
 * `{ lines, first: { path, start, end }, second: { path, start, end } }`; `lines` is jscpd's count
 * of duplicated lines, which counts a line that two clones share once.
 */
export function measure(clones, lines) {
  const pairs = {};
  for (const clone of clones) pairs[pairOf(clone)] = (pairs[pairOf(clone)] ?? 0) + clone.lines;
  const sorted = Object.fromEntries(Object.entries(pairs).sort(([a], [b]) => a.localeCompare(b)));
  return { clones: clones.length, lines, pairs: sorted };
}

/**
 * What is wrong with what jscpd found, against the baseline. Returns the problems, as sentences;
 * none when it matches.
 */
export function compare(clones, lines, baseline) {
  const now = measure(clones, lines);
  const counts = `${now.clones} clones and ${now.lines} duplicated lines, where scripts/duplication.json says ${baseline.clones} and ${baseline.lines}`;
  if (now.clones > baseline.clones || now.lines > baseline.lines) {
    // The pairs of files whose shared lines grew, or that share none in the baseline.
    const grew = new Set(
      Object.entries(now.pairs)
        .filter(([pair, count]) => count > (baseline.pairs?.[pair] ?? 0))
        .map(([pair]) => pair),
    );
    const named = clones
      .filter((clone) => grew.has(pairOf(clone)))
      .map((clone) => `  ${place(clone.first)} and ${place(clone.second)} (${clone.lines} lines)`);
    return [
      `More duplicated code: ${counts}.`,
      ...(named.length > 0
        ? ["Clones of a pair of files that has more than the baseline:", ...named]
        : ["A clone the baseline holds grew longer."]),
      INSTEAD,
    ];
  }
  if (now.clones < baseline.clones || now.lines < baseline.lines) {
    return [
      `Less duplicated code: ${counts}. Bring the baseline down: run \`node scripts/duplication.mjs record\` and commit scripts/duplication.json.`,
    ];
  }
  return [];
}

/** Runs jscpd with `.jscpd.json` and reads its report, with paths from the repository's root. */
function scan() {
  const jscpd = join(ROOT, "node_modules/.bin/jscpd");
  const result = spawnSync(jscpd, ["--silent", "--absolute", "--no-tips"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.stderr.write(result.stderr);
    throw new Error(`jscpd exited ${result.status}`);
  }
  const report = JSON.parse(readFileSync(REPORT, "utf8"));
  const side = (file) => ({
    path: relative(ROOT, file.name).split("\\").join("/"),
    start: file.start,
    end: file.end,
  });
  const clones = report.duplicates.map((clone) => ({
    lines: clone.lines,
    first: side(clone.firstFile),
    second: side(clone.secondFile),
  }));
  return { clones, lines: report.statistics.total.duplicatedLines };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const command = process.argv[2];
  if (command === "check") {
    const { clones, lines } = scan();
    const problems = compare(clones, lines, JSON.parse(readFileSync(BASELINE, "utf8")));
    if (problems.length > 0) {
      console.error(problems.join("\n"));
      process.exit(1);
    }
    console.log(`jscpd: ${clones.length} clones, ${lines} duplicated lines, as the baseline says.`);
  } else if (command === "record") {
    const { clones, lines } = scan();
    writeBaseline(BASELINE, measure(clones, lines));
    console.log(`scripts/duplication.json: ${clones.length} clones, ${lines} duplicated lines.`);
  } else {
    console.error("Usage: node scripts/duplication.mjs check | record");
    process.exit(2);
  }
}
