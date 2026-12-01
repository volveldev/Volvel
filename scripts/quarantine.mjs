// The quarantine: tests that fail now and then, each with the issue that tracks it (CONTRIBUTING.md,
// "How CI runs"). A test on the list still runs and its result is in the run's summary, but its
// failure does not fail CI. The list cannot grow quietly: an entry whose issue is closed, or that
// is older than MAX_DAYS, fails CI until it is fixed or taken off.
//
//   node scripts/quarantine.mjs check              checks the list (reads each issue with `gh`)
//   node scripts/quarantine.mjs vitest <args…>     runs `vitest <args…>`, and passes if what failed
//                                                  is on the list (scripts/vitest-results.mjs)
//
// The Playwright side is e2e/retry-report.ts, which uses the same list.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const LIST = ".github/quarantine.json";
/** How long a test may stay on the list. Past it, CI fails until it is fixed or taken off. */
export const MAX_DAYS = 14;
const RUNNERS = ["vitest", "playwright"];
const RUN_URL = /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The list's entries. A missing file is an empty list. */
export function loadQuarantine(root = ROOT) {
  const file = join(root, LIST);
  if (!existsSync(file)) return [];
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  return Array.isArray(parsed?.tests) ? parsed.tests : [];
}

/** A file named as the list names it: from the repository's root, with forward slashes. */
export function fromRoot(file, root = ROOT) {
  const path = file.startsWith(root) ? relative(root, file) : file;
  return path.split(sep).join("/");
}

/** The entry that puts this test on the list, if one does. `title` is its names joined by " > ". */
export function quarantined(entries, runner, file, title, root = ROOT) {
  const path = fromRoot(file, root);
  return entries.find(
    (entry) => entry.runner === runner && entry.file === path && entry.test === title,
  );
}

const daysBetween = (from, to) =>
  Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * What is wrong with the list, one sentence each; empty when nothing is. `issueState` says
 * whether an issue is "OPEN" or "CLOSED", or null when there is no such issue.
 */
export async function problemsOf(entries, { today, issueState, root = ROOT }) {
  const problems = [];
  const seen = new Set();
  for (const [index, entry] of entries.entries()) {
    const name = `Entry ${index + 1}${entry?.test ? ` ("${entry.test}")` : ""}`;
    if (!entry || typeof entry !== "object") {
      problems.push(`${name} is not an object.`);
      continue;
    }
    if (!RUNNERS.includes(entry.runner)) {
      problems.push(`${name} has no runner: it is "vitest" or "playwright".`);
    }
    if (typeof entry.file !== "string" || !existsSync(join(root, entry.file))) {
      problems.push(`${name} names a file that is not there: ${entry.file}.`);
    }
    if (typeof entry.test !== "string" || entry.test.trim() === "") {
      problems.push(`${name} names no test.`);
    }
    const key = `${entry.runner} ${entry.file} ${entry.test}`;
    if (seen.has(key)) problems.push(`${name} is on the list twice.`);
    seen.add(key);
    if (typeof entry.flaked !== "string" || !RUN_URL.test(entry.flaked)) {
      problems.push(
        `${name} does not link the run where it failed and then passed on a rerun of the same commit (flaked).`,
      );
    }
    if (typeof entry.since !== "string" || !DAY.test(entry.since)) {
      problems.push(`${name} does not say since when it is on the list (since, YYYY-MM-DD).`);
    } else {
      const age = daysBetween(entry.since, today);
      if (age < 0)
        problems.push(`${name} is on the list from a day still to come (${entry.since}).`);
      if (age > MAX_DAYS) {
        problems.push(
          `${name} has been on the list since ${entry.since}, more than ${MAX_DAYS} days: fix it (#${entry.issue}), or take it off.`,
        );
      }
    }
    if (!Number.isInteger(entry.issue) || entry.issue < 1) {
      problems.push(`${name} names no issue that tracks it.`);
    } else {
      const state = await issueState(entry.issue);
      if (state === null) problems.push(`${name} names issue #${entry.issue}, which is not there.`);
      else if (state !== "OPEN") {
        problems.push(
          `${name} is tracked by #${entry.issue}, which is closed: take it off the list, or reopen the issue.`,
        );
      }
    }
  }
  return problems;
}

/**
 * Whether a Vitest run passes once its quarantined tests are set aside, and what to say of it.
 * `results` is what scripts/vitest-results.mjs wrote; `code` is Vitest's exit status.
 */
export function judgeVitest(results, code, entries, root = ROOT) {
  const failed = results?.failed ?? [];
  const held = [];
  const counted = [];
  for (const one of failed) {
    const entry = quarantined(entries, "vitest", one.file, one.test, root);
    if (entry) held.push({ ...one, entry });
    else counted.push(one);
  }
  const ran = (results?.quarantinedRan ?? []).map((one) => ({
    ...one,
    entry: quarantined(entries, "vitest", one.file, one.test, root),
  }));
  // Anything else that made Vitest fail (an error outside a test, a file that did not load, no
  // results at all) is never set aside.
  const other =
    results === undefined
      ? ["Vitest wrote no results."]
      : [
          ...(results.errors ?? []),
          ...(results.unhandled > 0 ? [`${results.unhandled} unhandled errors.`] : []),
        ];
  const passes =
    code === 0 ||
    (results !== undefined && counted.length === 0 && other.length === 0 && held.length > 0);
  return { passes, held, counted, other, ran };
}

/** The summary's words for the quarantined tests that ran, or nothing when none did. */
export function quarantineSummary(ran) {
  if (ran.length === 0) return "";
  const lines = ran.map(
    (one) =>
      `- ${one.state === "passed" ? "passed" : "**failed**"}: \`${one.file}\` > ${one.test} (#${one.entry?.issue ?? "?"})`,
  );
  return `### Quarantined tests\n\nThey ran; a failure among them does not fail CI.\n\n${lines.join("\n")}\n`;
}

function summarize(text) {
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary && text) appendFileSync(summary, `${text}\n`);
}

function issueStateFromGitHub(issue) {
  try {
    return execFileSync(
      "gh",
      ["issue", "view", String(issue), "--json", "state", "--jq", ".state"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    ).trim();
  } catch (error) {
    if (/Could not resolve|not found/i.test(String(error.stderr ?? ""))) return null;
    throw error;
  }
}

async function main([command, ...rest]) {
  if (command === "check") {
    const entries = loadQuarantine();
    const today = new Date().toISOString().slice(0, 10);
    const problems = await problemsOf(entries, { today, issueState: issueStateFromGitHub });
    for (const problem of problems) console.log(`::error title=Quarantine::${problem}`);
    if (problems.length > 0) {
      console.error(`${LIST}: ${problems.length} problems.\n  ${problems.join("\n  ")}`);
      return 1;
    }
    const count = `${entries.length} test${entries.length === 1 ? "" : "s"}`;
    console.log(`${LIST}: ${count} on the list, each with an open issue and in time.`);
    return 0;
  }
  if (command === "vitest") {
    const results = join(mkdtempSync(join(tmpdir(), "vitest-results-")), "results.json");
    // The reporters Vitest has by default, and the one that writes what is judged here.
    const reporters = [
      "--reporter=default",
      ...(process.env.GITHUB_ACTIONS === "true" ? ["--reporter=github-actions"] : []),
      "--reporter=./scripts/vitest-results.mjs",
    ];
    const run = spawnSync("pnpm", ["exec", "vitest", ...rest, ...reporters], {
      stdio: "inherit",
      env: { ...process.env, VITEST_RESULTS: results },
    });
    const code = run.status ?? 1;
    const read = existsSync(results) ? JSON.parse(readFileSync(results, "utf8")) : undefined;
    const verdict = judgeVitest(read, code, loadQuarantine());
    summarize(quarantineSummary(verdict.ran));
    for (const one of verdict.held) {
      console.log(
        `::warning title=Quarantined test failed::${one.file} > ${one.test} (#${one.entry.issue})`,
      );
    }
    if (!verdict.passes) return code || 1;
    if (code !== 0) {
      console.log(`Only quarantined tests failed (${verdict.held.length}): the run passes.`);
    }
    return 0;
  }
  console.error("Usage: node scripts/quarantine.mjs check | vitest <vitest arguments>");
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(await main(process.argv.slice(2)));
}
