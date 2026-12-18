import { describe, expect, test } from "vitest";
import { checkFlow, type FlowBody } from "./flow.js";
import { checkExpression, MAX_EXPRESSION_LENGTH } from "./flow-check.js";
import { type ScopeType, scopeAt } from "./flow-scope.js";

/**
 * Names an author writes are looked up only among what is there: a name every object inherits
 * (`constructor`, `valueOf`, `__proto__`) is a name like any other that is not there, and a check
 * answers it with a problem in words, never with an error of its own.
 */

/** The names a plain object answers though nothing put them there. */
const INHERITED = [
  "constructor",
  "valueOf",
  "toString",
  "toLocaleString",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "__proto__",
  "__defineGetter__",
  "__lookupGetter__",
];

/** A start, a typed step, and the step an expression is written in. JSON, as a saved flow is. */
const flow: FlowBody = JSON.parse(`{
  "nodes": {
    "go": { "type": "trigger", "trigger": { "type": "manual", "input": {
      "type": "object",
      "properties": {
        "quantity": { "type": "integer" },
        "item": { "type": "string" },
        "tags": { "type": "array", "items": { "type": "string" } },
        "nested": { "type": "object", "properties": { "a": { "type": "string" } } },
        "__proto__": { "type": "string" }
      },
      "required": ["quantity"]
    } } },
    "quote": { "type": "script", "script": "inventory/quote" },
    "here": { "type": "set", "values": { "y": "1" } }
  },
  "edges": [{ "from": "go", "to": "quote" }, { "from": "quote", "to": "here" }]
}`);
const QUOTE = {
  type: "object",
  properties: { total: { type: "integer" }, amount: { type: "string" } },
  required: ["total"],
};
const scope = scopeAt(flow, "here", "values/y", {
  scriptOutput: (path) => (path === "inventory/quote" ? QUOTE : undefined),
});
/** What a caller may ask the result to be. "int" is no kind of the scope, as a caller in plain JavaScript may still ask. */
const EXPECT = [undefined, "bool", "string", "int"] as unknown as (
  | NonNullable<Parameters<typeof checkExpression>[2]>["expect"]
  | undefined
)[];

/** Each way an expression reads a name. */
const placings = (name: string) => [
  name,
  `${name}(1)`,
  `trigger.${name}`,
  `trigger.?${name}`,
  `has(trigger.${name})`,
  `trigger.nested.${name}`,
  `trigger.item.${name}()`,
  `steps.${name}`,
  `steps.?${name}`,
  `steps.${name}.output`,
  `steps.quote.output.${name}`,
  `steps.quote.${name}`,
  `quote.${name}`,
  `go.${name}`,
  `now.${name}`,
  `{'${name}': 1}.${name}`,
  `trigger.tags.map(t, t.${name})`,
  `[1].exists(${name}, ${name} > 0)`,
];

/** Some of the seeds of the CEL fuzz harness: what authors write, finished and not. */
const SEEDS = [
  "steps.quote.output.totl",
  "quote.totl",
  "trigger.itm",
  "steps['quote'].output['totl']",
  "trigger.?line.orValue('')",
  "has(trigger.opt) ? trigger.opt : ''",
  "steps.?approve.?output.?total.orValue(0)",
  "steps.quote.error.message",
  "trigger.quantity in [1, 2]",
  "trigger.item == null",
  "other.list.map(i, i.z + 1)",
  "trigger.item.matches('(a+)+$')",
  "a.b.",
  "[1,",
  "x ? y",
  "a..b",
  "trigger.?",
  "steps.",
  "startsWith(",
  "trigger.clinic in ['northside', 'h",
  "{'a': 1, 'b': ",
  "",
  "(".repeat(300),
  "a".repeat(MAX_EXPRESSION_LENGTH + 1),
];

describe("names every object inherits are names like any other", () => {
  const expressions = [...INHERITED.flatMap(placings), ...SEEDS];

  test.each(expressions)("%s is checked without an error", (expression) => {
    for (const wanted of EXPECT) {
      const result = checkExpression(expression, scope, wanted ? { expect: wanted } : {});
      for (const one of result.diagnostics) {
        expect(["error", "warning"]).toContain(one.severity);
        expect(one.message.length).toBeGreaterThan(0);
        expect(one.range.start).toBeGreaterThanOrEqual(0);
        expect(one.range.end).toBeLessThanOrEqual(Math.max(expression.length, 1));
      }
    }
  });

  test.each(["valueOf", "toString", "constructor", "trigger.constructor", "steps.toString"])(
    "%s is not there, and the problem says so",
    (expression) => {
      const { diagnostics } = checkExpression(expression, scope);
      expect(diagnostics.map((one) => one.severity)).toContain("error");
      expect(diagnostics.map((one) => one.message).join(" ")).toMatch(
        /is not there|has no|no step/,
      );
    },
  );

  test("a property named __proto__ is the start's own, and is read as one", () => {
    const { diagnostics } = checkExpression("trigger.?__proto__.orValue('') + 'a'", scope);
    expect(diagnostics).toEqual([]);
  });

  test("the keys of an object written for a shape are looked up among its own fields", () => {
    const shape: ScopeType = {
      kind: "object",
      fields: { total: { type: { kind: "double" }, optional: false } },
      open: false,
    };
    for (const name of INHERITED) {
      const { diagnostics } = checkExpression(`{'total': 1.0, '${name}': 'a'}`, scope, { shape });
      expect(diagnostics.map((one) => one.code)).toContain("unknown_key");
    }
  });

  test("an edge from or to a step named like an inherited name names no step", () => {
    const body: FlowBody = {
      ...flow,
      edges: [...flow.edges, { from: "constructor", to: "toString" }],
    };
    expect(checkFlow(body)).toEqual(
      expect.arrayContaining([
        { path: "/body/edges/2/from", message: 'there is no node "constructor"' },
        { path: "/body/edges/2/to", message: 'there is no node "toString"' },
      ]),
    );
  });
});
