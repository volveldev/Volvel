import { describe, expect, test } from "vitest";
import { INCOMPLETE, PARSE_SENTENCE, plainParseError } from "./cel-errors.js";
import { checkExpression } from "./flow-check.js";
import type { FlowScope } from "./flow-scope.js";

const scope: FlowScope = {
  roots: { trigger: { type: { kind: "any" }, presence: "certain" } },
  absent: [],
};
const said = (expression: string) =>
  checkExpression(expression, scope).diagnostics.map((one) => one.message);

const TABLE: [string, string][] = [
  ["trigger.", '"trigger." needs a name after the dot'],
  ["trigger.?", '"trigger.?" needs a name after the dot'],
  ["quote.lines.", '"quote.lines." needs a name after the dot'],
  ["1..2", "a dot needs a name after it"],
  ["trigger.a +", '"+" needs a value after it'],
  ["trigger.a ==", '"==" needs a value after it'],
  ["trigger.a &&", '"&&" needs a value after it'],
  ["!", '"!" needs a value after it'],
  ["size(trigger", 'a "(" is not closed: end it with ")"'],
  ["[1, 2", 'a "[" is not closed: end it with "]"'],
  ["{'a': 1", 'a "{" is not closed: end it with "}"'],
  ["{'a' 1}", 'a key in "{…}" needs a ":" and its value'],
  ["trigger.a $ 1", '"$" can\'t be used in an expression'],
  ["trigger.a b", '"b" is not expected here'],
  [")", '")" is not expected here'],
  ["in", '"in" is not expected here'],
  ["'abc", "a text value is not closed: end it with the quote it starts with"],
  ["'a\nb'", 'text in quotes stays on one line: write "\\n" for a new line'],
  ["1.2e", "this number is not written right"],
  ["0xZZ", '"0x" is not a number'],
  ["'\\q'", '"\\q" is not something text can hold after a "\\"'],
  ["f(1,", INCOMPLETE],
  ["trigger[", INCOMPLETE],
];

describe("the parser's mistakes are said in plain words (#220)", () => {
  test.each(TABLE)("%j reads: %s", (expression, words) => {
    expect(said(expression)).toEqual([words]);
  });

  test("no parser words reach the person", () => {
    for (const [expression] of TABLE) {
      for (const message of said(expression)) {
        expect(message).not.toMatch(/IDENTIFIER|EOF|RPAREN|token|Expected|Unexpected/);
      }
    }
  });

  test("a mistake the table does not know falls back to one sentence", () => {
    expect(plainParseError("x", { code: "something_new", message: "Who knows" })).toBe(INCOMPLETE);
    expect(plainParseError("x", {})).toBe(INCOMPLETE);
  });

  test("every sentence of the table is known as the parser's, and a type mistake is not", () => {
    for (const [, words] of TABLE) expect(words).toMatch(PARSE_SENTENCE);
    expect('trigger.item is text; it has no "length"').not.toMatch(PARSE_SENTENCE);
    expect('"sku" must be text; this gives a number').not.toMatch(PARSE_SENTENCE);
    expect('"sku" is not taken here; it takes "a"').not.toMatch(PARSE_SENTENCE);
  });
});
