import { describe, expect, test } from "vitest";
import { flakeSummary, flakesOf, testsFailedIn } from "./flake-report.mjs";
import {
  judgeVitest,
  loadQuarantine,
  MAX_DAYS,
  problemsOf,
  quarantined,
  quarantineSummary,
  ROOT,
} from "./quarantine.mjs";

const entry = (more = {}) => ({
  runner: "vitest",
  file: "scripts/quarantine.mjs",
  test: "a suite > a test",
  issue: 275,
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
    expect(problems[0]).toMatch(/more than 14 days: fix it \(#275\), or take it off/);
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
      "- **failed**: `scripts/quarantine.mjs` > a suite > a test (#275)",
    );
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
});
