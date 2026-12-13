// @vitest-environment happy-dom
import { beforeEach, expect, test } from "vitest";
import { runFacts, usedByWords } from "./screens/ScriptEditorParts.tsx";
import { stepNameOf } from "./screens/ScriptSettings.tsx";
import {
  changedPlaces,
  clock,
  draftChanges,
  draftWords,
  dropInput,
  foundInCode,
  inputName,
  inputParts,
  keepInput,
  keptInputs,
  MOST_KEPT_INPUTS,
  retryWords,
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

test("the input is said field by field, in the schema's order", () => {
  expect(
    inputParts({
      type: "object",
      "x-order": ["clinic", "date"],
      required: ["clinic"],
      properties: {
        date: { type: "string", format: "date" },
        clinic: { enum: ["northside", "riverside"] },
        reset_state: { type: "boolean" },
      },
    }),
  ).toEqual([
    { name: "clinic", is: 'one of "northside", "riverside"', optional: false },
    { name: "date", is: "a date", optional: true },
    { name: "reset_state", is: "true/false", optional: true },
  ]);
  expect(inputParts({ type: "object" })).toEqual([]);
  expect(inputParts(undefined)).toEqual([]);
});

test("the tries are said as a clock reads them, the wait doubling when it grows", () => {
  expect(clock(90)).toBe("1:30");
  expect(clock(3810)).toBe("1:03:30");
  expect(retryWords(0, 30, true)).toBeUndefined();
  expect(retryWords(1, 30, true)).toBe("It tries again about 0:30 after the first try fails.");
  expect(retryWords(3, 30, true)).toBe(
    "It tries again about 0:30, 1:30 and 3:30 after the first try fails.",
  );
  expect(retryWords(3, 30, false)).toBe(
    "It tries again about 0:30, 1:00 and 1:30 after the first try fails.",
  );
  expect(retryWords(6, 30, true)).toBe(
    "It tries again about 0:30, 1:30, 3:30 and 3 more times after the first try fails. The last try is about 31:30 after it.",
  );
});

test("what the code reaches is found in its calls, and a table it changes is read and written", () => {
  const code = `
    const visits = ctx.table("appointments");
    await visits.update(id, {});
    const pets = await ctx.table('pets').find();
    await context.table("invoices").insert({});
    const key = await ctx.secret("PAYFERN_KEY");
    const fee = await ctx.variable("billing/fee");
    const sms = await ctx.connection("sms");
    await ctx.connections("shops").get(input.shop);
    await ctx.events.publish("orders/placed", {});
    ctx.source("lab").table("results");
    ctx.table(name);
  `;
  expect(foundInCode(code)).toEqual(
    expect.arrayContaining([
      { kind: "tables", name: "appointments", access: "reads and writes" },
      { kind: "tables", name: "pets", access: "reads" },
      { kind: "tables", name: "invoices", access: "reads and writes" },
      { kind: "secrets", name: "PAYFERN_KEY", access: "reads" },
      { kind: "variables", name: "billing/fee", access: "reads" },
      { kind: "connections", name: "sms", access: "calls" },
      { kind: "connectionGroups", name: "shops", access: "calls" },
      { kind: "events", name: "orders/placed", access: "publishes" },
      { kind: "sources", name: "lab", access: "reads" },
    ]),
  );
  // A name made at run time is not found.
  expect(foundInCode(code)).toHaveLength(9);
});

test("a step is named from the script's path to start with", () => {
  expect(stepNameOf("uptime/seed-examples")).toBe("Seed examples");
  expect(stepNameOf("greet")).toBe("Greet");
});
