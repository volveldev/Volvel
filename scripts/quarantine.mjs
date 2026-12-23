// The quarantine: tests that fail now and then, each with the issue that tracks it (CONTRIBUTING.md,
// "How CI runs"). A test on the list still runs and its result is in the run's summary, but its
// failure does not fail CI. The list cannot grow quietly: an entry whose issue is closed, or that
// is older than MAX_DAYS, fails CI until it is fixed or taken off.
//
//   node scripts/quarantine.mjs check              checks the list (reads each issue with `gh`)
//   node scripts/quarantine.mjs check --base <rev>   also checks that an entry taken off since <rev>
//                                                  comes with a change to the test or to the code
//   node scripts/quarantine.mjs vitest <args…>     runs `vitest <args…>`, and passes if what failed
//                                                  is on the list (scripts/vitest-results.mjs)
//
// The Playwright side is e2e/retry-report.ts, which uses the same list.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDiff } from "./test-guard.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const LIST = ".github/quarantine.json";
/** How long a test may stay on the list. Past it, CI fails until it is fixed or taken off. */
export const MAX_DAYS = 14;
/** How long an entry's category may stay `unknown`. */
export const MAX_UNKNOWN_DAYS = 3;
/** The kinds of flake, each with what fixes it. CONTRIBUTING.md, "Flaky tests", says what each means. */
export const CATEGORIES = {
  "async-wait": "wait for the condition, not for a time",
  time: "pass the time in, or freeze it",
  order: "make the test set up what it needs",
  "shared-state": "give the test its own database, tenant, file or port",
  environment: "make what it depends on explicit, or wait for it to be ready",
  unknown: `find the kind within ${MAX_UNKNOWN_DAYS} days`,
};
const RUNNERS = ["vitest", "playwright"];
const RUN_URL = /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const entriesIn = (text) => {
  const parsed = JSON.parse(text);
  return Array.isArray(parsed?.tests) ? parsed.tests : [];
};

/** The list's entries. A missing file is an empty list. */
export function loadQuarantine(root = ROOT) {
  const file = join(root, LIST);
  return existsSync(file) ? entriesIn(readFileSync(file, "utf8")) : [];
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

const keyOf = (entry) => `${entry.runner} ${entry.file} ${entry.test}`;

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
    if (!Object.hasOwn(CATEGORIES, entry.category ?? "")) {
      problems.push(
        `${name} does not say what kind of flake it is (category): one of ${Object.keys(CATEGORIES).join(", ")}.`,
      );
    }
    const key = keyOf(entry);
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
          `${name} has been on the list since ${entry.since}, more than ${MAX_DAYS} days: fix it (#${entry.issue}), and take it off with the fix.`,
        );
      }
      if (entry.category === "unknown" && age > MAX_UNKNOWN_DAYS) {
        problems.push(
          `${name} has had the category "unknown" since ${entry.since}, more than ${MAX_UNKNOWN_DAYS} days: find why it flakes, and name the kind.`,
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

/** The entries of `before` that `after` no longer has. One whose test was renamed is still there. */
export function takenOff(before, after) {
  const kept = new Set(after.map(keyOf));
  const known = new Set(before.map(keyOf));
  const renamed = after.filter((entry) => !known.has(keyOf(entry)));
  return before.filter((entry) => {
    if (kept.has(keyOf(entry))) return false;
    const at = renamed.findIndex(
      (one) =>
        one.runner === entry.runner && one.issue === entry.issue && one.flaked === entry.flaked,
    );
    if (at >= 0) renamed.splice(at, 1);
    return at < 0;
  });
}

const NUMBER = String.raw`\d[\d_]*(?:\s*\*\s*\d[\d_]*)*`;
/** What is taken out of both sides of a change before they are compared: none of it fixes a flake. */
const NOT_A_FIX = [
  // Comments on a line of their own, or after the code.
  [/^\s*(?:\/\/|\/\*|\*(?=[\s/]|$)|#\s).*$/gm, ""],
  [/\s\/\/\s.*$/gm, ""],
  // `test.skip(condition, "why");` and `test.slow();` inside a test.
  [/\b(?:test|it)\.(?:skip|fixme|fail|slow)\((?!\s*["'`])[^;]*?\);/g, ""],
  // `test.skip("…"`, `describe.skipIf(…)("…"`.
  [/\b(test|it|describe)((?:\.\w+)*?)\.(?:skip|fixme|todo|fails|fail)\b/g, "$1$2"],
  [/\b(test|it|describe)((?:\.\w+)*?)\.(?:skipIf|runIf)\([^)]*\)/g, "$1$2"],
  // `test.setTimeout(…)`, `page.waitForTimeout(…)`, and a promise that only waits.
  [/(?:\bawait\s+)?\b[\w.]+\.(?:set\w*Timeout|waitForTimeout)\([^()]*\);?/g, ""],
  [/\bawait new Promise\(\(?(\w+)\)? => setTimeout\(\1, [^()]*\)\);?/g, ""],
  // `retries: 2`, `{ timeout: 60_000 }`, `timeout-minutes: 30`, `--retries=2`.
  [/["']?\b(?:[\w-]*timeout(?:-minutes)?|retry|retries)["']?\s*:\s*[^,}\n]+,?/gi, ""],
  [/--(?:retry|retries|[\w-]*timeout)[= ][\w.]+/gi, ""],
  // `const LOAD_TIMEOUT = 30_000;`
  [new RegExp(String.raw`(\b\w*(?:timeout|retries)\w*\s*=\s*)${NUMBER}`, "gi"), "$1"],
  // Vitest's last argument: `}, 60_000);`.
  [new RegExp(String.raw`\}\s*,\s*${NUMBER}\s*,?\s*\)`, "g"), "})"],
  // What the formatter moves when one of these comes or goes.
  [/\s+/g, ""],
  [/,(?=[)\]}])/g, ""],
  [/,\{\}/g, ""],
  [/\(\{\}\)/g, "()"],
];

/** A side of a file's change without what is not a fix. */
const withoutRetries = (lines) =>
  NOT_A_FIX.reduce(
    (text, [pattern, by]) => text.replace(pattern, by),
    lines.map((line) => line.text).join("\n"),
  );

/** Files that hold neither a test nor the code it tests. */
const NOT_CODE = /^(?:docs|\.changeset)\/|\.md$|^\.github\/quarantine\.json$/;

/**
 * What a diff (`git diff --unified=0`) changes: "code" when it changes a test or code, "retries"
 * when all it changes there is retries, timeouts and skips, and "nothing" when it changes neither.
 */
export function kindOfChange(diff) {
  const files = parseDiff(diff).filter((file) => !NOT_CODE.test(file.to ?? file.from));
  const changed = files.filter((file) => file.removed.length + file.added.length > 0);
  if (changed.length === 0) return "nothing";
  return changed.some((file) => withoutRetries(file.removed) !== withoutRetries(file.added))
    ? "code"
    : "retries";
}

/**
 * What is wrong with taking these entries off in a change of this kind, one sentence each. An entry
 * whose issue is closed must come off (`problemsOf`), so a change to the list alone may do it.
 */
export async function removalProblems(removed, kind, issueState) {
  if (kind === "code") return [];
  const problems = [];
  for (const entry of removed) {
    const name = `"${entry.test}" (${entry.file}, #${entry.issue})`;
    if (kind === "retries") {
      problems.push(
        `${name} is taken off the list, and the change is only to retries, timeouts or skips. A retry is not a fix: change the test or the code it tests.`,
      );
    } else if ((await issueState(entry.issue)) !== "CLOSED") {
      problems.push(
        `${name} is taken off the list, and neither the test nor the code it tests changes. Take it off with the fix.`,
      );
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
      `- ${one.state === "passed" ? "passed" : "**failed**"}: \`${one.file}\` > ${one.test} (#${one.entry?.issue ?? "?"}, ${one.entry?.category ?? "no category"})`,
  );
  return `### Quarantined tests\n\nThey ran; a failure among them does not fail CI.\n\n${lines.join("\n")}\n`;
}

function summarize(text) {
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary && text) appendFileSync(summary, `${text}\n`);
}

function git(...args) {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
}

/** What is wrong with the entries taken off since `base`. */
async function removalsSince(base, entries, issueState) {
  const from = git("merge-base", base, "HEAD").trim();
  // Before the list there was nothing to take off.
  if (git("ls-tree", "--name-only", from, LIST).trim() === "") return [];
  const removed = takenOff(entriesIn(git("show", `${from}:${LIST}`)), entries);
  if (removed.length === 0) return [];
  const diff = git("diff", "--find-renames", "--unified=0", "--no-color", from, "HEAD");
  return removalProblems(removed, kindOfChange(diff), issueState);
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
    const [flag, base] = rest;
    if (flag !== undefined && (flag !== "--base" || !base)) {
      console.error("Usage: node scripts/quarantine.mjs check [--base <rev>]");
      return 2;
    }
    const entries = loadQuarantine();
    const today = new Date().toISOString().slice(0, 10);
    const problems = await problemsOf(entries, { today, issueState: issueStateFromGitHub });
    if (base) problems.push(...(await removalsSince(base, entries, issueStateFromGitHub)));
    for (const problem of problems) console.log(`::error title=Quarantine::${problem}`);
    if (problems.length > 0) {
      console.error(`${LIST}: ${problems.length} problems.\n  ${problems.join("\n  ")}`);
      return 1;
    }
    const count = `${entries.length} test${entries.length === 1 ? "" : "s"}`;
    console.log(
      `${LIST}: ${count} on the list, each with its category, an open issue and in time.`,
    );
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
        `::warning title=Quarantined test failed::${one.file} > ${one.test} (#${one.entry.issue}, ${one.entry.category})`,
      );
    }
    if (!verdict.passes) return code || 1;
    if (code !== 0) {
      console.log(`Only quarantined tests failed (${verdict.held.length}): the run passes.`);
    }
    return 0;
  }
  console.error(
    "Usage: node scripts/quarantine.mjs check [--base <rev>] | vitest <vitest arguments>",
  );
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(await main(process.argv.slice(2)));
}
