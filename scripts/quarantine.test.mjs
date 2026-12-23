import { describe, expect, test, vi } from "vitest";
import RetryReport from "../e2e/retry-report.ts";
import { flakeSummary, flakesOf, testsFailedIn } from "./flake-report.mjs";
import {
  CATEGORIES,
  judgeVitest,
  kindOfChange,
  loadQuarantine,
  MAX_DAYS,
  problemsOf,
  quarantined,
  quarantineSummary,
  ROOT,
  removalProblems,
  takenOff,
} from "./quarantine.mjs";

const entry = (more = {}) => ({
  runner: "vitest",
  file: "scripts/quarantine.mjs",
  test: "a suite > a test",
  issue: 275,
  category: "async-wait",
  since: "2026-12-01",
  flaked: "https://github.com/volveldev/volvel/actions/runs/46701203442",
  ...more,
});
const open = async () => "OPEN";

describe("the list is checked", () => {
  test("an entry with an open issue, in time, with the run it flaked in, passes", async () => {
    expect(await problemsOf([entry()], { today: "2026-12-15", issueState: open })).toEqual([]);
  });

  test(`an entry older than ${MAX_DAYS} days fails, and names its issue`, async () => {
    const problems = await problemsOf([entry()], { today: "2026-12-16", issueState: open });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/more than 14 days: fix it \(#275\), and take it off with the fix/);
  });

  test.each(Object.keys(CATEGORIES))("an entry with the category %s passes", async (category) => {
    expect(
      await problemsOf([entry({ category })], { today: "2026-12-04", issueState: open }),
    ).toEqual([]);
  });

  test.each([undefined, "slow", "toString"])(
    "an entry with the category %s fails, and the categories are named",
    async (category) => {
      expect(
        await problemsOf([entry({ category })], { today: "2026-12-02", issueState: open }),
      ).toEqual([expect.stringMatching(/what kind of flake .*async-wait, time, order/)]);
    },
  );

  test("an entry whose category is still unknown after 3 days fails", async () => {
    const problems = await problemsOf([entry({ category: "unknown" })], {
      today: "2026-12-05",
      issueState: open,
    });
    expect(problems).toEqual([
      expect.stringMatching(/"unknown" since 2026-12-01, more than 3 days/),
    ]);
  });

  test("an entry whose issue is closed, or not there, fails", async () => {
    expect(
      await problemsOf([entry()], { today: "2026-12-02", issueState: async () => "CLOSED" }),
    ).toEqual([expect.stringMatching(/#275, which is closed/)]);
    expect(
      await problemsOf([entry()], { today: "2026-12-02", issueState: async () => null }),
    ).toEqual([expect.stringMatching(/#275, which is not there/)]);
  });

  test("an entry with no issue, no day, no run it flaked in, or a file that is not there fails", async () => {
    const problems = await problemsOf(
      [entry({ issue: undefined, since: "soon", flaked: "yesterday", file: "nowhere.test.ts" })],
      { today: "2026-12-02", issueState: open },
    );
    expect(problems).toEqual([
      expect.stringMatching(/names a file that is not there/),
      expect.stringMatching(/does not link the run where it failed/),
      expect.stringMatching(/since when/),
      expect.stringMatching(/names no issue/),
    ]);
  });

  test("an entry from a day still to come, of no known runner, or twice on the list fails", async () => {
    const problems = await problemsOf(
      [entry({ since: "2026-12-09" }), entry({ since: "2026-12-09" }), entry({ runner: "jest" })],
      { today: "2026-12-02", issueState: open },
    );
    expect(problems).toEqual([
      expect.stringMatching(/Entry 1 .* a day still to come/),
      expect.stringMatching(/Entry 2 .* twice/),
      expect.stringMatching(/Entry 2 .* a day still to come/),
      expect.stringMatching(/Entry 3 .* no runner/),
    ]);
  });

  test("the repository's own list loads, and each entry names a test of a known runner", () => {
    for (const one of loadQuarantine()) {
      expect(["vitest", "playwright"]).toContain(one.runner);
      expect(one.test.length).toBeGreaterThan(0);
    }
  });
});

describe("an entry comes off with a fix", () => {
  /** The diff of one file: its removed and its added lines. */
  const diff = (file, removed, added) =>
    [
      `diff --git a/${file} b/${file}`,
      `--- a/${file}`,
      `+++ b/${file}`,
      "@@ -1 +1 @@",
      ...removed.map((line) => `-${line}`),
      ...added.map((line) => `+${line}`),
    ].join("\n");
  const spec = "e2e/a.spec.ts";
  const list = diff(".github/quarantine.json", ['  "tests": [{}]'], ['  "tests": []']);

  test("the entries taken off are found; one whose test was renamed is still there", () => {
    const [one, two] = [entry(), entry({ test: "another" })];
    expect(takenOff([one, two], [one])).toEqual([two]);
    expect(takenOff([one], [entry({ test: "a new name" })])).toEqual([]);
    expect(takenOff([one, two], [entry({ test: "a new name" })])).toEqual([two]);
    expect(takenOff([one], [entry({ test: "new", issue: 9 })])).toEqual([one]);
    expect(takenOff([one, two], [two])).toEqual([one]);
  });

  test.each([
    [
      "a retry count",
      "e2e/playwright.config.ts",
      ["  retries: process.env.CI ? 1 : 0,"],
      ["  retries: 3,"],
    ],
    ["a timeout", spec, ["  timeout: 5_000,"], ["  timeout: 60_000,"]],
    [
      "a timeout and why",
      spec,
      ["await go({ timeout: 5 }); // quick"],
      ["// slow on CI", "await go({ timeout: 50 });"],
    ],
    [
      "a new option",
      spec,
      ["await expect(row).toBeVisible();"],
      ["await expect(row).toBeVisible({ timeout: 9_000 });"],
    ],
    [
      "options over lines",
      spec,
      ["await go(a, b);"],
      ["await go(a, b, {", "  timeout: 9_000,", "  retry: 2,", "});"],
    ],
    ["Vitest's last argument", "a.test.ts", ["});"], ["}, 60_000);"]],
    ["a named timeout", spec, ["const LOAD_TIMEOUT = 5_000;"], ["const LOAD_TIMEOUT = 30 * 1000;"]],
    ["test.setTimeout and test.slow", spec, [], ["  test.setTimeout(90_000);", "  test.slow();"]],
    ["a wait for a time", spec, [], ["  await page.waitForTimeout(500);"]],
    ["a sleep", spec, [], ["  await new Promise((r) => setTimeout(r, 500));"]],
    ["a skip", spec, ['test("a", async () => {'], ['test.skip("a", async () => {']],
    ["a skip on a condition", spec, [], ['  test.skip(!!process.env.CI, "flaky");']],
    ["skipIf", "a.test.ts", ['test("a", () => {'], ['test.skipIf(process.env.CI)("a", () => {']],
    ["a flag in a workflow", ".github/workflows/ci.yml", ["run: go"], ["run: go --retries=2"]],
  ])("a change to only %s is refused, and names the entry", async (_, file, removed, added) => {
    const kind = kindOfChange(`${list}\n${diff(file, removed, added)}`);
    expect(kind).toBe("retries");
    expect(await removalProblems([entry()], kind, open)).toEqual([
      expect.stringMatching(/"a suite > a test" .*#275.* A retry is not a fix/),
    ]);
  });

  test.each([
    [
      "the test waits for a condition",
      spec,
      ["await page.waitForTimeout(500);"],
      ["await expect(row).toBeVisible();"],
    ],
    ["only a string differs", spec, ['await go("a");'], ['await go("b");']],
    ["the code it tests", "apps/a/src/a.ts", ["  retry(1);"], ["  await retry(1);"]],
    ["a private field", "apps/a/src/a.ts", [], ["  #open = new Set();"]],
    ["a timeout beside a fix", spec, ["  timeout: 5,"], ["  timeout: 50,", "  await ready();"]],
  ])("a change is a fix to review when %s", async (_, file, removed, added) => {
    const kind = kindOfChange(`${list}\n${diff(file, removed, added)}`);
    expect(kind).toBe("code");
    expect(await removalProblems([entry()], kind, open)).toEqual([]);
  });

  test("a change to the list and the docs alone is refused, unless the issue is closed", async () => {
    const kind = kindOfChange(`${list}\n${diff("CONTRIBUTING.md", ["a"], ["b"])}`);
    expect(kind).toBe("nothing");
    expect(await removalProblems([entry()], kind, open)).toEqual([
      expect.stringMatching(/neither the test nor the code it tests changes/),
    ]);
    expect(await removalProblems([entry()], kind, async () => "CLOSED")).toEqual([]);
    expect(await removalProblems([entry()], "retries", async () => "CLOSED")).toHaveLength(1);
  });
});

describe("a quarantined test's failure does not fail the run", () => {
  const entries = [entry()];
  const quarantinedFailure = { file: "scripts/quarantine.mjs", test: "a suite > a test" };

  test("a test is matched by its runner, its file from the root, and its names", () => {
    expect(
      quarantined(entries, "vitest", `${ROOT}/scripts/quarantine.mjs`, "a suite > a test"),
    ).toBe(entries[0]);
    expect(quarantined(entries, "playwright", "scripts/quarantine.mjs", "a suite > a test")).toBe(
      undefined,
    );
    expect(quarantined(entries, "vitest", "scripts/quarantine.mjs", "a test")).toBe(undefined);
  });

  test("only quarantined tests failed: the run passes, and the summary says which failed", () => {
    const verdict = judgeVitest(
      {
        failed: [quarantinedFailure],
        quarantinedRan: [{ ...quarantinedFailure, state: "failed" }],
        errors: [],
        unhandled: 0,
      },
      1,
      entries,
    );
    expect(verdict.passes).toBe(true);
    expect(verdict.held).toHaveLength(1);
    expect(quarantineSummary(verdict.ran)).toContain(
      "- **failed**: `scripts/quarantine.mjs` > a suite > a test (#275, async-wait)",
    );
  });

  test("Playwright's report shows the category too, and lets the run pass", () => {
    const report = new RetryReport({
      entries: [entry({ runner: "playwright", file: "e2e/a.spec.ts" })],
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubEnv("GITHUB_STEP_SUMMARY", "");
    try {
      report.onTestEnd(
        {
          titlePath: () => ["", "console", "a.spec.ts", "a suite", "a test"],
          location: { file: `${ROOT}/e2e/a.spec.ts`, line: 1, column: 1 },
          outcome: () => "unexpected",
        },
        { status: "failed", retry: 1 },
      );
      expect(report.onEnd({ status: "failed" })).toEqual({ status: "passed" });
      expect(log.mock.calls.flat().join("\n")).toContain(
        "- **failed**: `e2e/a.spec.ts` > a suite > a test (#275, async-wait)",
      );
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  test("a quarantined test that passed is in the summary too", () => {
    const verdict = judgeVitest(
      {
        failed: [],
        quarantinedRan: [{ ...quarantinedFailure, state: "passed" }],
        errors: [],
        unhandled: 0,
      },
      0,
      entries,
    );
    expect(verdict.passes).toBe(true);
    expect(quarantineSummary(verdict.ran)).toContain("- passed: `scripts/quarantine.mjs`");
  });

  test("a failure of a test not on the list fails the run, beside one that is", () => {
    const verdict = judgeVitest(
      {
        failed: [quarantinedFailure, { file: "scripts/quarantine.mjs", test: "another" }],
        quarantinedRan: [],
        errors: [],
        unhandled: 0,
      },
      1,
      entries,
    );
    expect(verdict.passes).toBe(false);
    expect(verdict.counted).toEqual([{ file: "scripts/quarantine.mjs", test: "another" }]);
  });

  test("an error outside a test, an unhandled error, or no results at all is never set aside", () => {
    const base = { failed: [quarantinedFailure], quarantinedRan: [], errors: [], unhandled: 0 };
    expect(judgeVitest({ ...base, errors: ["a hook failed"] }, 1, entries).passes).toBe(false);
    expect(judgeVitest({ ...base, unhandled: 1 }, 1, entries).passes).toBe(false);
    expect(judgeVitest(undefined, 1, entries).passes).toBe(false);
    // Failed with nothing to show for it: the run fails.
    expect(judgeVitest({ ...base, failed: [] }, 1, entries).passes).toBe(false);
  });
});

describe("a rerun that passed what failed is reported as a flake", () => {
  test("the tests a job's log says failed are named, from Vitest and from Playwright", () => {
    const log = [
      "2026-12-01T16:59:40.7192159Z \u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m apps/control-plane/src/flows.test.ts\u001b[2m > \u001b[22mrunning a flow\u001b[2m > \u001b[22ma For each's options apply",
      "2026-12-01T16:59:40.7192159Z \u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m apps/control-plane/src/flows.test.ts\u001b[2m > \u001b[22mrunning a flow\u001b[2m > \u001b[22ma For each's options apply",
      "2026-12-01T17:40:01.0000000Z   1) [fernhill-lead] › e2e/phase-28.spec.ts:1422:1 › POLISH-010: the publish check @fernhill @builder ",
      "2026-12-01T17:40:01.0000000Z  ✓  12 [fernhill] › e2e/phase-22.spec.ts:222:1 › passes (1s)",
    ].join("\n");
    expect(testsFailedIn(log)).toEqual([
      "apps/control-plane/src/flows.test.ts > running a flow > a For each's options apply",
      "e2e/phase-28.spec.ts > POLISH-010: the publish check @fernhill @builder",
    ]);
  });

  test("a job that failed on an earlier attempt and passed on this one is a flake; one that failed again is not", () => {
    const flakes = flakesOf(
      [
        [
          { id: 1, name: "Unit tests (shard 1 of 4)", conclusion: "failure" },
          { id: 2, name: "Browser (c)", conclusion: "failure" },
          { id: 3, name: "Browser (a)", conclusion: "success" },
        ],
      ],
      [
        { id: 4, name: "Unit tests (shard 1 of 4)", conclusion: "success" },
        { id: 5, name: "Browser (c)", conclusion: "failure" },
        { id: 3, name: "Browser (a)", conclusion: "success" },
      ],
    );
    expect(flakes).toEqual([{ name: "Unit tests (shard 1 of 4)", attempt: 1, id: 1 }]);
    const text = flakeSummary([{ ...flakes[0], tests: ["a.test.ts > b"] }]);
    expect(text).toContain("### Passed on a rerun");
    expect(text).toContain(
      "**Unit tests (shard 1 of 4)** failed on attempt 1 and passed on this one:\n  - a.test.ts > b",
    );
    expect(flakeSummary([])).toBe("");
  });

  test("a test on the list shows its category; for one that is not, the category is asked for", () => {
    const entries = [entry({ file: "e2e/a.spec.ts" })];
    const listed = {
      name: "Browser (a)",
      attempt: 1,
      tests: ["e2e/a.spec.ts > a suite › a test ────"],
    };
    const known = flakeSummary([listed], entries);
    expect(known).toContain("(quarantined, #275, async-wait)");
    expect(known).not.toContain("`category`");
    const both = flakeSummary([{ ...listed, tests: [...listed.tests, "b.test.ts > b"] }], entries);
    expect(both).toContain("in its `category`: `async-wait`, `time`");
    expect(both).toContain("\n  - b.test.ts > b\n");
  });
});
