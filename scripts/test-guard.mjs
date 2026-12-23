#!/usr/bin/env node
/**
 * #440: a pull request that removes or weakens tests says why. A green build can be bought by
 * weakening the tests: an assertion deleted, a test file removed, a skip added. Each can be right,
 * and each must be seen. This reads the diff of a pull request against its base and lists what it
 * finds, each with its file and line; the pull request's description names each file under
 * `## Tests removed or weakened`, with a reason. A finding not named fails, and an added `.only`
 * always fails. It does not judge whether a test is good.
 *
 * It finds, in test files (`*.test.ts`, `*.test.tsx`, `*.test.mjs`, `*.suite.ts`, `*.suite.tsx`,
 * `e2e/**\/*.spec.ts`, `e2e/**\/*.suite.ts`):
 *   - a test file deleted, or renamed to a name that is not a test file;
 *   - fewer `expect(`/`assert` calls in a file than before, or fewer `test(`/`it(` cases (net, per
 *     file, so a refactor that adds as many as it removes is not a finding);
 *   - an added skip: `.skip`, `.todo`, `.fails`, `.fail`, `.fixme`, `.skipIf`, `.runIf` on `test`,
 *     `it` or `describe`;
 *   - an added `.only` on `test`, `it` or `describe`;
 * and a change that narrows what runs: `include`/`exclude` in a Vitest config, `testIgnore`/`grep`
 * in a Playwright config, an added `passWithNoTests`, or a test taken off `ALWAYS` or `WHEN` in
 * `scripts/source-readers.mjs`. An entry added to `.github/quarantine.json` is governed by
 * `scripts/quarantine.mjs` and is not a finding here.
 *
 *   PR_BODY="$(gh pr view <n> --json body --jq .body)" node scripts/test-guard.mjs <base> <head>
 *     Lists the findings of `git diff <base>...<head>`, and fails if one is not named in the
 *     description, or is an `.only`. Writes them to the job's summary in CI.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const HEADING = "Tests removed or weakened";
export const READERS = "scripts/source-readers.mjs";

const TEST_FILE = /\.(?:test\.(?:ts|tsx|mjs)|suite\.(?:ts|tsx))$/;
const E2E_FILE = /^e2e\/(?:.+\/)?[^/]+\.(?:spec|suite)\.ts$/;
const VITEST_CONFIG = /(?:^|\/)vitest\.(?:config|workspace)\.[cm]?[jt]s$/;
const PLAYWRIGHT_CONFIG = /(?:^|\/)playwright\.config\.[cm]?[jt]s$/;
const RUNS_TESTS = /(?:^|\/)package\.json$|^\.github\/workflows\/[^/]+\.ya?ml$/;

const RECEIVER = String.raw`(?<![\w$.])(?:test|it|describe)(?:\.\w+)*`;
const ONLY = new RegExp(`${RECEIVER}\\.only\\b`, "g");
const SKIP = new RegExp(`${RECEIVER}\\.(skip|todo|fails|fail|fixme|skipIf|runIf)\\b`, "g");
const ASSERTION = /(?<![\w$.])(?:expect|assert)(?:\.\w+)*\(/g;
const MODIFIERS = "only|skip|todo|fails|fail|fixme|concurrent|sequential|slow|skipIf|runIf";
// A case: `test("…"` or `it("…"`, the name maybe on the next line, or `test.each(…)` / `test.for(…)`.
// Not Playwright's `test.skip(condition, "…")` inside a test, which is a skip and not a case.
const CASE = new RegExp(
  `(?<![\\w$.])(?:test|it)(?:\\.(?:${MODIFIERS})(?:\\([^)]*\\))?)*(?:\\((?=\\s*(?:["'\`]|$))|\\.(?:each|for)\\()`,
  "g",
);

/**
 * Whether a skip found by SKIP runs on a condition: `skipIf(…)`, `runIf(…)`, or Playwright's
 * `test.skip(condition, "why")`, whose first argument is not a test's name. The line is `code()`'s.
 */
function conditional(match, line) {
  if (match[1] === "skipIf" || match[1] === "runIf") return true;
  if (!["skip", "fixme", "fail"].includes(match[1])) return false;
  const next = /^\(\s*(\S)?/.exec(line.slice(match.index + match[0].length));
  return next !== null && next[1] !== undefined && !/["'`)]/.test(next[1]);
}

/** A test file, by its path from the repository's root. */
export function isTestFile(path) {
  return TEST_FILE.test(path) || E2E_FILE.test(path);
}

/**
 * The line's code without its comments and the text of its strings (the quotes stay), so a skip or
 * an `expect(` written in a string or a comment is not counted. One line at a time: a string or a
 * comment over several lines is read as code after its first line.
 */
export function code(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith("*") || trimmed.startsWith("/*")) return "";
  let out = "";
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) {
        quote = null;
        out += char;
      }
      continue;
    }
    if (char === "/" && line[i + 1] === "/") break;
    if (char === "/" && line[i + 1] === "*") {
      const end = line.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") quote = char;
    out += char;
  }
  return out;
}

const count = (text, pattern) => (code(text).match(pattern) ?? []).length;

/** Git's path from a `--- a/x` or `+++ b/x` line, or null for /dev/null. */
function headerPath(rest) {
  const path = rest.replace(/\t.*$/, "");
  return path === "/dev/null" ? null : path.replace(/^[ab]\//, "");
}

/**
 * The files of a unified diff (`git diff --find-renames --unified=0`), each with its path before and
 * after (null when added or deleted) and its removed and added lines with their line numbers.
 */
export function parseDiff(text) {
  const files = [];
  let file = null;
  let oldLine = 0;
  let newLine = 0;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const start = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
    if (start) {
      file = { from: start[1], to: start[2], removed: [], added: [], hunk: false };
      files.push(file);
      continue;
    }
    if (!file) continue;
    if (!file.hunk) {
      if (line.startsWith("new file mode")) file.from = null;
      else if (line.startsWith("deleted file mode")) file.to = null;
      else if (line.startsWith("rename from ")) file.from = line.slice(12);
      else if (line.startsWith("rename to ")) file.to = line.slice(10);
      else if (line.startsWith("--- ")) file.from = headerPath(line.slice(4));
      else if (line.startsWith("+++ ")) file.to = headerPath(line.slice(4));
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      file.hunk = true;
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      continue;
    }
    if (!file.hunk) continue;
    if (line.startsWith("-")) file.removed.push({ line: oldLine++, text: line.slice(1) });
    else if (line.startsWith("+")) file.added.push({ line: newLine++, text: line.slice(1) });
    else if (line.startsWith(" ")) {
      oldLine++;
      newLine++;
    }
  }
  for (const each of files) delete each.hunk;
  return files;
}

/** The test paths listed in `ALWAYS`, and those that are keys of `WHEN`, in the file's text. */
export function readerLists(text) {
  const section = (start, end) => {
    const at = text.indexOf(start);
    if (at < 0) return [];
    const body = text.slice(at, text.indexOf(end, at));
    const lines = [];
    for (const [index, line] of body.split("\n").entries()) {
      const path = /^\s*"([^"]+)"\s*[,:]/.exec(line);
      if (path && isTestFile(path[1])) lines.push({ path: path[1], index });
    }
    const offset = text.slice(0, at).split("\n").length;
    return lines.map(({ path, index }) => ({ path, line: offset + index }));
  };
  return {
    always: section("export const ALWAYS = [", "\n];"),
    when: section("export const WHEN = {", "\n};"),
  };
}

/** A finding about a test taken off a list of `scripts/source-readers.mjs`. */
function readerFindings(before, after) {
  const was = readerLists(before);
  const now = readerLists(after);
  const always = new Set(now.always.map((each) => each.path));
  const listed = new Set([...always, ...now.when.map((each) => each.path)]);
  const findings = [];
  for (const { path, line } of was.always) {
    if (always.has(path)) continue;
    findings.push({
      file: path,
      line,
      where: READERS,
      what: listed.has(path)
        ? "moved from ALWAYS to WHEN in scripts/source-readers.mjs: the fast lane runs it less often"
        : "taken off ALWAYS in scripts/source-readers.mjs: the fast lane no longer runs it",
    });
  }
  for (const { path, line } of was.when) {
    if (listed.has(path)) continue;
    findings.push({
      file: path,
      line,
      where: READERS,
      what: "taken off WHEN in scripts/source-readers.mjs: the fast lane no longer runs it",
    });
  }
  return findings;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * What the diff removes or weakens, each `{ file, line, what, only? }`: `file` is the test file
 * the description names (for a change to a config, the config), `line` its line (after the change;
 * before it for what was removed). `read(rev, path)` gives a file's text at "base" or "head"; it is
 * needed only when `scripts/source-readers.mjs` changed.
 */
export function findings(diff, read = () => "") {
  const found = [];
  for (const file of parseDiff(diff)) {
    const { from, to } = file;
    const wasTest = from !== null && isTestFile(from);
    const isTest = to !== null && isTestFile(to);
    if (wasTest && to === null) {
      found.push({ file: from, line: 1, what: "test file deleted" });
      continue;
    }
    if (wasTest && !isTest) {
      found.push({ file: from, line: 1, what: `renamed to ${to}, which is not a test file` });
      continue;
    }
    if (isTest) {
      for (const [pattern, noun] of [
        [ASSERTION, "assertion"],
        [CASE, "test case"],
      ]) {
        const removed = file.removed.filter((each) => count(each.text, pattern) > 0);
        const lost = removed.reduce((sum, each) => sum + count(each.text, pattern), 0);
        const gained = file.added.reduce((sum, each) => sum + count(each.text, pattern), 0);
        if (lost > gained) {
          found.push({
            file: to,
            line: removed[0].line,
            what: `${plural(lost - gained, noun)} fewer (${lost} removed, ${gained} added); line ${removed[0].line} is the first removed, before the change`,
          });
        }
      }
      for (const { line, text } of file.added) {
        const body = code(text);
        for (const match of body.matchAll(ONLY)) {
          found.push({
            file: to,
            line,
            what: `${match[0]} added: only this test would run. Take it out; a reason does not let it pass`,
            only: true,
          });
        }
        for (const match of body.matchAll(SKIP)) {
          // A new file weakens no test that ran before: there, only a skip with no condition is one.
          if (from === null && conditional(match, body)) continue;
          found.push({ file: to, line, what: `${match[0]} added: a test that does not run` });
        }
      }
      continue;
    }
    if (to === null) continue;
    const changed = [
      ...file.removed.map((each) => ({ ...each, sign: "removed" })),
      ...file.added.map((each) => ({ ...each, sign: "added" })),
    ];
    const flag = (pattern, why) => {
      for (const { line, text, sign } of changed) {
        for (const match of code(text).matchAll(pattern)) {
          found.push({ file: to, line, what: `${match[0]} ${sign}: ${why}` });
        }
      }
    };
    if (VITEST_CONFIG.test(to)) {
      flag(/\b(?:include|exclude)\b/g, "may change which unit tests run");
    } else if (PLAYWRIGHT_CONFIG.test(to)) {
      flag(/\b(?:testIgnore|grepInvert|grep)\b/g, "may change which browser tests run");
    }
    if (VITEST_CONFIG.test(to) || PLAYWRIGHT_CONFIG.test(to) || RUNS_TESTS.test(to)) {
      for (const { line, text } of file.added) {
        // In package.json and a workflow the flag is in a string: read the whole line.
        if (/passWithNoTests/.test(text)) {
          found.push({
            file: to,
            line,
            what: "passWithNoTests added: a run that finds no tests passes",
          });
        }
      }
    }
    if (to === READERS && from === READERS) {
      found.push(...readerFindings(read("base", READERS), read("head", READERS)));
    }
  }
  return found;
}

/** The text without its HTML comments, as GitHub shows it: one not closed runs to the end. */
function withoutComments(text) {
  let out = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf("<!--", at);
    if (start < 0) return out + text.slice(at);
    out += text.slice(at, start);
    const end = text.indexOf("-->", start + 4);
    if (end < 0) return out;
    at = end + 3;
  }
}

/**
 * The lines of the description under `## Tests removed or weakened`, or another heading, up to the
 * next heading of its level or higher, without HTML comments.
 */
export function answerLines(body, heading = HEADING) {
  const text = withoutComments((body ?? "").replace(/\r\n/g, "\n"));
  const lines = text.split("\n");
  const start = lines.findIndex((line) =>
    new RegExp(`^#{1,3}\\s+${heading}\\s*#*\\s*$`, "i").test(line.trim()),
  );
  if (start < 0) return [];
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line.trim())) break;
    if (line.trim() !== "") out.push(line);
  }
  return out;
}

/**
 * Whether the description names the file with a reason: a line of the section that holds the path
 * and at least three more words.
 */
export function named(file, lines) {
  return lines.some((line) => {
    if (!line.includes(file)) return false;
    const rest = line
      .split(file)
      .join(" ")
      .replace(/[`*_:;,.()[\]>-]/g, " ");
    return rest.split(/\s+/).filter((word) => /\w/.test(word)).length >= 3;
  });
}

/** The findings with whether each is answered, and whether the check passes. */
export function verdict(found, body) {
  const lines = answerLines(body);
  const results = found.map((finding) => ({
    ...finding,
    answered: !finding.only && named(finding.file, lines),
  }));
  return { results, pass: results.every((each) => each.answered) };
}

/** The report, in Markdown, for the log and the job's summary. */
export function report({ results, pass }) {
  if (results.length === 0) return "**Tests kept**: no test removed or weakened.\n";
  const out = [
    pass
      ? `**Tests kept**: ${plural(results.length, "finding")}, each named in the description.`
      : `**Tests kept**: ${plural(results.filter((each) => !each.answered).length, "finding")} to answer.`,
    "",
  ];
  for (const each of results) {
    const mark = each.answered ? "named" : each.only ? "take out" : "not named";
    const where = each.where ? `${each.where}:${each.line}` : `${each.file}:${each.line}`;
    out.push(`- ${mark}: \`${where}\` ${each.where ? `(${each.file}) ` : ""}${each.what}`);
  }
  const open = results.filter((each) => !each.answered && !each.only);
  if (open.length > 0) {
    const files = [...new Set(open.map((each) => each.file))];
    out.push(
      "",
      `To answer, add a line for each file under \`## ${HEADING}\` in the pull request's description, with the reason: a moved test names where it went, a removed one names what replaced it, or why nothing needs to. For example:`,
      "",
      "```markdown",
      `## ${HEADING}`,
      "",
      ...files.map((file) => `- \`${file}\`: <why>`),
      "```",
      "",
      "Editing the description runs the check again.",
    );
  }
  if (results.some((each) => each.only)) {
    out.push(
      "",
      "An added `.only` runs one test and skips the rest: take it out. No reason lets it pass.",
    );
  }
  return `${out.join("\n")}\n`;
}

function git(...args) {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
}

function main([base, head]) {
  if (!base || !head) {
    console.error("Usage: PR_BODY=… node scripts/test-guard.mjs <base> <head>");
    process.exit(2);
  }
  const diff = git("diff", "--find-renames", "--unified=0", "--no-color", `${base}...${head}`);
  const mergeBase = git("merge-base", base, head).trim();
  const read = (rev, path) => {
    try {
      return git("show", `${rev === "base" ? mergeBase : head}:${path}`);
    } catch {
      return "";
    }
  };
  const result = verdict(findings(diff, read), process.env.PR_BODY ?? "");
  const text = report(result);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  for (const each of result.results.filter((one) => !one.answered)) {
    const file = each.where ?? each.file;
    console.log(`::error file=${file},line=${each.line}::${each.file}: ${each.what}`);
  }
  process.exit(result.pass ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
