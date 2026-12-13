import { expect, test } from "vitest";
import { runsCountWords, runsQuery, type ScriptRunRow, starterWords } from "./ScriptRuns.tsx";

const run = (over: Partial<ScriptRunRow>): ScriptRunRow => ({
  id: "r1",
  state: "succeeded",
  createdAt: "2026-12-12T10:00:00.000Z",
  startedAt: null,
  finishedAt: null,
  trigger: { type: "manual" },
  startedBy: { type: "member", id: "m1" },
  ...over,
});

test("who started a run is said in a few words", () => {
  expect(starterWords(run({}), "m1")).toBe("You");
  expect(starterWords(run({ startedBy: { type: "member", id: "m2", name: "Maya" } }), "m1")).toBe(
    "Maya",
  );
  expect(starterWords(run({ startedBy: { type: "member", id: "m2" } }), "m1")).toBe("A member");
  expect(starterWords(run({ startedBy: { type: "api_key", id: "k1" } }), "m1")).toBe("The API");
  expect(
    starterWords(run({ startedBy: { type: "service_account", id: "s1", name: "ci-bot" } }), "m1"),
  ).toBe("ci-bot");
  expect(
    starterWords(
      run({ trigger: { type: "flow", flow: "intake/new" }, startedBy: { type: "flow", id: null } }),
      "m1",
    ),
  ).toBe("Flow intake/new");
  expect(starterWords(run({ trigger: { type: "flow" } }), "m1")).toBe("A flow");
});

test("the count says how many runs, and how many failed", () => {
  expect(runsCountWords({ runs: 0, failed: 0 })).toBe("No runs");
  expect(runsCountWords({ runs: 1, failed: 0 })).toBe("1 run");
  expect(runsCountWords({ runs: 12, failed: 1 })).toBe("12 runs · 1 failed");
});

test("the filter is a query the runs list and its count share", () => {
  expect(runsQuery("a/b", "all")).toBe("script=a%2Fb");
  expect(runsQuery("a/b", "drafts")).toBe("script=a%2Fb&of=drafts");
  expect(runsQuery("a/b", "deployed")).toBe("script=a%2Fb&of=deployed");
});
