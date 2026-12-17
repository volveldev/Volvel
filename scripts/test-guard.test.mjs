import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import {
  answerLines,
  code,
  findings,
  isTestFile,
  named,
  parseDiff,
  readerLists,
  report,
  verdict,
} from "./test-guard.mjs";

// Each fixture is written one line to a string, so that this file's own diff holds no skip or
// `.only` outside a string (the guard reads one line at a time).
const lines = (...each) => `${each.join("\n")}\n`;

const repos = [];
afterAll(() => {
  for (const dir of repos) rmSync(dir, { recursive: true, force: true });
});

/** The diff the guard reads, made by git from the files before and after (null: no file). */
function diffOf(before, after) {
  const dir = mkdtempSync(join(tmpdir(), "test-guard-"));
  repos.push(dir);
  const git = (...args) =>
    execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd: dir, encoding: "utf8" });
  const write = (files) => {
    for (const [path, text] of Object.entries(files)) {
      rmSync(join(dir, path), { force: true });
      if (text === null) continue;
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "guard@example.com");
  git("config", "user.name", "Guard");
  write(before);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "base");
  write(after);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "head");
  return git("diff", "--find-renames", "--unified=0", "--no-color", "HEAD~1...HEAD");
}

const SPEC = lines(
  'import { expect, test } from "vitest";',
  "",
  'test("adds", () => {',
  "  expect(1 + 1).toBe(2);",
  "  expect(2 + 2).toBe(4);",
  "});",
  "",
  'test("subtracts", () => {',
  "  expect(2 - 1).toBe(1);",
  "});",
);

describe("test files", () => {
  test("are the unit, suite and browser test files", () => {
    for (const path of [
      "apps/console/src/a.test.ts",
      "apps/console/src/A.test.tsx",
      "scripts/a.test.mjs",
      "packages/db/src/upgrade.suite.ts",
      "apps/console/src/GateRoles.suite.tsx",
      "e2e/folders.spec.ts",
      "e2e/deep/phase-28.suite.ts",
    ])
      expect(isTestFile(path)).toBe(true);
    for (const path of ["apps/console/src/a.ts", "spec.ts", "src/a.spec.ts", "e2e/run.mjs"])
      expect(isTestFile(path)).toBe(false);
  });
});

describe("a line's code", () => {
  test("leaves out strings and comments", () => {
    expect(code('expect(a).toBe("expect(b)"); // expect(c)')).toBe('expect(a).toBe(""); ');
    expect(code("  * expect(a)")).toBe("");
    expect(code("a /* expect(b) */ + c")).toBe("a  + c");
    expect(code("x('it\\'s', `t`)")).toBe("x('', ``)");
  });
});

describe("the findings", () => {
  test("none for a test added, or a change that keeps its assertions", () => {
    const after = SPEC.replace("expect(2 - 1).toBe(1);", "expect(3 - 1).toBe(2);");
    expect(findings(diffOf({ "a.test.ts": SPEC }, { "a.test.ts": after }))).toEqual([]);
    expect(findings(diffOf({}, { "a.test.ts": SPEC }))).toEqual([]);
  });

  test("a test file deleted", () => {
    expect(findings(diffOf({ "e2e/a.spec.ts": SPEC }, { "e2e/a.spec.ts": null }))).toEqual([
      { file: "e2e/a.spec.ts", line: 1, what: "test file deleted" },
    ]);
  });

  test("a test file renamed to a name that is not a test file", () => {
    const found = findings(
      diffOf({ "src/a.test.ts": SPEC }, { "src/a.test.ts": null, "src/a.ts": SPEC }),
    );
    expect(found).toEqual([
      { file: "src/a.test.ts", line: 1, what: "renamed to src/a.ts, which is not a test file" },
    ]);
  });

  test("none for a moved test file that keeps its assertions", () => {
    const after = SPEC.replace('test("adds"', 'test("adds two numbers"');
    const diff = diffOf(
      { "src/a.test.ts": SPEC },
      { "src/a.test.ts": null, "src/b/a.test.ts": after },
    );
    expect(parseDiff(diff)[0]).toMatchObject({ from: "src/a.test.ts", to: "src/b/a.test.ts" });
    expect(findings(diff)).toEqual([]);
  });

  test("fewer assertions, net, in a file", () => {
    const after = SPEC.replace("  expect(2 + 2).toBe(4);\n", "");
    expect(findings(diffOf({ "a.test.ts": SPEC }, { "a.test.ts": after }))).toEqual([
      {
        file: "a.test.ts",
        line: 5,
        what: "1 assertion fewer (1 removed, 0 added); line 5 is the first removed, before the change",
      },
    ]);
  });

  test("none for a refactor that adds as many assertions as it removes in one file", () => {
    const after = SPEC.replace(
      "  expect(1 + 1).toBe(2);\n  expect(2 + 2).toBe(4);\n",
      "  for (const [a, b] of [[1, 2], [2, 4]]) {\n    expect(a + a).toBe(b);\n  }\n",
    ).replace("expect(2 - 1).toBe(1);", "expect.soft(2 - 1).toBe(1);\n  assert.ok(true);");
    expect(findings(diffOf({ "a.test.ts": SPEC }, { "a.test.ts": after }))).toEqual([]);
  });

  test("fewer test cases", () => {
    const after = lines(
      'import { expect, test } from "vitest";',
      "",
      'test("adds", () => {',
      "  expect(1 + 1).toBe(2);",
      "  expect(2 + 2).toBe(4);",
      "  expect(2 - 1).toBe(1);",
      "});",
    );
    const found = findings(diffOf({ "a.test.ts": SPEC }, { "a.test.ts": after }));
    expect(found.map((each) => each.what)).toEqual([
      "1 test case fewer (1 removed, 0 added); line 8 is the first removed, before the change",
    ]);
  });

  test("a case's name on the next line, and test.each, are cases", () => {
    const after = lines(
      'import { expect, test } from "vitest";',
      "test(",
      '  "adds",',
      "  () => {",
      "    expect(1 + 1).toBe(2);",
      "    expect(2 + 2).toBe(4);",
      "  },",
      ");",
      'test.each([[2, 1]])("subtracts", (a, b) => {',
      "  expect(a - b).toBe(1);",
      "});",
    );
    expect(findings(diffOf({ "a.test.ts": SPEC }, { "a.test.ts": after }))).toEqual([]);
  });

  test("each kind of skip added, with its line", () => {
    const after = lines(
      'import { expect, test, describe, it } from "vitest";',
      'test.skip("a", () => expect(1).toBe(1));',
      'test.todo("b");',
      'it.fails("c", () => expect(1).toBe(1));',
      'test.fixme("d", () => expect(1).toBe(1));',
      'test.skipIf(process.env.CI)("e", () => expect(1).toBe(1));',
      'it.runIf(false)("f", () => expect(1).toBe(1));',
      'describe.skip("g", () => {});',
      'describe.concurrent.skip("h", () => {});',
      'test("i", () => { test.fail(); expect(1).toBe(1); });',
    );
    const before = lines('import { expect, test, describe, it } from "vitest";');
    const found = findings(diffOf({ "a.test.ts": before }, { "a.test.ts": after }));
    expect(found.map((each) => [each.line, each.what])).toEqual([
      [2, "test.skip added: a test that does not run"],
      [3, "test.todo added: a test that does not run"],
      [4, "it.fails added: a test that does not run"],
      [5, "test.fixme added: a test that does not run"],
      [6, "test.skipIf added: a test that does not run"],
      [7, "it.runIf added: a test that does not run"],
      [8, "describe.skip added: a test that does not run"],
      [9, "describe.concurrent.skip added: a test that does not run"],
      [10, "test.fail added: a test that does not run"],
    ]);
  });

  test("in a new file, only a skip with no condition", () => {
    const after = lines(
      'import { expect, test } from "@playwright/test";',
      'test.skip(!process.env.MAIL, "Set MAIL.");',
      'test.describe.skip("a", () => {});',
      'test("b", async () => {',
      '  test.skip(!tenant, "No tenant.");',
      "  test.skip();",
      "  expect(1).toBe(1);",
      "});",
      'test.skip("c", async () => {});',
      'test.skipIf(!tenant)("d", async () => {});',
    );
    const found = findings(diffOf({}, { "e2e/new.spec.ts": after }));
    expect(found.map((each) => [each.line, each.what])).toEqual([
      [3, "test.describe.skip added: a test that does not run"],
      [6, "test.skip added: a test that does not run"],
      [9, "test.skip added: a test that does not run"],
    ]);
    const before = lines('import { expect, test } from "@playwright/test";', "");
    const changed = findings(diffOf({ "e2e/a.spec.ts": before }, { "e2e/a.spec.ts": after }));
    expect(changed).toHaveLength(6);
  });

  test("a skip that is not on test, it or describe, or is in a string, is not one", () => {
    const after = lines(
      'import { expect, test } from "vitest";',
      'test("a", () => {',
      "  expect(listed.only).toBeUndefined();",
      "  queue.fail(id);",
      '  expect(note("test.skip(")).toBe(1);',
      "});",
    );
    expect(findings(diffOf({}, { "a.test.ts": after }))).toEqual([]);
  });

  test("an added .only", () => {
    const after = SPEC.replace('test("adds"', 'test.only("adds"').replace(
      'test("subtracts"',
      'describe.only("x", () => {}); test("subtracts"',
    );
    const found = findings(diffOf({ "e2e/a.spec.ts": SPEC }, { "e2e/a.spec.ts": after }));
    expect(found.filter((each) => each.only).map((each) => [each.line, each.what])).toEqual([
      [3, "test.only added: only this test would run. Take it out; a reason does not let it pass"],
      [
        8,
        "describe.only added: only this test would run. Take it out; a reason does not let it pass",
      ],
    ]);
  });

  test("a Vitest config that changes include or exclude", () => {
    const before = lines("export default {", '  test: { include: ["src/**/*.test.ts"] },', "};");
    const after = lines(
      "export default {",
      '  test: { include: ["src/**/*.test.ts"], exclude: ["src/slow/**"] },',
      "};",
    );
    const found = findings(diffOf({ "vitest.config.ts": before }, { "vitest.config.ts": after }));
    expect(found.map((each) => [each.file, each.line, each.what])).toEqual([
      ["vitest.config.ts", 2, "include removed: may change which unit tests run"],
      ["vitest.config.ts", 2, "include added: may change which unit tests run"],
      ["vitest.config.ts", 2, "exclude added: may change which unit tests run"],
    ]);
  });

  test("a Playwright config that changes testIgnore or grep", () => {
    const before = lines("export default {", '  testDir: ".",', "};");
    const after = lines("export default {", '  testDir: ".",', "  grepInvert: /@slow/,", "};");
    const found = findings(
      diffOf({ "e2e/playwright.config.ts": before }, { "e2e/playwright.config.ts": after }),
    );
    expect(found.map((each) => [each.line, each.what])).toEqual([
      [3, "grepInvert added: may change which browser tests run"],
    ]);
  });

  test("passWithNoTests added to a script or a workflow", () => {
    const before = lines("{", '  "scripts": { "test": "vitest run" }', "}");
    const after = lines("{", '  "scripts": { "test": "vitest run --passWithNoTests" }', "}");
    const found = findings(
      diffOf({ "packages/x/package.json": before }, { "packages/x/package.json": after }),
    );
    expect(found).toEqual([
      {
        file: "packages/x/package.json",
        line: 2,
        what: "passWithNoTests added: a run that finds no tests passes",
      },
    ]);
  });

  const READERS = lines(
    "/** Readers. */",
    "export const ALWAYS = [",
    "  // They scan the source.",
    '  "apps/a/src/one.test.ts",',
    '  "apps/a/src/two.test.ts",',
    '  "scripts/three.test.mjs",',
    "];",
    "",
    "export const WHEN = {",
    '  "apps/a/src/four.test.ts": ["apps/"],',
    '  "apps/a/src/five.test.ts": [',
    '    "examples/",',
    "  ],",
    "};",
    "",
    "export const NOT_READERS = {",
    '  "apps/a/src/six.test.ts": "Why.",',
    "};",
  );

  test("reads the lists of source-readers.mjs", () => {
    expect(readerLists(READERS)).toEqual({
      always: [
        { path: "apps/a/src/one.test.ts", line: 4 },
        { path: "apps/a/src/two.test.ts", line: 5 },
        { path: "scripts/three.test.mjs", line: 6 },
      ],
      when: [
        { path: "apps/a/src/four.test.ts", line: 10 },
        { path: "apps/a/src/five.test.ts", line: 11 },
      ],
    });
  });

  test("a test taken off ALWAYS or WHEN, or moved from ALWAYS to WHEN", () => {
    const after = READERS.replace('  "apps/a/src/one.test.ts",\n', "")
      .replace('  "apps/a/src/two.test.ts",\n', "")
      .replace(
        '  "apps/a/src/four.test.ts": ["apps/"],\n',
        '  "apps/a/src/two.test.ts": ["apps/"],\n',
      )
      .replace('  "apps/a/src/six.test.ts"', '  "apps/a/src/four.test.ts"');
    const files = { base: READERS, head: after };
    const diff = diffOf(
      { "scripts/source-readers.mjs": READERS },
      { "scripts/source-readers.mjs": after },
    );
    const found = findings(diff, (rev) => files[rev]);
    expect(found.map((each) => [each.file, each.line, each.where, each.what])).toEqual([
      [
        "apps/a/src/one.test.ts",
        4,
        "scripts/source-readers.mjs",
        "taken off ALWAYS in scripts/source-readers.mjs: the fast lane no longer runs it",
      ],
      [
        "apps/a/src/two.test.ts",
        5,
        "scripts/source-readers.mjs",
        "moved from ALWAYS to WHEN in scripts/source-readers.mjs: the fast lane runs it less often",
      ],
      [
        "apps/a/src/four.test.ts",
        10,
        "scripts/source-readers.mjs",
        "taken off WHEN in scripts/source-readers.mjs: the fast lane no longer runs it",
      ],
    ]);
  });

  test("a test added to a list, or an entry added to the quarantine, is not one", () => {
    const after = READERS.replace("];", '  "scripts/seven.test.mjs",\n];');
    const files = { base: READERS, head: after };
    const diff = diffOf(
      { "scripts/source-readers.mjs": READERS, ".github/quarantine.json": '{ "tests": [] }\n' },
      {
        "scripts/source-readers.mjs": after,
        ".github/quarantine.json": '{ "tests": [{ "file": "e2e/a.spec.ts" }] }\n',
      },
    );
    expect(findings(diff, (rev) => files[rev])).toEqual([]);
  });
});

describe("the answer in the description", () => {
  const BODY = [
    "## What it does",
    "",
    "Moves `e2e/a.spec.ts` somewhere.",
    "",
    "## Tests removed or weakened",
    "",
    "<!-- Name each file the check lists, with why. -->",
    "- `e2e/a.spec.ts`: moved to `e2e/b.spec.ts`, with every assertion.",
    "- `src/c.test.ts`",
    "- `src/d.test.ts`: gone",
    "",
    "## Checks",
    "- `src/e.test.ts`: written under the wrong heading.",
  ].join("\r\n");

  test("is read from its section only, without comments", () => {
    expect(answerLines(BODY)).toEqual([
      "- `e2e/a.spec.ts`: moved to `e2e/b.spec.ts`, with every assertion.",
      "- `src/c.test.ts`",
      "- `src/d.test.ts`: gone",
    ]);
    expect(answerLines("## What it does\n\nNothing.")).toEqual([]);
    expect(answerLines(null)).toEqual([]);
    const nested = "## Tests removed or weakened\n<!<!-- a -->-- b -->\n- kept\n<!-- open";
    expect(answerLines(nested)).toEqual(["<!-- b -->", "- kept"]);
  });

  test("names a file with a reason of at least three words", () => {
    const answers = answerLines(BODY);
    expect(named("e2e/a.spec.ts", answers)).toBe(true);
    expect(named("src/c.test.ts", answers)).toBe(false);
    expect(named("src/d.test.ts", answers)).toBe(false);
    expect(named("src/e.test.ts", answers)).toBe(false);
  });

  test("passes when each finding is named, and never with a .only", () => {
    const deleted = { file: "e2e/a.spec.ts", line: 1, what: "test file deleted" };
    const skipped = { file: "src/c.test.ts", line: 4, what: "test.skip added" };
    expect(verdict([deleted], BODY).pass).toBe(true);
    expect(verdict([deleted, skipped], BODY).pass).toBe(false);
    expect(verdict([{ ...deleted, only: true }], BODY).pass).toBe(false);
    expect(verdict([], "").pass).toBe(true);
  });

  test("the report says what to do", () => {
    const skipped = {
      file: "src/c.test.ts",
      line: 4,
      what: "test.skip added: a test that does not run",
    };
    const text = report(verdict([skipped], ""));
    expect(text).toContain("1 finding to answer");
    expect(text).toContain("- not named: `src/c.test.ts:4` test.skip added");
    expect(text).toContain("## Tests removed or weakened\n\n- `src/c.test.ts`: <why>");
    expect(report(verdict([], ""))).toBe("**Tests kept**: no test removed or weakened.\n");
  });
});
