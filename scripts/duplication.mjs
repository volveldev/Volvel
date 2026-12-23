#!/usr/bin/env node
/**
 * Duplicated code, measured by jscpd, may only go down (#437). A copied block is how a fix made in
 * one place misses its twin (POLISH-013 in CLAUDE.md, "The polish gate"). `.jscpd.json` says what is
 * scanned: the source of apps/ and packages/, without tests, `dist`, generated files and fixtures.
 *
 * `scripts/duplication.json` is the baseline: each pair of files that share a clone, with the lines
 * they share, one pair on a line, sorted. A pair with more lines than the baseline, or one that is
 * not in it, fails, naming its clones, so the author can reuse the first copy instead. A pair with
 * fewer lines, or one that is gone, also fails, so no number drifts back up: bring the baseline down.
 *
 * It holds no totals. With them, two changes that each removed a clone met on the same two lines, or
 * wrote the same totals and were wrong together without a conflict. Totals also let a new clone pass
 * when another of its size went away. Now each pair answers for itself, and totals are only printed.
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
  "Reuse the code that was there first, or move it into one function that both places call. Where the two copies must stay apart, say why in the pull request and run `node scripts/duplication.mjs record`. A file that was only renamed or moved needs `record` alone.";

/** The key of the pair of files a clone joins, the same whichever file jscpd names first. */
const pairOf = (clone) => [clone.first.path, clone.second.path].sort().join(" ");

const place = (side) => `${side.path}:${side.start}-${side.end}`;

/**
 * What jscpd found, as the baseline holds it: the lines of each pair of files. `clones` is a list of
 * `{ lines, first: { path, start, end }, second: { path, start, end } }`.
 */
export function measure(clones) {
  const pairs = {};
  for (const clone of clones) pairs[pairOf(clone)] = (pairs[pairOf(clone)] ?? 0) + clone.lines;
  // By character and not by a language's order, which can differ between machines.
  return Object.fromEntries(Object.entries(pairs).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * What is wrong with what jscpd found, against the baseline. Returns the problems, as sentences;
 * none when it matches.
 */
export function compare(clones, baseline) {
  const now = measure(clones);
  const was = (pair) => baseline[pair] ?? 0;
  const more = Object.keys(now).filter((pair) => now[pair] > was(pair));
  const fewer = Object.keys(baseline).filter((pair) => (now[pair] ?? 0) < was(pair));
  const problems = [];
  if (more.length > 0) {
    problems.push("More duplicated code than scripts/duplication.json says:");
    for (const pair of more) {
      problems.push(`  ${pair}: ${now[pair]} lines, where it says ${was(pair)}`);
      for (const clone of clones.filter((one) => pairOf(one) === pair)) {
        problems.push(
          `    ${place(clone.first)} and ${place(clone.second)} (${clone.lines} lines)`,
        );
      }
    }
    problems.push(INSTEAD);
  }
  if (fewer.length > 0) {
    problems.push("Less duplicated code than scripts/duplication.json says:");
    for (const pair of fewer) {
      problems.push(`  ${pair}: ${now[pair] ?? 0} lines, where it says ${was(pair)}`);
    }
    problems.push(
      more.length > 0
        ? "When the code above is settled, bring the baseline down too: `record` does both."
        : "Bring the baseline down: run `node scripts/duplication.mjs record` and commit scripts/duplication.json.",
    );
  }
  return problems;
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
    const problems = compare(clones, JSON.parse(readFileSync(BASELINE, "utf8")));
    if (problems.length > 0) {
      console.error(problems.join("\n"));
      process.exit(1);
    }
    console.log(`jscpd: ${clones.length} clones, ${lines} duplicated lines, as the baseline says.`);
  } else if (command === "record") {
    const { clones, lines } = scan();
    writeBaseline(BASELINE, measure(clones));
    console.log(`scripts/duplication.json: ${clones.length} clones, ${lines} duplicated lines.`);
  } else {
    console.error("Usage: node scripts/duplication.mjs check | record");
    process.exit(2);
  }
}
