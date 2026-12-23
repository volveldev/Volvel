import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import {
  changeOf,
  compare,
  HEADING,
  helpersOf,
  LABEL,
  REASONS,
  reasonIn,
  report,
  runBoth,
  runnersOf,
  verdict,
} from "./fix-test.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const lines = (...each) => `${each.join("\n")}\n`;

const repos = [];
afterAll(() => {
  for (const dir of repos) rmSync(dir, { recursive: true, force: true });
});

/** A repository with a commit before the fix and the fix, and this repository's Vitest. */
function repository(before, fix) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "fix-test-repo-")));
  repos.push(dir);
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  const commit = (files, message) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", message);
    return git("rev-parse", "HEAD").trim();
  };
  git("init", "-q", "-b", "main");
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  const base = commit(
    {
      ".gitignore": "node_modules\n",
      "vitest.config.mjs": 'export default { test: { include: ["scripts/**/*.test.mjs"] } };\n',
      ...before,
    },
    "before",
  );
  return { dir, git, base, head: commit(fix, "fix: add") };
}

const BUG = "export const add = (a, b) => a - b;\n";
const FIXED = "export const add = (a, b) => a + b;\n";
const oneTest = (name, expected, from = "./add.mjs") =>
  lines(
    'import { expect, test } from "vitest";',
    `import { add } from "${from}";`,
    `test("${name}", () => {`,
    `  ${expected};`,
    "});",
  );
const RIGHT = "expect(add(2, 2)).toBe(4)";
/** Where there is no process namespace to run them in: not Linux, or already in one (isolate.mjs). */
const none = process.platform !== "linux" || Boolean(process.env.ISOLATED);
const how = { builds: () => [], stdio: "ignore" };

describe.skipIf(none)("a helper of the tests", () => {
  /** A test that asks through a helper beside it. */
  const asks = (helper, name) =>
    lines(
      'import { expect, test } from "vitest";',
      `import { sum } from "./${helper}";`,
      `test("${name}", () => expect(sum(2, 2)).toBe(4));`,
    );
  const sum = 'export { add as sum } from "./add.mjs";\n';
  const kindsOf = ({ dir, base, head }) =>
    Object.fromEntries(runBoth(dir, base, head, how).map((one) => [one.test, one.kind]));

  test("that the fix adds is there before it too, with one that it needs", () => {
    const made = repository(
      { "scripts/add.mjs": BUG },
      {
        "scripts/add.mjs": FIXED,
        "scripts/testing-sums.ts": 'export { sum } from "./testing-more.ts";\n',
        "scripts/testing-more.ts": sum,
        "scripts/add.test.mjs": asks("testing-sums.ts", "adds by a helper"),
      },
    );
    expect(kindsOf(made)).toEqual({ "adds by a helper": "failed-then-passed" });
    expect(made.git("status", "--porcelain")).toBe("");
  });

  test("that was there stays as it was, and a file that is no helper is not taken", () => {
    const made = repository(
      { "scripts/add.mjs": BUG, "scripts/testing-sums.ts": 'export const other = "x";\n' },
      {
        "scripts/add.mjs": FIXED,
        "scripts/testing-sums.ts": sum,
        "scripts/sums.ts": sum,
        "scripts/changed.test.mjs": asks("testing-sums.ts", "adds by a changed helper"),
        "scripts/other.test.mjs": asks("sums.ts", "adds by a new file"),
      },
    );
    const kinds = kindsOf(made);
    expect(kinds["adds by a new file"]).toBe("not-on-base");
    expect(changeOf(made.dir, made.base, made.head).new).not.toContain("scripts/testing-sums.ts");
  });

  test("that needs a file of the fix leaves its test as one that did not run before it", () => {
    const made = repository(
      { "scripts/add.mjs": BUG },
      {
        "scripts/add.mjs": FIXED,
        "scripts/new.mjs": 'export { add } from "./add.mjs";\n',
        "scripts/testing-sums.ts": 'export { add as sum } from "./new.mjs";\n',
        "scripts/add.test.mjs": asks("testing-sums.ts", "adds by a helper"),
      },
    );
    const tests = runBoth(made.dir, made.base, made.head, how);
    expect(tests).toMatchObject([{ test: "adds by a helper", kind: "not-on-base" }]);
    expect(verdict(tests, {})).toMatchObject({ pass: false });
  });
});

test("only a new helper that a taken test imports, and nothing but tests, is taken", () => {
  const { dir, base, head } = repository(
    { "a/testing-old.ts": "export const old = 1;\n" },
    {
      "a/testing-old.ts": "export const old = 2;\n",
      "a/testing-used.ts": "export const used = 1;\n",
      "a/testing-alone.ts": "export const alone = 1;\n",
      "a/testing-shipped.ts": "export const shipped = 1;\n",
      "a/index.ts": 'export { shipped } from "./testing-shipped.js";\n',
      "b/testing-used.ts": "export const used = 1;\n",
      "a/a.test.ts": lines(
        'import { old } from "./testing-old.js";',
        'import { used } from "./testing-used.js";',
        'import { shipped } from "./testing-shipped.js";',
      ),
    },
  );
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  const change = changeOf(dir, base, head);
  expect(helpersOf(git, head, change.new, change.files)).toEqual(["a/testing-used.ts"]);
});

describe.skipIf(none)("the fix's tests run on the fix and before it", () => {
  const { dir, git, base, head } = repository(
    {
      "scripts/add.mjs": BUG,
      "scripts/old.test.mjs": oneTest("adds nothing", "expect(add(0, 0)).toBe(0)"),
      "scripts/parts.suite.ts": "export const suite = () => {};\n",
      "scripts/parts-1.test.mjs": 'import { suite } from "./parts.suite.ts";\nsuite();\n',
    },
    {
      "scripts/add.mjs": FIXED,
      "scripts/new.mjs": 'export { add } from "./add.mjs";\n',
      // A test added to a file that was there.
      "scripts/old.test.mjs": `${oneTest("adds nothing", "expect(add(0, 0)).toBe(0)")}test("adds two", () => {\n  ${RIGHT};\n});\n`,
      "scripts/both.test.mjs": oneTest("adds zero", "expect(add(2, 0)).toBe(2)"),
      "scripts/import.test.mjs": oneTest("adds by the new file", RIGHT, "./new.mjs"),
      "scripts/parts.suite.ts": lines(
        'import { expect, test } from "vitest";',
        'import { add } from "./add.mjs";',
        "export const suite = () => {",
        `  test("adds in a suite", () => ${RIGHT});`,
        "};",
      ),
    },
  );

  test("each is reported by what it did, and the repository is put back", () => {
    const tests = runBoth(dir, base, head, how);
    const kinds = Object.fromEntries(tests.map((one) => [one.test, one.kind]));
    expect(kinds).toEqual({
      "adds nothing": "passed-both",
      "adds two": "failed-then-passed",
      "adds zero": "passed-both",
      "adds by the new file": "not-on-base",
      "adds in a suite": "failed-then-passed",
    });
    expect(git("rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    expect(git("status", "--porcelain")).toBe("");

    const said = report(tests, verdict(tests, {}));
    expect(said).toMatch(/^\*\*Fix has a failing test\*\*: yes\./);
    expect(said).toMatch(
      /Failed before the fix[\s\S]*`scripts\/old\.test\.mjs` > adds two: .*expected \+?0 to be 4/,
    );
    // The new test that passes on both is named; the one that was there is only counted.
    expect(said).toMatch(/do not test the bug:\n\n- `scripts\/both\.test\.mjs` > adds zero\n/);
    expect(said).toContain("1 other tests in the same files pass on both.");
  });

  test("a repository with changes is refused", () => {
    writeFileSync(join(dir, "scripts/note.txt"), "mine");
    expect(() => runBoth(dir, base, head, how)).toThrow(/worktree of its own/);
    rmSync(join(dir, "scripts/note.txt"));
  });

  test("a changed suite runs by the test files that import it", () => {
    expect(runnersOf(git, head, ["scripts/parts.suite.ts"])).toEqual(["scripts/parts-1.test.mjs"]);
  });

  test("the command says what the run needs", () => {
    const script = join(ROOT, "scripts/fix-test.mjs");
    const said = execFileSync("node", [script, "plan", base, head], { cwd: dir, encoding: "utf8" });
    expect(said).toBe(`base=${base}\ntests=true\nengines=false\n`);
  });
});

test.skipIf(none)("a test that passes before the fix fails the check, and is named", () => {
  const { dir, base, head } = repository(
    { "scripts/add.mjs": BUG },
    {
      "scripts/add.mjs": FIXED,
      "scripts/add.test.mjs": oneTest("adds zero", "expect(add(2, 0)).toBe(2)"),
    },
  );
  const tests = runBoth(dir, base, head, how);
  const result = verdict(tests, {});
  expect(result.pass).toBe(false);
  expect(report(tests, result)).toMatch(
    /: no\. No test of the fix failed before it\.[\s\S]*do not test the bug:\n\n- `scripts\/add\.test\.mjs` > adds zero/,
  );
});

test.skipIf(none)(
  "a test that ends every process it can reach before the fix ends only its own run",
  () => {
    // Nothing is signalled unless the test is in another process namespace than this one.
    const sweep = (signal) =>
      lines(
        'import { readlinkSync } from "node:fs";',
        "export const sweep = () => {",
        '  const here = readlinkSync("/proc/self/ns/pid");',
        `  if (!here || here === "${readlinkSync("/proc/self/ns/pid")}") throw new Error("not isolated");`,
        `  ${signal}`,
        "};",
      );
    const { dir, git, base, head } = repository(
      { "scripts/add.mjs": BUG, "scripts/sweep.mjs": sweep('process.kill(-1, "SIGKILL");') },
      {
        "scripts/add.mjs": FIXED,
        "scripts/sweep.mjs": sweep("return 0;"),
        "scripts/add.test.mjs": oneTest("adds two", RIGHT),
        "scripts/sweep.test.mjs": lines(
          'import { expect, test } from "vitest";',
          'import { sweep } from "./sweep.mjs";',
          'test("sweeps", () => expect(sweep()).toBe(0));',
        ),
      },
    );
    const tests = runBoth(dir, base, head, how);
    expect(tests).toMatchObject([
      { test: "adds two", kind: "failed-then-passed" },
      {
        test: "sweeps",
        kind: "not-on-base",
        why: expect.stringMatching(/its run ended, or took too long/),
      },
    ]);
    expect(git("status", "--porcelain")).toBe("");
  },
);

test.skipIf(none)(
  "a test that never ends before the fix is stopped, and the others are reported",
  () => {
    const { dir, base, head } = repository(
      { "scripts/add.mjs": BUG, "scripts/slow.mjs": "export const read = () => { for (;;); };\n" },
      {
        "scripts/add.mjs": FIXED,
        "scripts/slow.mjs": "export const read = () => 0;\n",
        "scripts/add.test.mjs": oneTest("adds two", RIGHT),
        "scripts/slow.test.mjs": lines(
          'import { expect, test } from "vitest";',
          'import { read } from "./slow.mjs";',
          'test("is read", () => expect(read()).toBe(0));',
        ),
      },
    );
    const limits = { all: 5, one: 5, alone: 20 };
    expect(runBoth(dir, base, head, { ...how, limits })).toMatchObject([
      { test: "adds two", kind: "failed-then-passed" },
      { test: "is read", kind: "not-on-base", why: expect.stringMatching(/took too long/) },
    ]);
  },
);

test.skipIf(none)(
  "a test that fails on the fix fails the check, whatever the description says",
  () => {
    const { dir, base, head } = repository(
      { "scripts/add.mjs": BUG },
      { "scripts/add.test.mjs": oneTest("adds two", RIGHT) },
    );
    const tests = runBoth(dir, base, head, how);
    expect(tests).toMatchObject([{ test: "adds two", kind: "failed-on-head" }]);
    expect(verdict(tests, { labels: [LABEL] })).toMatchObject({ pass: false });
  },
);

test("only unit tests and their suites are the fix's tests", () => {
  const { dir, base, head } = repository(
    { "scripts/gone.test.mjs": "" },
    {
      "apps/a/src/a.test.tsx": "a\n",
      "e2e/a.spec.ts": "a\n",
      "e2e/a.suite.ts": "a\n",
      "a.ts": "a\n",
    },
  );
  expect(changeOf(dir, base, head)).toMatchObject({
    base,
    files: ["apps/a/src/a.test.tsx"],
    added: { "apps/a/src/a.test.tsx": [1] },
  });
});

test("a file that did not load before the fix is named once", () => {
  const passed = { status: "passed", line: 1, why: "" };
  const head = { "a.test.ts": { tests: { a: passed, b: passed }, message: "" } };
  const base = { "a.test.ts": { tests: {}, message: "Cannot find module './new.js'" } };
  const tests = compare(["a.test.ts"], head, base, {});
  expect(tests.map(({ kind }) => kind)).toEqual(["not-on-base", "not-on-base"]);
  expect(report(tests, verdict(tests, {}))).toContain(
    "- `a.test.ts` > 2 tests: Cannot find module './new.js'\n",
  );
});

test("a file that ran no test fails, and a quarantined test's failure does not", () => {
  const ran = (status) => ({
    "a.test.ts": { tests: { a: { status, line: 1, why: "" } }, message: "" },
  });
  expect(compare(["a.test.ts"], {}, {}, {})).toMatchObject([
    { test: null, kind: "failed-on-head" },
  ]);
  expect(compare(["a.test.ts"], ran("failed"), ran("failed"), {}, () => true)).toMatchObject([
    { kind: "skipped" },
  ]);
});

describe("a fix with no failing test gives a reason", () => {
  const about = { changed: ["apps/a/src/a.ts"], exists: (path) => path === "e2e/a.spec.ts" };
  const body = (...said) =>
    lines("## What it does", "", "A fix.", "", `## ${HEADING}`, "", ...said, "", "## Polish gate");

  test.each([
    [
      "CI or build configuration",
      { changed: [".github/workflows/ci.yml", "packages/db/package.json"] },
    ],
    ["- Documentation or copy only: the page about flows", {}],
    ["**Browser spec**: `e2e/a.spec.ts`", {}],
    ["Service CI does not run: Snowflake, read by hand on a trial account", {}],
  ])("%s", (line, more) => {
    expect(verdict([], { body: body(line), ...about, ...more })).toMatchObject({ pass: true });
  });

  test.each([
    ["CI or build configuration", /`apps\/a\/src\/a\.ts` is not configuration/],
    ["Browser spec: the folders one", /names no spec/],
    ["Browser spec: e2e/gone.spec.ts", /there is no `e2e\/gone\.spec\.ts`/],
    ["Service CI does not run: Snowflake", /what was run instead/],
    ["It was hard to test", /none of the ones below/],
  ])("%s is not one", (line, why) => {
    const result = verdict([], { body: body(line), ...about });
    expect(result).toMatchObject({ pass: false, why: expect.stringMatching(why) });
    expect(report([], result)).toContain(LABEL);
  });

  test("the label is enough, and an empty section is not", () => {
    expect(verdict([], { body: "", labels: [LABEL], ...about })).toMatchObject({ pass: true });
    expect(verdict([], { body: body("<!-- - Browser spec: e2e/a.spec.ts -->"), ...about })).toEqual(
      {
        pass: false,
        why: "the fix has no unit test",
        ask: true,
      },
    );
  });

  test("the pull request template has the section, empty, and names each reason and the label", () => {
    const template = readFileSync(join(ROOT, ".github/PULL_REQUEST_TEMPLATE.md"), "utf8");
    expect(template).toContain(`\n## ${HEADING}\n`);
    expect(reasonIn(template, about)).toBeUndefined();
    for (const { words } of REASONS) expect(template).toContain(`- ${words}:`);
    expect(template).toContain(`\`${LABEL}\``);
  });
});

test("the bug report asks what a reproduction needs, after where to report a vulnerability", () => {
  const form = readFileSync(join(ROOT, ".github/ISSUE_TEMPLATE/bug_report.yml"), "utf8");
  const [, first, ...fields] = form.split(/^ {2}- type: /m);
  expect(first).toMatch(
    /^markdown[\s\S]*private report\]\(\.\.\/\.\.\/security\/advisories\/new\)/,
  );
  const required = Object.fromEntries(
    fields.map((field) => [
      /^ {4}id: (\w+)$/m.exec(field)?.[1],
      /^ {6}required: true$/m.test(field),
    ]),
  );
  expect(required).toEqual({
    version: true,
    deployment: true,
    steps: true,
    expected: true,
    actual: true,
    frequency: true,
    seen: false,
    logs: false,
    test: false,
    browser: false,
  });
  expect(form).toMatch(/- Every time\n\s+- Sometimes\n\s+- Once so far\n/);
});
