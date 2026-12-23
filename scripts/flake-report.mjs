// Says when a rerun of a CI run passed what an earlier attempt of it failed: the same commit,
// failed and then passed, is a flake, and the run's summary names it and the tests that failed.
// A test that passes only on Playwright's own retry is reported by e2e/retry-report.ts.
//
// Run by the "CI passed" job on a second or later attempt:
//   node scripts/flake-report.mjs        (GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT; gh)
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CATEGORIES, loadQuarantine } from "./quarantine.mjs";

// biome-ignore lint/suspicious/noControlCharactersInRegex: the colours of a log
const COLOUR = /\u001b\[[0-9;]*m/g;
const STAMP = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z /;
/** Vitest's " FAIL  file > suite > test". */
const VITEST = /^\s*FAIL\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?) > (.+?)\s*$/;
/** Playwright's "  1) [project] › e2e/file.spec.ts:12:1 › title". */
const PLAYWRIGHT = /^\s*\d+\) \[[^\]]+\] › (\S+?):\d+:\d+ › (.+?)\s*$/;

/** The tests a job's log says failed, as "file > names", each once. */
export function testsFailedIn(log) {
  const found = new Set();
  for (const raw of log.split("\n")) {
    const line = raw.replace(STAMP, "").replace(COLOUR, "");
    const match = VITEST.exec(line) ?? PLAYWRIGHT.exec(line);
    if (match) found.add(`${match[1]} > ${match[2]}`);
  }
  return [...found];
}

/**
 * The jobs that failed on an earlier attempt and passed on this one. `earlier` is each earlier
 * attempt's jobs, oldest first; a job is named by its name, which a matrix makes unique.
 */
export function flakesOf(earlier, now) {
  const passed = new Set(now.filter((job) => job.conclusion === "success").map((job) => job.name));
  const flakes = new Map();
  for (const [index, jobs] of earlier.entries()) {
    for (const job of jobs) {
      if (job.conclusion === "failure" && passed.has(job.name)) {
        flakes.set(job.name, { name: job.name, attempt: index + 1, id: job.id });
      }
    }
  }
  return [...flakes.values()];
}

/**
 * The entry of a test that `testsFailedIn` named, if it is on the list. Playwright's log joins names
 * with "›" and may fill the line with a rule.
 */
const entryOf = (entries, test) => {
  const name = test.replace(/[\s─]+$/, "").replaceAll(" › ", " > ");
  return entries.find((entry) => `${entry.file} > ${entry.test}` === name);
};

/** The summary's words for the flakes found, or nothing when there were none. */
export function flakeSummary(flakes, entries = []) {
  if (flakes.length === 0) return "";
  const words = (test) => {
    const entry = entryOf(entries, test);
    return entry ? `${test} (quarantined, #${entry.issue}, ${entry.category})` : test;
  };
  const unlisted = flakes.some((flake) => flake.tests.some((test) => !entryOf(entries, test)));
  const ask = unlisted
    ? ` A new entry says what kind of flake it is, in its \`category\`: ${Object.keys(CATEGORIES)
        .map((one) => `\`${one}\``)
        .join(", ")}.`
    : "";
  const lines = flakes.map((flake) => {
    const tests =
      flake.tests.length > 0
        ? flake.tests.map((test) => `\n  - ${words(test)}`).join("")
        : "\n  - (no test named in its log: a step failed)";
    return `- **${flake.name}** failed on attempt ${flake.attempt} and passed on this one:${tests}`;
  });
  return `### Passed on a rerun\n\nThe same commit failed and then passed: these are flakes. Fix them, or quarantine them with an issue (CONTRIBUTING.md, "Flaky tests").${ask}\n\n${lines.join("\n")}\n`;
}

const gh = (...args) =>
  execFileSync("gh", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const jobsOf = (repo, run, attempt) =>
  JSON.parse(
    gh(
      "api",
      `repos/${repo}/actions/runs/${run}/attempts/${attempt}/jobs?per_page=100`,
      "--jq",
      "[.jobs[] | {id, name, conclusion}]",
    ),
  );

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const run = process.env.GITHUB_RUN_ID;
  const attempt = Number(process.env.GITHUB_RUN_ATTEMPT ?? 1);
  if (!repo || !run || attempt < 2) return 0;
  const earlier = [];
  for (let n = 1; n < attempt; n++) earlier.push(jobsOf(repo, run, n));
  const flakes = flakesOf(earlier, jobsOf(repo, run, attempt)).map((flake) => {
    let tests = [];
    try {
      tests = testsFailedIn(gh("api", `repos/${repo}/actions/jobs/${flake.id}/logs`));
    } catch {
      // A log that is gone names no test; the job is still named.
    }
    return { ...flake, tests };
  });
  const text = flakeSummary(flakes, loadQuarantine());
  if (!text) return 0;
  console.log(text);
  for (const flake of flakes) {
    const what = flake.tests.length > 0 ? flake.tests.join("; ") : "a step";
    console.log(
      `::warning title=Passed on a rerun::${flake.name} failed on attempt ${flake.attempt}: ${what}`,
    );
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(await main());
}
