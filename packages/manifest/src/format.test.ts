import { describe, expect, test } from "vitest";
import { BEAUTIFY_WIDTH, beautifyExpression, beautifyJson } from "./format.js";

const text = (expression: string) => {
  const result = beautifyExpression(expression);
  if (!result.ok) throw new Error(result.reason);
  return result.text;
};

/** Fernhill's `inventory/reorder`, the approval's detail. */
const DETAIL =
  "{'clinic': trigger.clinic, 'item': trigger.item, 'quantity': trigger.quantity, 'total': quote.amount, 'on_hand': trigger.on_hand}";

describe("beautifyExpression", () => {
  test("a long map is one entry per line, indented by two spaces, with no comma after the last", () => {
    expect(text(DETAIL)).toBe(
      [
        "{",
        "  'clinic': trigger.clinic,",
        "  'item': trigger.item,",
        "  'quantity': trigger.quantity,",
        "  'total': quote.amount,",
        "  'on_hand': trigger.on_hand",
        "}",
      ].join("\n"),
    );
  });

  test("a short literal stays on one line, tidied", () => {
    expect(text("{'a':1,'b':[1,2,],}")).toBe("{'a': 1, 'b': [1, 2]}");
    expect(text("[\n  1,\n  2\n]")).toBe("[1, 2]");
    expect(text("{ }")).toBe("{}");
    expect(text("[]")).toBe("[]");
  });

  test("it fits in the width, or it is laid out", () => {
    const fits = `['${"x".repeat(BEAUTIFY_WIDTH - 4)}']`;
    expect(fits.length).toBe(BEAUTIFY_WIDTH);
    expect(text(fits)).toBe(fits);
    const over = `['${"x".repeat(BEAUTIFY_WIDTH - 3)}']`;
    expect(text(over)).toBe(`[\n  '${"x".repeat(BEAUTIFY_WIDTH - 3)}'\n]`);
  });

  test("nested lists and maps are indented under their entry; short ones inside stay inline", () => {
    const nested =
      "{'lines': [{'sku': trigger.item, 'quantity': trigger.quantity, 'price': quote.unit_price}, {'sku': 'shipping', 'quantity': 1}], 'tags': ['a', 'b']}";
    expect(text(nested)).toBe(
      [
        "{",
        "  'lines': [",
        "    {",
        "      'sku': trigger.item,",
        "      'quantity': trigger.quantity,",
        "      'price': quote.unit_price",
        "    },",
        "    {'sku': 'shipping', 'quantity': 1}",
        "  ],",
        "  'tags': ['a', 'b']",
        "}",
      ].join("\n"),
    );
  });

  test("beautifying twice gives the same text", () => {
    for (const one of [
      DETAIL,
      "{'a': [1, 2, 3], 'b': {'c': trigger.items.map(x, {'id': x.id, 'name': x.name, 'price': x.price})}}",
      "size([1, 2]) > 0 && trigger.kind in ['one', 'two', 'three', 'four', 'five', 'six', 'seven']",
      "{\n  // who\n  'clinic': trigger.clinic, // where\n  'item': trigger.item\n  // the end\n}",
    ]) {
      const once = text(one);
      expect(text(once)).toBe(once);
    }
  });

  test("strings with brackets, commas and comment marks in them are kept as written", () => {
    const strings =
      "{'braces': '{a, b}', 'quote': \"it's [x]\", 'raw': r'\\d+, // no', 'triple': '''a, {b}''', 'more': 'and the rest'}";
    expect(text(strings)).toBe(
      [
        "{",
        "  'braces': '{a, b}',",
        "  'quote': \"it's [x]\",",
        "  'raw': r'\\d+, // no',",
        "  'triple': '''a, {b}''',",
        "  'more': 'and the rest'",
        "}",
      ].join("\n"),
    );
  });

  test("operators, ?. and orValue(), calls and indexes are kept as written", () => {
    const kept =
      "{'total': (quote.?amount.orValue('$0')), 'first': trigger.items[0].name, 'count': size(trigger.items) * 2}";
    expect(text(kept)).toBe(
      [
        "{",
        "  'total': (quote.?amount.orValue('$0')),",
        "  'first': trigger.items[0].name,",
        "  'count': size(trigger.items) * 2",
        "}",
      ].join("\n"),
    );
    // Not a literal: left alone, spaces and all.
    expect(text("a  +  b[ 0 ]")).toBe("a  +  b[ 0 ]");
  });

  test("a literal inside a call or a condition is laid out from the line it starts on", () => {
    expect(
      text(
        "trigger.urgent ? {'level': 'high', 'who': trigger.clinic, 'what': trigger.item} : {'level': 'low'}",
      ),
    ).toBe(
      [
        "trigger.urgent ? {",
        "  'level': 'high',",
        "  'who': trigger.clinic,",
        "  'what': trigger.item",
        "} : {'level': 'low'}",
      ].join("\n"),
    );
  });

  test("comments are kept: on their own line before an entry, or after it on its line", () => {
    const commented =
      "{// who\n'clinic': trigger.clinic, // where it is\n'item': trigger.item,\n// left over\n}";
    expect(text(commented)).toBe(
      [
        "{",
        "  // who",
        "  'clinic': trigger.clinic, // where it is",
        "  'item': trigger.item",
        "  // left over",
        "}",
      ].join("\n"),
    );
  });

  test("an expression that does not parse is not changed, and the reason is given", () => {
    const broken = beautifyExpression("{'a': 1");
    expect(broken.ok).toBe(false);
    expect(broken.ok ? "" : broken.reason).toMatch(/RBRACE|EOF|\}/);
  });

  test("an empty expression, and one with nothing to lay out, are as they were", () => {
    expect(text("")).toBe("");
    expect(text("trigger.quantity > 10")).toBe("trigger.quantity > 10");
  });
});

describe("beautifyJson", () => {
  const json = (value: string) => {
    const result = beautifyJson(value);
    if (!result.ok) throw new Error(result.reason);
    return result.text;
  };

  test("lays JSON out as JSON.stringify does, with two spaces", () => {
    const schema = {
      type: "object",
      properties: { quantity: { type: "integer", minimum: 1 }, tags: { type: "array" } },
      required: ["quantity"],
      additionalProperties: false,
      examples: [{}, []],
    };
    expect(json(JSON.stringify(schema))).toBe(JSON.stringify(schema, null, 2));
  });

  test("keeps numbers, escapes and strings with brackets as written", () => {
    expect(json('{"a":1.50,"b":"x, {y}: [z] \\" q","c":1e3}')).toBe(
      '{\n  "a": 1.50,\n  "b": "x, {y}: [z] \\" q",\n  "c": 1e3\n}',
    );
  });

  test("twice gives the same", () => {
    const once = json('{"a":[1,{"b":2}],"c":{}}');
    expect(json(once)).toBe(once);
  });

  test("text that is not JSON is not changed, and the reason is given", () => {
    const broken = beautifyJson('{"a": }');
    expect(broken.ok).toBe(false);
  });
});
