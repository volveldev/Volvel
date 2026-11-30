import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FlowScope, ScopeType } from "@volvel/manifest";
import { expect, test } from "vitest";
import {
  branchSubtitle,
  caseParts,
  chipWords,
  instantLiteral,
  numberOf,
  operatorHelp,
  operatorsFor,
  ordinal,
  pathNames,
  readCase,
  type Sentence,
  scopePaths,
  textOf,
  textsLiteral,
  textsOf,
  typeTag,
  valueKind,
  writeCase,
} from "./CaseSentence.ts";
import { sentenceText } from "./flow/stepSentence.ts";

const string: ScopeType = { kind: "string" };
const double: ScopeType = { kind: "double" };
const bool: ScopeType = { kind: "bool" };
const scope: FlowScope = {
  roots: {
    quote: {
      type: {
        kind: "object",
        open: false,
        fields: {
          needs_approval: { type: bool, optional: false },
          amount: { type: double, optional: false },
          tier: { type: { kind: "string", enum: ["gold", "basic"] }, optional: false },
          note: { type: string, optional: true },
          lines: { type: { kind: "list", item: string }, optional: false },
          at: { type: { kind: "timestamp" }, optional: false },
        },
      },
      presence: "certain",
    },
    now: { type: { kind: "timestamp" }, presence: "certain" },
    steps: { type: { kind: "any" }, presence: "certain" },
  },
  absent: [],
};

test("a bare yes/no path reads as 'is true', and writes back as it was", () => {
  const read = readCase("steps.quote.output.needs_approval", scope);
  expect(read).toEqual({
    join: "and",
    conditions: [{ path: "steps.quote.output.needs_approval", op: "true", value: "", to: "" }],
  });
  expect(writeCase(read as Sentence)).toBe("steps.quote.output.needs_approval");
  expect(chipWords("steps.quote.output.needs_approval")).toBe("quote · needs_approval");
});

test("or-ing a number comparison writes the short paths", () => {
  const sentence = readCase("quote.needs_approval", scope) as Sentence;
  const next: Sentence = {
    join: "or",
    conditions: [
      ...sentence.conditions,
      { path: "quote.amount", op: "over", value: "500", to: "" },
    ],
  };
  expect(writeCase(next)).toBe("quote.needs_approval || quote.amount > 500");
  expect(readCase(writeCase(next), scope)).toEqual(next);
});

const KEPT = [
  "quote.amount > 500",
  "quote.amount >= 1 && quote.amount <= 5",
  "quote.amount != 3",
  "!quote.needs_approval",
  "quote.tier == 'gold'",
  "quote.tier in ['gold', 'basic']",
  "quote.note.startsWith('x')",
  "quote.note.endsWith('x')",
  "quote.note.contains('x')",
  "quote.note == ''",
  "has(quote.note)",
  "!has(quote.note)",
  "size(quote.lines) == 0",
  "size(quote.lines) > 0",
  "'a' in quote.lines",
  "quote.at < now",
  "quote.at > timestamp('2026-01-01T00:00:00.000Z')",
  "quote.amount > -1",
  "(quote.amount >= 1 && quote.amount <= 5) || quote.needs_approval",
  "a.b || c.d || e.f",
  "a.b && !c.d && e.f == 'x'",
];

test.each(KEPT)("round trip: %s", (when) => {
  const read = readCase(when, scope);
  expect(read, when).not.toBeNull();
  expect(writeCase(read as Sentence)).toBe(when);
});

test("another spacing of the same expression is read, and written normalised", () => {
  const read = readCase("quote.amount>500&&quote.needs_approval", scope) as Sentence;
  expect(read.conditions).toHaveLength(2);
  expect(writeCase(read)).toBe("quote.amount > 500 && quote.needs_approval");
});

const REFUSED = [
  "a && (b || c)",
  "a || b && c",
  "a.b == c.d",
  "size(a.b) > 3",
  "a.b.matches('x')",
  "a.b + 1 > 2",
  "a.b ? true : false",
  "a.?b",
  "foo(",
  "a.b[0] == 1",
  "true",
];

test.each(REFUSED)("refused, stays an expression: %s", (when) => {
  expect(readCase(when, scope)).toBeNull();
});

test("an empty case is a sentence with nothing in it", () => {
  expect(readCase("  ", scope)).toEqual({ join: "and", conditions: [] });
});

test("the cases of the examples either read and write back, or are refused whole", () => {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".flow.yaml")) {
        // Each `when:` line of a flow file, whichever way it is quoted.
        for (const line of readFileSync(path, "utf8").split("\n")) {
          const match = /^\s*(?:- name: \w+\s+)?when:\s*(.+?)\s*$/.exec(line);
          if (match) found.push((match[1] as string).replace(/^"(.*)"$/, "$1"));
        }
      }
    }
  };
  walk(join(__dirname, "../../../../examples"));
  expect(found.length).toBeGreaterThan(1);
  for (const when of found) {
    const read = readCase(when);
    if (read) expect(writeCase(read)).toBe(when);
  }
  expect(readCase("steps.quote.output.needs_approval")).not.toBeNull();
  expect(readCase("trigger.total > 1000.0")).not.toBeNull();
  expect(readCase("!steps.check.output.valid")).not.toBeNull();
});

test("operators follow the type", () => {
  const labels = (type: ScopeType | undefined, optional = false) =>
    operatorsFor(type, optional).map((one) => one.label);
  expect(labels(double)).toEqual([
    "is",
    "is not",
    "is more than",
    "is less than",
    "is at least",
    "is at most",
    "is between",
  ]);
  expect(labels(bool)).toEqual(["is true", "is false"]);
  expect(labels(string)).toContain("starts with");
  expect(labels(string, true)).toEqual(expect.arrayContaining(["is set", "is not set"]));
  expect(labels({ kind: "list", item: string })).toEqual(["is empty", "has items", "contains"]);
  expect(labels({ kind: "timestamp" })).toEqual(["is before", "is after"]);
  expect(labels(undefined)).toEqual(expect.arrayContaining(["is more than", "is true", "is set"]));
});

test("the value control follows the type", () => {
  expect(valueKind("is", double)).toBe("number");
  expect(valueKind("is", { kind: "string", enum: ["a"] })).toBe("enum");
  expect(valueKind("is", string)).toBe("text");
  expect(valueKind("is", undefined)).toBe("cel");
  expect(valueKind("true", bool)).toBe("none");
  expect(valueKind("one_of", { kind: "string", enum: ["a"] })).toBe("enums");
  expect(valueKind("before", { kind: "timestamp" })).toBe("time");
});

test("literals are read and written", () => {
  expect(textOf("'it\\'s'")).toBe("it's");
  expect(textOf('"x"')).toBe("x");
  expect(textOf("5")).toBeUndefined();
  expect(numberOf("-12")).toBe(-12);
  expect(numberOf("1.5")).toBe(1.5);
  expect(numberOf("'a'")).toBeUndefined();
  expect(textsOf(textsLiteral(["a", "b"]))).toEqual(["a", "b"]);
  expect(instantLiteral("2026-01-01T00:00:00.000Z")).toBe("timestamp('2026-01-01T00:00:00.000Z')");
  expect(pathNames("a.b.c")).toEqual(["a", "b", "c"]);
  expect(pathNames("a.b + c")).toBeUndefined();
});

test("the paths on offer are the scope's fields, as short paths", () => {
  const paths = scopePaths(scope).map((one) => one.path);
  expect(paths).toContain("quote.amount");
  expect(paths).not.toContain("now");
  expect(paths.some((one) => one.startsWith("steps"))).toBe(false);
});

test("the operators by type, as the case editor offers them: yes/no, numbers, text", () => {
  const labels = (type: ScopeType) => operatorsFor(type, false).map((one) => one.label);
  expect(labels(bool)).toEqual(["is true", "is false"]);
  expect(labels(double)).toEqual(expect.arrayContaining(["is more than", "is between"]));
  expect(labels(string)).toEqual(expect.arrayContaining(["is", "contains", "starts with"]));
  expect(typeTag(bool)).toBe("yes/no");
  expect(typeTag(double)).toBe("number");
  expect(typeTag({ kind: "string", enum: ["a"] })).toBe("choice");
  expect(typeTag(undefined)).toBeUndefined();
  expect(operatorHelp(bool)).toBe(
    "A yes/no value only offers true or false. A number would offer is more than, is between, and so on.",
  );
});

test("a case reads as words for its row and the drawer's sentence", () => {
  const words = (when: string) => sentenceText(caseParts(when));
  expect(words("quote.needs_approval")).toBe("quote.needs_approval is true");
  expect(words("!quote.needs_approval")).toBe("quote.needs_approval is false");
  expect(words("quote.amount > 500 || quote.rush")).toBe(
    "quote.amount is more than 500 or quote.rush is true",
  );
  expect(words("quote.amount >= 1 && quote.amount <= 9")).toBe("quote.amount is between 1 and 9");
  expect(words("")).toBe("");
  expect(words("a && (b || c)")).toBe("a && (b || c) holds");
});

test("places read as ordinals, and a branch's card says its one condition", () => {
  expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal)).toEqual([
    "1st",
    "2nd",
    "3rd",
    "4th",
    "11th",
    "12th",
    "13th",
    "21st",
    "22nd",
    "101st",
  ]);
  expect(branchSubtitle([{ when: "quote.needs_approval" }])).toBe("When needs_approval is true");
  expect(branchSubtitle([{ when: "!quote.needs_approval" }])).toBe("When needs_approval is false");
  expect(branchSubtitle([{ when: "trigger.tier == 'gold'" }])).toBe("When tier is gold");
  expect(branchSubtitle([{ when: "a" }, { when: "b" }])).toBe("2 cases");
  expect(branchSubtitle([])).toBe("No cases yet");
});
