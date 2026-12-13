// @vitest-environment happy-dom
import { beforeEach, expect, test } from "vitest";
import { runFacts, usedByWords } from "./screens/ScriptEditorParts.tsx";
import {
  changedPlaces,
  draftChanges,
  draftWords,
  dropInput,
  inputName,
  keepInput,
  keptInputs,
  MOST_KEPT_INPUTS,
} from "./screens/scriptEditor.ts";

beforeEach(() => localStorage.clear());

test("each run of changed lines in the code is one change", () => {
  expect(changedPlaces("a\nb\nc", "a\nb\nc")).toBe(0);
  expect(changedPlaces("a\nb\nc\nd\ne", "a\nB\nc\nd\nE")).toBe(2);
  expect(changedPlaces("a\nb", "a\nb\nc\nd")).toBe(1);
});

test("a draft's changes are its places in the code and its settings, not what the code fills in", () => {
  const deployed = {
    source: { code: "one\ntwo\nthree" },
    timeoutSeconds: 60,
    input: { type: "object" },
    schemaSource: "code",
    uses: { tables: ["a"], secrets: [] },
  };
  const draft = {
    source: { code: "one\nTWO\nthree" },
    timeoutSeconds: 30,
    input: { type: "object", properties: {} },
    schemaSource: "code",
    // The same, in another order.
    uses: { secrets: [], tables: ["a"] },
    description: "New",
  };
  expect(draftChanges(deployed, draft)).toEqual({ code: 1, settings: 2 });
  expect(draftChanges(undefined, draft)).toBeUndefined();
  expect(draftWords({ code: 1, settings: 2 })).toEqual({
    label: "Draft · 3 changes",
    detail: "Changed from what is deployed: 1 in the code and 2 settings.",
  });
  expect(draftWords({ code: 0, settings: 1 }).label).toBe("Draft · 1 change");
  expect(draftWords(undefined).label).toBe("Draft, never deployed");
});

test("test inputs are kept by name, newest first, up to ten", () => {
  keepInput("/r", "a/b", "first", { n: 1 });
  keepInput("/r", "a/b", "second", { n: 2 });
  keepInput("/r", "a/b", "first", { n: 3 });
  expect(keptInputs("/r", "a/b").map((one) => [one.name, one.input])).toEqual([
    ["first", { n: 3 }],
    ["second", { n: 2 }],
  ]);
  expect(keptInputs("/r", "other")).toEqual([]);
  for (let n = 0; n < 15; n++) keepInput("/r", "a/b", `n${n}`, n);
  expect(keptInputs("/r", "a/b")).toHaveLength(MOST_KEPT_INPUTS);
  expect(dropInput("/r", "a/b", "n14").map((one) => one.name)).not.toContain("n14");
});

test("an input is named by what it holds", () => {
  expect(inputName({ reset_state: true })).toBe("reset_state: true");
  expect(inputName({})).toBe("Empty input");
  expect(inputName({ text: "x".repeat(80) }).length).toBeLessThanOrEqual(48);
});

test("what uses a script is said by kind", () => {
  const use = (kind: string, path: string) => ({
    target: { kind: "script", name: "s" },
    by: { kind, path },
    how: "starts it",
  });
  expect(usedByWords([])).toBe("Nothing deployed uses it.");
  expect(usedByWords([use("flow", "a"), use("flow", "a")])).toBe("1 flow uses it.");
  expect(usedByWords([use("flow", "a"), use("flow", "b"), use("schedule", "c")])).toBe(
    "2 flows and 1 schedule use it.",
  );
});

test("a run's facts say when, how long and its memory, each when known", () => {
  const now = new Date();
  const started = new Date(now.getTime() - 1400).toISOString();
  expect(
    runFacts({
      createdAt: started,
      startedAt: started,
      finishedAt: now.toISOString(),
      peakMemoryMb: 38,
    }),
  ).toMatch(/^just now · .+ · 38 MB$/);
  expect(runFacts({ createdAt: started, startedAt: null, finishedAt: null })).toBe("just now");
});
