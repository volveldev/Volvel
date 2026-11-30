import { type FlowBody, type FlowScope, scopeAt } from "@volvel/manifest";
import { describe, expect, test } from "vitest";
import { type CelSource, celItems } from "../editor/celCompletion.ts";
import {
  chipNote,
  entryMatches,
  kindWords,
  pickEntries,
  sampleNote,
  textLiteral,
} from "./celPick.ts";
import { contextFromContracts, type SampleData } from "./celScope.ts";
import type { FlowContracts } from "./flowContracts.ts";

/** Board 10's flow: a start that sends an item and a quantity, a quote that gives lines, and a For each. */
const contracts = {
  scripts: [
    {
      path: "inventory/quote",
      input: {},
      output: {
        type: "object",
        properties: {
          amount: { type: "string" },
          total: { type: "number" },
          needs_approval: { type: "boolean" },
          lines: { type: "array", items: { type: "string" } },
          note: { type: "string" },
        },
        required: ["amount", "total", "needs_approval", "lines"],
      },
    },
  ],
} as unknown as FlowContracts;

const body = {
  nodes: {
    start: {
      type: "trigger",
      trigger: {
        type: "manual",
        input: {
          type: "object",
          properties: { item: { type: "string" }, sku: { type: "string" } },
          required: ["item", "sku"],
        },
      },
    },
    quote: { type: "script", script: "inventory/quote" },
    each: { type: "foreach", items: "", script: "inventory/quote" },
  },
  edges: [
    { from: "start", to: "quote" },
    { from: "quote", to: "each" },
  ],
} as unknown as FlowBody;
const scope: FlowScope = scopeAt(body, "each", "items", contextFromContracts(contracts));

const samples: SampleData = {
  trigger: { item: "Amoxicillin", sku: "AMX-250" },
  steps: {
    quote: { amount: "$378.00", total: 37800, needs_approval: true, lines: ["a", "b", "c"] },
  },
  from: "the last test run",
};

describe("the picker groups what is in reach by the kind the field takes (#220)", () => {
  test("For each's items: lists fit, and everything else is greyed with its kind", () => {
    const { fits, others } = pickEntries({ scope, samples }, "list");
    expect(fits.map((one) => one.path)).toEqual(["quote.lines"]);
    expect(fits[0]?.note).toBe("3 items in the last test run");
    const reasons = Object.fromEntries(others.map((one) => [one.path, one.reason]));
    expect(reasons["trigger.item"]).toBe("text");
    expect(reasons["quote.amount"]).toBe("text");
    expect(reasons["quote.total"]).toBe("number");
    expect(reasons["quote.needs_approval"]).toBe("true or false");
    expect(reasons["quote.note"]).toBe("text");
    // The whole object is not a list, and is not offered either: only what is in it.
    expect(others.some((one) => one.path === "quote" || one.path === "trigger")).toBe(false);
  });

  test("a text field offers text with its sample, a yes/no field yes/no values", () => {
    const text = pickEntries({ scope, samples }, "string");
    expect(text.fits.map((one) => one.path)).toEqual(
      expect.arrayContaining(["trigger.item", "trigger.sku", "quote.amount"]),
    );
    expect(text.fits.find((one) => one.path === "trigger.sku")?.note).toBe('= "AMX-250"');
    const bool = pickEntries({ scope, samples }, "bool");
    expect(bool.fits.map((one) => one.path)).toEqual(["quote.needs_approval"]);
  });

  test("with no sample and no run, each says its type", () => {
    const { fits } = pickEntries({ scope }, "string");
    expect(fits.find((one) => one.path === "trigger.sku")?.note).toBe("text");
  });

  test("a field that takes anything offers everything, objects too, and greys nothing", () => {
    const { fits, others } = pickEntries({ scope, samples }, undefined);
    expect(others).toEqual([]);
    expect(fits.map((one) => one.path)).toEqual(expect.arrayContaining(["quote", "quote.lines"]));
  });

  test("nothing fits: every value is greyed", () => {
    const { fits, others } = pickEntries({ scope, samples }, "timestamp");
    expect(fits.filter((one) => one.path !== "now")).toEqual([]);
    expect(others.length).toBeGreaterThan(0);
  });

  test("the groups are named by the kind (POLISH-009)", () => {
    expect(kindWords("list")).toEqual({ plural: "Lists", one: "a list" });
    expect(kindWords("bool").plural).toBe("Yes/no values");
    expect(kindWords("double").plural).toBe("Numbers");
    expect(kindWords("string").plural).toBe("Text");
    expect(kindWords(undefined).plural).toBe("Data");
  });

  test("search reads the path and the chip's words", () => {
    const [lines] = pickEntries({ scope, samples }, "list").fits;
    if (!lines) throw new Error("no entry");
    expect(entryMatches(lines, "lines")).toBe(true);
    expect(entryMatches(lines, "quote · li")).toBe(true);
    expect(entryMatches(lines, "sku")).toBe(false);
  });

  test("a typed value is written as quoted text", () => {
    expect(textLiteral('AMX "250"')).toBe('"AMX \\"250\\""');
  });
});

describe("a chip's sample at rest", () => {
  test("a value, a list's count, or the type when nothing ran", () => {
    expect(chipNote("trigger.sku", { kind: "string" }, samples)).toBe('= "AMX-250"');
    expect(chipNote("quote.total", { kind: "double" }, samples)).toBe("= 37800");
    expect(chipNote("quote.lines", undefined, samples)).toBe("= 3 items");
    expect(chipNote("trigger.sku", { kind: "string" }, undefined)).toBe("text");
    expect(chipNote("trigger.sku", { kind: "any" }, undefined)).toBe("");
    expect(sampleNote("quote", undefined, samples)).toBe("= {…}");
  });
});

describe("completion follows the picker's rule", () => {
  test("what fits comes first and says so; what does not is still offered, and says why", () => {
    const source: CelSource = { scope, samples, preferKind: "list" };
    const items = celItems("quote.", 6, source).filter((one) => one.kind !== "function");
    const sorted = [...items].sort((a, b) => (a.sortText < b.sortText ? -1 : 1));
    expect(sorted[0]?.label).toBe("lines");
    expect(sorted[0]?.fits).toBe(true);
    expect(sorted[0]?.detail).toContain("fits here");
    const amount = items.find((one) => one.label === "amount");
    expect(amount?.fits).toBe(false);
    expect(amount?.detail).toBe("is text, this needs a list");
  });

  test("a field that takes anything marks nothing", () => {
    const items = celItems("quote.", 6, { scope, samples });
    expect(items.every((one) => one.fits === undefined)).toBe(true);
  });
});
