#!/usr/bin/env node
/**
 * #664: a fix comes with a test that failed before it. A test written after a fix often passes on
 * the broken code too: it tests the new code, not the bug. This settles it by running the tests:
 * the test files a fix adds or changes run on the fix, where they must pass, and on the commit
 * before it, with only those files taken from the fix, where at least one test must fail. A helper
 * of the tests that the fix adds, such as `testing-holds.ts`, is taken too (`helpersOf`).
 *
 *   node scripts/fix-test.mjs plan <base> <head>
 *     Prints what the run needs, as `name=value` lines for $GITHUB_OUTPUT: `base` (the commit the
 *     fix starts from), `tests` (whether it has unit tests to run) and `engines` (whether one of
 *     them needs MySQL and SQL Server).
 *
 *   node scripts/fix-test.mjs run <base> <head> <result.json> [vitest arguments]
 *     Runs them on both commits and writes what each test did. It checks out other commits in the
 *     repository it is started in, so run it in a worktree of its own; it refuses one with changes,
 *     and puts back what was checked out. The tests run in a process namespace of their own
 *     (scripts/isolate.mjs), because new tests on the code before the fix can do what that code does
 *     not guard against. Where there can be none, it runs nothing and fails.
 *
 *   PR_BODY=… PR_LABELS='["…"]' node scripts/fix-test.mjs answer <base> <head> [result.json]
 *     Reports it, and fails when no test failed before the fix and the description gives no reason
 *     under `## Why no failing test` (`REASONS`), or when a test fails on the fix.
 *
 * The workflow is .github/workflows/fix-test.yml; CONTRIBUTING.md, "Before you push", says more.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isolation } from "./isolate.mjs";
import { loadQuarantine, quarantined } from "./quarantine.mjs";
import { USES } from "./source-engines.mjs";
import { textsOf } from "./source-readers.mjs";
import { answerLines, isTestFile, parseDiff } from "./test-guard.mjs";

export const HEADING = "Why no failing test";
/** The label with which the owner accepts a fix with no failing test, for any other reason. */
export const LABEL = "no-failing-test";

const UNIT = /\.test\.(?:ts|tsx|mjs)$/;
const SUITE = /\.suite\.tsx?$/;
/** What tests share, beside them: `testing.ts`, `testing-flows.ts`. */
const HELPER = /(?:^|\/)testing(?:-[\w-]+)?\.tsx?$/;
/** What a file imports, or gives on, by a relative path. */
const IMPORT = /\b(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;
/** What decides which packages are installed. */
const MANIFESTS = [
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".pnpmfile.cjs",
  ":(glob)**/package.json",
];

const gitIn =
  (root) =>
  (...args) =>
    execFileSync("git", ["-c", "core.quotePath=false", ...args], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 512 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });

/**
 * What the fix changes: `base`, the commit it starts from; `changed`, every path; `files`, the unit
 * test files and suites to take from the fix; `added`, the lines it adds to each; and `new`, the
 * paths that were not there before it.
 */
export function changeOf(root, base, head) {
  const git = gitIn(root);
  const from = git("merge-base", base, head).trim();
  const diff = parseDiff(git("diff", "--find-renames", "--unified=0", "--no-color", from, head));
  const tests = diff.filter(
    ({ to, added, removed }) =>
      to !== null &&
      isTestFile(to) &&
      (UNIT.test(to) || (SUITE.test(to) && !to.startsWith("e2e/"))) &&
      added.length + removed.length > 0,
  );
  return {
    base: from,
    changed: [...new Set(diff.flatMap(({ from: was, to }) => [was, to]).filter(Boolean))],
    files: tests.map(({ to }) => to),
    new: diff.filter(({ from: was }) => was === null).map(({ to }) => to),
    added: Object.fromEntries(tests.map(({ to, added }) => [to, added.map(({ line }) => line)])),
  };
}

/** The test files that Vitest runs for these: themselves, and for a suite the files that import it. */
export function runnersOf(git, head, files) {
  const runners = files.flatMap((file) => {
    if (UNIT.test(file)) return [file];
    const name = basename(file).replace(/\.tsx?$/, "");
    return git("ls-tree", "--name-only", head, `${dirname(file)}/`)
      .split("\n")
      .filter((one) => UNIT.test(one) && git("show", `${head}:${one}`).includes(`./${name}.`));
  });
  return [...new Set(runners)].sort();
}

/** The files of `head` that import the file at `path`, each by a relative path. */
function importersOf(git, head, path) {
  const bare = (one) => one.replace(/\.[cm]?[jt]sx?$/, "");
  let named;
  try {
    named = git("grep", "-lzF", "-e", `/${basename(bare(path))}`, head).split("\0");
  } catch (error) {
    // What `git grep` says when it finds nothing.
    if (error.status === 1) return [];
    throw error;
  }
  return named
    .filter((one) => one !== "")
    .map((one) => one.slice(head.length + 1))
    .filter((one) =>
      [...git("show", `${head}:${one}`).matchAll(IMPORT)].some(
        ([, from]) => bare(join(dirname(one), from)) === bare(path),
      ),
    );
}

/**
 * The helpers to take from the fix with its tests, `files`: those that it adds (`added` has every
 * path it adds) and that one of these tests imports, itself or through another such helper. Without
 * them the test would not start before the fix. A helper that was there stays as it was, and one
 * that the product imports too is part of the fix: with either, the bug could be gone.
 */
export function helpersOf(git, head, added, files) {
  const helpers = added
    .filter((path) => HELPER.test(path) && !isTestFile(path))
    .map((path) => ({ path, importers: importersOf(git, head, path) }))
    .filter(({ importers }) => importers.every((one) => isTestFile(one) || HELPER.test(one)));
  const taken = new Set(files);
  let more = true;
  while (more) {
    const next = helpers.filter(
      ({ path, importers }) => !taken.has(path) && importers.some((one) => taken.has(one)),
    );
    for (const { path } of next) taken.add(path);
    more = next.length > 0;
  }
  return helpers.map(({ path }) => path).filter((path) => taken.has(path));
}

/** What Vitest's JSON report says of each test file: its tests by name, or why it did not load. */
export function readReport(report, root) {
  const files = {};
  for (const { name, message, assertionResults } of report.testResults ?? []) {
    const tests = {};
    for (const {
      fullName,
      ancestorTitles,
      title,
      status,
      location,
      failureMessages,
    } of assertionResults) {
      const names = [...(ancestorTitles ?? []), title].filter(Boolean).join(" > ") || fullName;
      // Two tests of one name: the one that failed counts.
      if (tests[names]?.status === "failed") continue;
      tests[names] = {
        status,
        line: location?.line ?? null,
        why: failureMessages?.[0]?.split("\n")[0] ?? "",
      };
    }
    const file = name.startsWith(root) ? name.slice(root.length + 1) : name;
    files[file] = { tests, message: (message ?? "").split("\n")[0] };
  }
  return files;
}

/** Whether the fix's added lines are in this test: from its line to the next test's. */
function touched(line, lines, added) {
  if (line === null || !added) return false;
  const next = Math.min(...lines.filter((one) => one > line), Number.POSITIVE_INFINITY);
  return added.some((one) => one >= line && one < next);
}

/**
 * Each test by what it did on the fix (`head`) and before it (`base`), both as `readReport` gives:
 *   - `failed-then-passed`: it shows the bug;
 *   - `passed-both`: it does not;
 *   - `failed-on-head`: the fix does not pass it;
 *   - `not-on-base`: it did not run before the fix, as when its file imports a file the fix adds;
 *   - `skipped`: it did not run on the fix.
 */
export function compare(runners, head, base, added, held = () => false) {
  return runners.flatMap((file) => {
    const after = head[file];
    const tests = Object.entries(after?.tests ?? {});
    if (tests.length === 0) {
      const why = after?.message || "Vitest ran no test of it";
      return [{ file, test: null, kind: "failed-on-head", why, changed: true }];
    }
    const lines = tests.map(([, { line }]) => line).filter((line) => line !== null);
    return tests.map(([test, { status, line, why }]) => {
      const before = base[file]?.tests[test];
      const one = { file, test, why: "", changed: touched(line, lines, added[file]) };
      if (status === "failed") {
        return held(file, test)
          ? { ...one, kind: "skipped", why: "quarantined" }
          : { ...one, kind: "failed-on-head", why };
      }
      if (status !== "passed") return { ...one, kind: "skipped" };
      if (before?.status === "failed") {
        return { ...one, kind: "failed-then-passed", why: before.why };
      }
      if (before?.status === "passed") return { ...one, kind: "passed-both" };
      return { ...one, kind: "not-on-base", why: base[file]?.message ?? "" };
    });
  });
}

/** What the tests need built. The console's files are not among it: no unit test reads them. */
export function buildsFor(root, runners) {
  const texts = runners.flatMap((file) => textsOf(file, root)).join("\n");
  const docs =
    runners.some((file) => file.startsWith("packages/docs")) ||
    /packages\/docs|docs\/dist|@volvel\/docs\b/.test(texts);
  const screens =
    runners.some((file) => file.startsWith("packages/cli/")) && /screens/i.test(texts);
  return [
    ["exec", "tsc", "-b"],
    ...(docs ? [["--filter", "@volvel/docs", "build"]] : []),
    ...(screens ? [["--filter", "@volvel/screens", "build"]] : []),
  ];
}

/** `pnpm install` may remove the installed packages first, and asks before it does unless it is CI. */
const pnpm = (root) => (args) =>
  spawnSync("pnpm", args, {
    cwd: root,
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, CI: "true" },
  }).status === 0;

function vitestOnce(isolated, root, runners, args, stdio, seconds) {
  const dir = mkdtempSync(join(tmpdir(), "fix-test-"));
  const out = join(dir, "report.json");
  try {
    isolated(
      [
        ...["timeout", "--kill-after=5", String(seconds)],
        process.execPath,
        join(root, "node_modules/vitest/vitest.mjs"),
        "run",
        ...runners,
        "--includeTaskLocation",
        "--reporter=default",
        "--reporter=json",
        `--outputFile.json=${out}`,
        ...args,
      ],
      { cwd: root, stdio },
    );
    return existsSync(out) ? readReport(JSON.parse(readFileSync(out, "utf8")), root) : undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** How long a run may take: of all the files, of one alone, and of all those alone, in seconds. */
const LIMITS = { all: 480, one: 60, alone: 300 };

/**
 * What Vitest reports of the test files, run isolated. A test that ends the whole run, or never ends
 * (the code before the fix may be too slow to read what the test gives it), takes the report with
 * it: then each file runs alone, so that the others are still reported.
 */
function vitest(isolated, root, runners, args, stdio, limits) {
  const once = (files, seconds) => vitestOnce(isolated, root, files, args, stdio, seconds);
  const all = once(runners, limits.all);
  if (all) return all;
  const until = Date.now() + limits.alone * 1000;
  const ended = {
    tests: {},
    message: "its run ended, or took too long, before Vitest reported it",
  };
  return Object.assign(
    {},
    ...runners.map(
      (file) =>
        (runners.length > 1 && Date.now() < until && once([file], limits.one)) || { [file]: ended },
    ),
  );
}

/** Runs the fix's tests on the fix and before it, in `root`, and says what each did. */
export function runBoth(
  root,
  base,
  head,
  {
    args = [],
    run = pnpm(root),
    builds = buildsFor,
    stdio = ["ignore", "inherit", "inherit"],
    limits = LIMITS,
  } = {},
) {
  // First, so that nothing is checked out or run on a machine that cannot isolate the tests.
  const isolated = isolation();
  const git = gitIn(root);
  if (git("status", "--porcelain").trim() !== "") {
    throw new Error(
      "The repository has changes: commit them, or run this in a worktree of its own.",
    );
  }
  const change = changeOf(root, base, head);
  const runners = runnersOf(git, head, change.files);
  if (runners.length === 0) return [];
  const started = git("rev-parse", "--abbrev-ref", "HEAD").trim();
  const back = started === "HEAD" ? git("rev-parse", "HEAD").trim() : started;
  const moveTo = (rev, how = ["--detach"]) => {
    const at = git("rev-parse", "HEAD").trim();
    git("checkout", "--quiet", "--force", ...how, rev);
    if (git("diff", "--name-only", at, "HEAD", "--", ...MANIFESTS).trim() !== "") {
      run(["install", "--frozen-lockfile"]);
    }
  };
  try {
    moveTo(head);
    const steps = builds(root, runners);
    for (const step of steps) {
      if (!run(step)) throw new Error(`On the fix, \`pnpm ${step.join(" ")}\` failed.`);
    }
    const after = vitest(isolated, root, runners, args, stdio, limits);
    moveTo(change.base);
    // Before the fix's tests are there: they may not compile against the code before it.
    for (const step of steps) run(step);
    const taken = [...new Set([...change.files, ...runners])];
    git("checkout", "--quiet", head, "--", ...taken, ...helpersOf(git, head, change.new, taken));
    const before = vitest(isolated, root, runners, args, stdio, limits);
    const entries = loadQuarantine(root);
    return compare(runners, after, before, change.added, (file, test) =>
      Boolean(quarantined(entries, "vitest", file, test, root)),
    );
  } finally {
    moveTo(back, []);
  }
}

/** Configuration of CI and of the build, and what may change beside it. */
const CONFIGURATION =
  /^(?:\.github\/|\.changeset\/|docs\/|scripts\/|deploy\/|Dockerfile$|[^/]+$)|(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|vite\.config\.[cm]?[jt]s)$/;

/** The reasons a fix may have no failing test. Each is a line that starts with its `words`. */
export const REASONS = [
  {
    words: "CI or build configuration",
    problem: (_, { changed }) => {
      const other = changed.find((path) => !CONFIGURATION.test(path));
      return other && `\`${other}\` is not configuration of CI or of the build`;
    },
  },
  { words: "Documentation or copy only", problem: () => undefined },
  {
    words: "Browser spec",
    problem: (rest, { exists }) => {
      const spec = /e2e\/[\w./-]+\.(?:spec|suite)\.ts/.exec(rest)?.[0];
      if (!spec) return "it names no spec (`e2e/….spec.ts`)";
      return exists(spec) ? undefined : `there is no \`${spec}\``;
    },
  },
  {
    words: "Service CI does not run",
    problem: (rest) =>
      rest.split(/\s+/).filter((word) => /\w/.test(word)).length < 4
        ? "it does not say which service, and what was run instead"
        : undefined,
  },
];

/**
 * The reason the description gives: `{ words }` when it is one of `REASONS`, else `{ problem }`, or
 * nothing when the section is empty. `about` has the paths `changed`, and whether a file `exists`.
 */
export function reasonIn(body, about) {
  const lines = answerLines(body, HEADING);
  let problem;
  for (const line of lines) {
    const text = line.replace(/^[\s>*-]+/, "").replaceAll("**", "");
    const reason = REASONS.find(({ words }) => text.toLowerCase().startsWith(words.toLowerCase()));
    if (!reason) continue;
    const wrong = reason.problem(text.slice(reason.words.length), about);
    if (!wrong) return { words: reason.words };
    problem ??= `"${reason.words}" does not hold: ${wrong}`;
  }
  if (problem) return { problem };
  return lines.length > 0
    ? { problem: "the reason in the description is none of the ones below" }
    : undefined;
}

/** Whether the fix passes, and why, from what its tests did, its description and its labels. */
export function verdict(tests, { body = "", labels = [], ...about }) {
  const broken = tests.some(({ kind }) => kind === "failed-on-head");
  const shown = tests.some(({ kind }) => kind === "failed-then-passed");
  if (broken) return { pass: false, why: "a test of the fix fails on the fix" };
  if (shown) return { pass: true, why: "a test failed before the fix and passes on it" };
  if (labels.includes(LABEL)) return { pass: true, why: `the label \`${LABEL}\`` };
  const reason = reasonIn(body, about);
  if (reason?.words) return { pass: true, why: `no failing test, for a reason: ${reason.words}` };
  const why = tests.length > 0 ? "no test of the fix failed before it" : "the fix has no unit test";
  return { pass: false, why: reason ? `${why}, and ${reason.problem}` : why, ask: true };
}

/** The report, in Markdown, for the log and the job's summary. */
export function report(tests, { pass, why, ask }) {
  const out = [
    `**Fix has a failing test**: ${pass ? "yes" : "no"}. ${why[0].toUpperCase()}${why.slice(1)}.`,
  ];
  const list = (title, some) => {
    if (some.length === 0) return;
    out.push("", title, "");
    for (const { file, test, why: message } of some.slice(0, 30)) {
      const said = message ? `: ${message.replace(/\s+/g, " ").slice(0, 200)}` : "";
      out.push(`- \`${file}\`${test ? ` > ${test}` : ""}${said}`);
    }
    if (some.length > 30) out.push(`- and ${some.length - 30} more`);
  };
  const of = (kind) => tests.filter((one) => one.kind === kind);
  list("Failed on the fix:", of("failed-on-head"));
  list("Failed before the fix, and pass on it:", of("failed-then-passed"));
  list(
    "New or changed, and pass before the fix too. They do not test the bug:",
    of("passed-both").filter(({ changed }) => changed),
  );
  // A file that did not load before the fix is named once, not with each of its tests.
  const absent = Object.values(Object.groupBy(of("not-on-base"), ({ file }) => file)).flatMap(
    (some) =>
      some.length > 1 && some[0].why ? [{ ...some[0], test: `${some.length} tests` }] : some,
  );
  list("Did not run before the fix, so they do not show the bug:", absent);
  const same = of("passed-both").filter(({ changed }) => !changed).length;
  if (same > 0) out.push("", `${same} other tests in the same files pass on both.`);
  if (ask) {
    out.push(
      "",
      `Add a test that fails without the fix. If there can be none, say why under \`## ${HEADING}\` in the description, in a line that starts with one of these:`,
      "",
      "- `CI or build configuration`: the fix changes nothing else.",
      "- `Documentation or copy only`: say which text.",
      "- `Browser spec`: name the spec that failed (`e2e/….spec.ts`).",
      "- `Service CI does not run`: name the service, and say what you ran instead.",
      "",
      `For any other reason, the owner adds the label \`${LABEL}\`. Editing the description or adding the label runs this check again.`,
    );
  }
  return `${out.join("\n")}\n`;
}

function main([command, base, head, ...rest]) {
  if (!["plan", "run", "answer"].includes(command) || !base || !head) {
    console.error(
      "Usage: node scripts/fix-test.mjs plan | run | answer <base> <head> [result.json]",
    );
    return 2;
  }
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const git = gitIn(root);
  const [file, ...args] = rest;
  if (command === "run") {
    writeFileSync(file, `${JSON.stringify(runBoth(root, base, head, { args }), null, 2)}\n`);
    return 0;
  }
  const change = changeOf(root, base, head);
  if (command === "plan") {
    const runners = runnersOf(git, head, change.files);
    const engines = runners.some((one) => USES.test(git("show", `${head}:${one}`)));
    console.log(`base=${change.base}\ntests=${runners.length > 0}\nengines=${engines}`);
    return 0;
  }
  const tests = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  const result = verdict(tests, {
    body: process.env.PR_BODY ?? "",
    labels: JSON.parse(process.env.PR_LABELS || "[]"),
    changed: change.changed,
    exists: (path) => git("ls-tree", "--name-only", head, path).trim() === path,
  });
  const text = report(tests, result);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (!result.pass) console.log(`::error title=Fix has a failing test::${result.why}`);
  return result.pass ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
