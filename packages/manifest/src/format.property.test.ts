import { describe, expect, test } from "vitest";
import type { FlowBody } from "./flow.js";
import { checkExpression } from "./flow-check.js";
import { scopeAt } from "./flow-scope.js";
import { beautifyExpression } from "./format.js";
import { anyText } from "./testing/arbitraries.js";
import { fc, PROPERTY_TIMEOUT, runs } from "./testing/properties.js";

/** What the expressions read: a start with typed fields, and a script's output. */
const FLOW = {
  nodes: {
    go: {
      type: "trigger",
      trigger: {
        type: "manual",
        input: {
          type: "object",
          properties: {
            quantity: { type: "integer" },
            item: { type: "string" },
            urgent: { type: "boolean" },
            note: { type: "string" },
            tags: { type: "array", items: { type: "string" } },
            lines: {
              type: "array",
              items: {
                type: "object",
                properties: { sku: { type: "string" }, price: { type: "number" } },
                required: ["sku", "price"],
              },
            },
          },
          required: ["quantity", "item", "urgent", "tags", "lines"],
        },
      },
    },
    quote: { type: "script", script: "inventory/quote" },
    here: { type: "set", values: { y: "1" } },
  },
  edges: [
    { from: "go", to: "quote" },
    { from: "quote", to: "here" },
  ],
} as unknown as FlowBody;
const scope = scopeAt(FLOW, "here", "values/y", {
  scriptOutput: () => ({
    type: "object",
    properties: { total: { type: "integer" }, amount: { type: "string" } },
    required: ["total"],
  }),
});
const errors = (expression: string) =>
  checkExpression(expression, scope).diagnostics.filter((one) => one.severity === "error");

/** What may stand between two parts of an expression: nothing, space, lines and comments. */
const gap = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom("", " ") },
  { weight: 2, arbitrary: fc.constantFrom("  ", "\n", "\n  ", "\t", "\r\n", "\n\n", " \n") },
  {
    weight: 1,
    arbitrary: fc
      .tuple(
        fc.constantFrom(" ", "\n", ""),
        fc.constantFrom("", " a", " it's", ' "', " {[(", " }, //", "/ x", " ```", "  "),
        fc.constantFrom("\n", "\r\n", "\n\n"),
      )
      .map(([before, words, end]) => `${before}//${words}${end}`),
  },
);
/** Parts of an expression, with a gap of its own between each two. */
const spaced = (...parts: (string | fc.Arbitrary<string>)[]) =>
  fc
    .tuple(
      fc.array(gap, { minLength: parts.length, maxLength: parts.length }),
      ...parts.map((one) => (typeof one === "string" ? fc.constant(one) : one)),
    )
    .map(([gaps, ...texts]) => texts.map((one, at) => (at ? gaps[at] : "") + one).join(""));

const escaped = (text: string, quote: string) =>
  text
    .replace(/\\/g, "\\\\")
    .replaceAll(quote[0] as string, `\\${quote[0]}`)
    .replace(/\n/g, quote.length === 3 ? "\n" : "\\n")
    .replace(/\r/g, "\\r");
/** Text written out, in each of the ways an expression can quote it. */
const literal = fc.oneof(
  fc
    .tuple(anyText, fc.constantFrom("'", '"', "'''", '"""'))
    .map(([text, quote]) => `${quote}${escaped(text, quote)}${quote}`),
  fc.constantFrom(`r'\\d+'`, `R'a\\b'`, `'''a'b"c'''`, `"""a"b"""`, `''`, `'//'`, `"{[(,:"`),
  fc.constantFrom(`'\\''`, `"\\""`, `'\\\\'`, `'''\n// a\n'''`, `'\\u00e9'`, `'\\x41'`),
);

const kinds = fc.letrec<Record<"text" | "whole" | "yes" | "list" | "map" | "any", string>>(
  (tie) => {
    const deep = { depthSize: "small", maxDepth: 4 } as const;
    const listOf = (item: fc.Arbitrary<string>) =>
      fc
        .tuple(fc.array(fc.tuple(gap, item, gap), { maxLength: 4 }), fc.boolean(), gap)
        .map(
          ([items, comma, end]) =>
            `[${items.map((one) => one.join("")).join(",")}${comma && items.length ? "," : ""}${end}]`,
        );
    return {
      text: fc.oneof(
        deep,
        literal,
        fc.constantFrom(
          "trigger.item",
          "trigger.lines[0].sku",
          "steps.quote.output.amount",
          "trigger['item']",
        ),
        fc.constantFrom(
          "trigger.?note.orValue('')",
          "trigger[?'note'].orValue('a')",
          "trigger.tags[0]",
        ),
        spaced(tie("text"), "+", tie("text")),
        spaced("string", "(", tie("whole"), ")"),
        spaced(tie("yes"), "?", tie("text"), ":", tie("text")),
        spaced("(", tie("text"), ")"),
        spaced(tie("text"), ".", "substring", "(", "0", ",", "1", ")"),
        spaced("cel.bind", "(", "a", ",", tie("text"), ",", "a", "+", "a", ")"),
      ),
      whole: fc.oneof(
        deep,
        fc.constantFrom(
          "0",
          "1",
          "-1",
          "0x1F",
          "trigger.quantity",
          "quote.total",
          "steps.quote.output.total",
        ),
        spaced("size", "(", tie("list"), ")"),
        spaced(tie("whole"), fc.constantFrom("+", "-", "*", "/ ", "%"), tie("whole")),
        spaced("-", "(", tie("whole"), ")"),
        spaced(tie("yes"), "?", tie("whole"), ":", tie("whole")),
        spaced(tie("list"), "[", "0", "]"),
      ),
      yes: fc.oneof(
        deep,
        fc.constantFrom(
          "true",
          "false",
          "trigger.urgent",
          "has(trigger.note)",
          "has(quote.amount)",
        ),
        spaced(tie("whole"), fc.constantFrom("==", "!=", "<", "<=", ">", ">="), tie("whole")),
        spaced(tie("yes"), fc.constantFrom("&&", "||"), tie("yes")),
        spaced("!", "(", tie("yes"), ")"),
        fc.tuple(tie("text"), tie("list")).map(([one, list]) => `${one} in ${list}`),
        fc.tuple(tie("text"), tie("map")).map(([one, map]) => `${one} in ${map}`),
        spaced(tie("text"), ".", "startsWith", "(", tie("text"), ")"),
        spaced(tie("list"), ".", "exists", "(", "x", ",", "x", "==", tie("any"), ")"),
      ),
      list: fc.oneof(
        deep,
        fc.constantFrom("[]", "trigger.tags", "[1, 2]", "trigger.lines"),
        listOf(tie("any")),
        spaced(tie("list"), "+", tie("list")),
        spaced("trigger.lines", ".", "map", "(", "x", ",", tie("map"), ")"),
        spaced(tie("list"), ".", "filter", "(", "x", ",", tie("yes"), ")"),
      ),
      map: fc
        .tuple(
          fc.array(
            fc.tuple(
              gap,
              fc.oneof(literal, fc.constantFrom("1", "true", "trigger.item", "(true ? 'a' : 'b')")),
              gap,
              gap,
              tie("any"),
              gap,
            ),
            { maxLength: 4 },
          ),
          fc.boolean(),
          gap,
        )
        .map(
          ([entries, comma, end]) =>
            `{${entries.map(([a, key, b, c, value, d]) => `${a}${key}${b}:${c}${value}${d}`).join(",")}${comma && entries.length ? "," : ""}${end}}`,
        ),
      any: fc.oneof(
        deep,
        tie("text"),
        tie("whole"),
        tie("yes"),
        tie("list"),
        tie("map"),
        fc.constant("null"),
      ),
    };
  },
);
const expression = fc
  .tuple(gap, kinds.any, gap)
  .map((parts) => parts.join(""))
  .filter((one) => errors(one).length === 0);

describe("an expression tidied and tidied again is the same", () => {
  test(
    "tidied, it is accepted, with the same type, and a second tidy changes nothing",
    () =>
      fc.assert(
        fc.property(expression, (one) => {
          const tidy = beautifyExpression(one);
          expect(tidy.ok).toBe(true);
          if (!tidy.ok) return;
          expect(errors(tidy.text)).toEqual([]);
          expect(checkExpression(tidy.text, scope).type).toEqual(checkExpression(one, scope).type);
          expect(beautifyExpression(tidy.text)).toEqual(tidy);
        }),
        runs(400),
      ),
    PROPERTY_TIMEOUT,
  );

  test(
    "broken, it is refused with its problem, and is never thrown on",
    () =>
      fc.assert(
        fc.property(
          kinds.any,
          fc.nat(),
          fc.nat(6),
          fc.constantFrom("", "(", ")", "'", '"', "\\", "{", ",", "?", "//", "\n", "\u0000", "💥"),
          (one, at, cut, put) => {
            const from = at % (one.length + 1);
            const broken = one.slice(0, from) + put + one.slice(from + cut);
            const { diagnostics } = checkExpression(broken, scope);
            for (const { message, range } of diagnostics) {
              expect(message).not.toBe("");
              expect(range.start).toBeGreaterThanOrEqual(0);
              expect(range.end).toBeLessThanOrEqual(broken.length);
              expect(range.end).toBeGreaterThanOrEqual(range.start);
            }
            const tidy = beautifyExpression(broken);
            if (tidy.ok) expect(errors(tidy.text).length > 0).toBe(errors(broken).length > 0);
            else expect(errors(broken)).not.toEqual([]);
          },
        ),
        runs(400),
      ),
    PROPERTY_TIMEOUT,
  );
});
