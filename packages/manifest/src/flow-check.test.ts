import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Environment } from "@marcbachmann/cel-js";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import type { FlowBody, FlowNode } from "./flow.js";
import { flowExpressions } from "./flow.js";
import {
  checkExpression,
  completionsAt,
  type Diagnostic,
  MAX_EXPRESSION_LENGTH,
  orList,
} from "./flow-check.js";
import type { SchemaContext } from "./flow-schemas.js";
import { type FlowScope, schemaToScopeType, scopeAt, scopeAtPath } from "./flow-scope.js";

// --- fixtures ---------------------------------------------------------------------------------

const manual = (properties: Record<string, object>, required: string[]): FlowNode => ({
  type: "trigger",
  trigger: { type: "manual", input: { type: "object", properties, required } },
});

/** What `inventory/quote` returns (Fernhill's own, examples/fernhill/src/scripts.ts). */
const QUOTE = {
  type: "object",
  properties: {
    unit_price: { type: "integer", description: "The price of one, in cents." },
    total: { type: "integer", description: "The whole price, in cents." },
    amount: { type: "string", description: "The total as text.", examples: ["$378.00"] },
    needs_approval: { type: "boolean", description: "Whether a manager must approve it." },
    lead_days: { type: "integer", description: "How many days it takes to arrive." },
  },
  required: ["unit_price", "total", "amount", "needs_approval", "lead_days"],
};

const context: SchemaContext = {
  scriptOutput: (path) => (path === "inventory/quote" ? QUOTE : undefined),
};

const script = (path: string): FlowNode => ({ type: "script", script: path });
const set: FlowNode = { type: "set", values: { y: "1" } };

/** One start, then a typed step, then the step an expression is written in. */
const single: FlowBody = {
  nodes: {
    go: manual(
      {
        quantity: { type: "integer" },
        item: { type: "string" },
        name: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        nested: { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
        opt: { type: "string" },
        flag: { type: "boolean" },
      },
      ["quantity", "item", "name", "tags", "nested", "flag"],
    ),
    quote: script("inventory/quote"),
    here: set,
  },
  edges: [
    { from: "go", to: "quote" },
    { from: "quote", to: "here" },
  ],
};
const singleScope = scopeAt(single, "here", "values/y", context);

/** A start whose `clinic` takes three values. */
const CLINICS = { type: "string", enum: ["northside", "riverside", "hilltop"] };
const valuesScope = scopeAt(
  {
    nodes: {
      go: manual({ clinic: CLINICS, nearby: CLINICS, name: { type: "string" } }, [
        "clinic",
        "name",
      ]),
      here: set,
    },
    edges: [{ from: "go", to: "here" }],
  },
  "here",
  "values/y",
  context,
);

/** Two starts: `low` sends `line`, `by_hand` sends `quantity`. */
const starts: FlowBody = {
  nodes: {
    low: manual({ sku: { type: "string" }, line: { type: "string" } }, ["sku", "line"]),
    by_hand: manual({ sku: { type: "string" }, quantity: { type: "integer" } }, [
      "sku",
      "quantity",
    ]),
    here: set,
  },
  edges: [
    { from: "low", to: "here" },
    { from: "by_hand", to: "here" },
  ],
};
const startsScope = scopeAt(starts, "here", "values/y", context);

/** `go` fans out to `a` and `b`, which do not lead to each other. */
const fan: FlowBody = {
  nodes: { go: manual({}, []), a: set, b: script("inventory/quote") },
  edges: [
    { from: "go", to: "a" },
    { from: "go", to: "b" },
  ],
};

/** A branch: `approve` is on one way to `place`, not the other. */
const branched: FlowBody = {
  nodes: {
    go: manual({}, []),
    quote: script("inventory/quote"),
    route: { type: "branch", cases: [{ name: "large", when: "true" }] } as FlowNode,
    approve: script("inventory/quote"),
    place: set,
  },
  edges: [
    { from: "go", to: "quote" },
    { from: "quote", to: "route" },
    { from: "route", to: "approve", output: "large" },
    { from: "route", to: "place", output: "otherwise" },
    { from: "approve", to: "place" },
  ],
};

/** `quote` fails into `handler`. */
const failing: FlowBody = {
  nodes: { go: manual({}, []), quote: script("inventory/quote"), handler: set },
  edges: [
    { from: "go", to: "quote" },
    { from: "quote", to: "handler", error: true },
  ],
};

const errors = (list: Diagnostic[]) => list.filter((one) => one.severity === "error");
const check = (expression: string, scope: FlowScope = singleScope, expect?: "bool") =>
  checkExpression(expression, scope, expect ? { expect } : {});
const messages = (expression: string, scope: FlowScope = singleScope) =>
  check(expression, scope).diagnostics.map((one) => one.message);
const only = (expression: string, scope: FlowScope = singleScope): Diagnostic => {
  const found = check(expression, scope).diagnostics;
  expect(found, expression).toHaveLength(1);
  return found[0] as Diagnostic;
};
const textOf = (expression: string, range: { start: number; end: number }) =>
  expression.slice(range.start, range.end);

// --- the spike's fixture file ----------------------------------------------------------------

describe("the spike's fixtures: the engine, and the checker against it", () => {
  const file = JSON.parse(
    readFileSync(new URL("../src/flow-check.fixtures.json", import.meta.url), "utf8"),
  ) as {
    cases: {
      expression: string;
      engine: "runs" | "throws";
      check: "clean" | "warning" | "error";
      code?: string;
    }[];
  };
  // The engine's own environment: every name is a dyn, optional types are on.
  const engine = new Environment({
    unlistedVariablesAreDyn: true,
    homogeneousAggregateLiterals: false,
    enableOptionalTypes: true,
  });
  const quote = {
    unit_price: 63,
    total: 37800,
    amount: "$378.00",
    needs_approval: true,
    lead_days: 3,
  };
  const data = {
    trigger: {
      quantity: 6,
      item: "item",
      name: "Ada",
      tags: ["a", "b"],
      nested: { a: "x" },
      flag: true,
    },
    steps: { quote: { output: quote } },
    quote,
  };
  const runs = (expression: string): boolean => {
    try {
      engine.evaluate(expression, data);
      return true;
    } catch {
      return false;
    }
  };

  test("there are fixtures, and each is as marked", () => {
    expect(file.cases.length).toBeGreaterThan(60);
    for (const one of file.cases) {
      expect(runs(one.expression), `the engine on ${one.expression}`).toBe(one.engine === "runs");
    }
  });

  test("the checker says what the fixture says, with that code", () => {
    for (const one of file.cases) {
      const found = check(one.expression).diagnostics;
      if (one.check === "clean") {
        expect(found, one.expression).toEqual([]);
        continue;
      }
      const wanted = found.filter((diagnostic) => diagnostic.severity === one.check);
      expect(
        wanted.map((diagnostic) => diagnostic.code),
        one.expression,
      ).toContain(one.code);
      if (one.check === "warning") expect(errors(found), one.expression).toEqual([]);
    }
  });

  test("whatever the engine runs is never an error", () => {
    for (const one of file.cases) {
      if (one.engine === "runs") expect(errors(check(one.expression).diagnostics)).toEqual([]);
    }
  });
});

// --- the messages -----------------------------------------------------------------------------

describe("each message names the step, the field and what exists", () => {
  const table: [string, string, FlowScope][] = [
    ["unknown key on a step's output", "steps.quote.output.totl", singleScope],
    ["the same by the short name", "quote.totl", singleScope],
    ["unknown key on the start", "trigger.itm", singleScope],
    ["a field that is not always there", "trigger.opt", singleScope],
    ["a start that does not send it", "trigger.line", startsScope],
    ["another start's field", "trigger.quantity", startsScope],
    ["not yet run, by steps", "steps.b.output", scopeAt(fan, "a", "values/y", context)],
    ["not yet run, by name", "b.total", scopeAt(fan, "a", "values/y", context)],
    [
      "a step that ran on some ways",
      "steps.approve.output.total",
      scopeAt(branched, "place", "values/y", context),
    ],
    [
      "a short name that ran on some ways",
      "approve.total",
      scopeAt(branched, "place", "values/y", context),
    ],
    [
      "output on the error path",
      "steps.quote.output.total",
      scopeAt(failing, "handler", "values/y", context),
    ],
    ["no step of that name", "steps.qoute.output", singleScope],
    ["a name that is not there", "quoet.total", singleScope],
    ["item outside a For each", "item", singleScope],
    ["text added to a number", "quote.total + 'a'", singleScope],
    ["a whole number added to a decimal", "quote.total + 1", singleScope],
    ["a field of text", "trigger.item.length", singleScope],
    ["text where true or false is needed", "trigger.item && true", singleScope],
    ["a function on the wrong type", "trigger.quantity.startsWith('a')", singleScope],
    ["an optional value compared", "trigger.?opt == 'a'", singleScope],
    ["a function that is not there", "nothing(1)", singleScope],
    ["a syntax error", "trigger.", singleScope],
  ];
  const got = table.map(([, expression, scope]) => [expression, messages(expression, scope)[0]]);

  test("the table, as the author reads it", () => {
    expect(got).toEqual([
      [
        "steps.quote.output.totl",
        'quote returns unit_price, total, amount, needs_approval and lead_days; it has no "totl". Did you mean "total"?',
      ],
      [
        "quote.totl",
        'quote returns unit_price, total, amount, needs_approval and lead_days; it has no "totl". Did you mean "total"?',
      ],
      [
        "trigger.itm",
        'trigger has quantity, item, name, tags, nested, opt and flag; it has no "itm". Did you mean "item"?',
      ],
      [
        "trigger.opt",
        "trigger.opt is not always there. Write trigger.?opt, or check has(trigger.opt) first",
      ],
      [
        "trigger.line",
        'by_hand does not send "line": only low does. Write trigger.?line, or check has(trigger.line) first',
      ],
      [
        "trigger.quantity",
        'low does not send "quantity": only by_hand does. Write trigger.?quantity, or check has(trigger.quantity) first',
      ],
      ["steps.b.output", '"b" has not run at this point: nothing leads from it to here'],
      ["b.total", '"b" has not run at this point: nothing leads from it to here'],
      [
        "steps.approve.output.total",
        'step "approve" ran on some of the ways to here, not all. Write steps.?approve, or check has(steps.approve) first',
      ],
      [
        "approve.total",
        "approve did not run on every path that leads here, so it may not be there. Check has(steps.approve) first, or write steps.?approve",
      ],
      [
        "steps.quote.output.total",
        "steps.quote.output is not there on the error path; use steps.quote.error.message",
      ],
      [
        "steps.qoute.output",
        'there is no step called "qoute" before this one. The steps that have run are go and quote. Did you mean "quote"?',
      ],
      [
        "quoet.total",
        '"quoet" is not there. Here you can use trigger, now, go, quote and steps. Did you mean "quote"?',
      ],
      [
        "item",
        '"item" is only there in the input of a For each step, where it is the item being worked on',
      ],
      ["quote.total + 'a'", "quote.total is a number; text cannot be added to it"],
      [
        "quote.total + 1",
        'quote.total is a number and 1 is a whole number, and "+" cannot mix them. Numbers from steps are decimals: write 1.0 instead of 1, or convert with int(...)',
      ],
      ["trigger.item.length", 'trigger.item is text; it has no "length"'],
      ["trigger.item && true", 'trigger.item is text; "&&" needs true or false'],
      [
        "trigger.quantity.startsWith('a')",
        "trigger.quantity is a number; startsWith() works on text",
      ],
      [
        "trigger.?opt == 'a'",
        "trigger.?opt gives an optional value, which cannot be compared with text. End it with .orValue(a value to use when it is not there)",
      ],
      [
        "nothing(1)",
        "there is no function called nothing. The functions are listed in the reference's page on expressions",
      ],
      ["trigger.", '"trigger." needs a name after the dot'],
    ]);
  });

  test("the unreachable branches of the table (a step ran on some ways) are warnings: a path that reaches it may always have it", () => {
    expect(
      only("steps.approve.output.total", scopeAt(branched, "place", "values/y", context)).severity,
    ).toBe("warning");
  });
});

// --- ranges -----------------------------------------------------------------------------------

describe("ranges line up with the original text", () => {
  test("an unknown key is underlined at the key", () => {
    const expression = "steps.quote.output.totl + 1.0";
    const found = only(expression);
    expect(textOf(expression, found.range)).toBe("totl");
  });

  test("an optional field is underlined at the field", () => {
    const expression = "'x' + trigger.opt";
    expect(textOf(expression, only(expression).range)).toBe("opt");
  });

  test("a quoted key is underlined inside its quotes", () => {
    const expression = "steps['quote'].output['totl']";
    expect(textOf(expression, only(expression).range)).toBe("totl");
  });

  test("an unknown name is underlined at the name", () => {
    const expression = "1.0 + quoet.total";
    expect(textOf(expression, only(expression).range)).toBe("quoet");
  });

  test("an operator mistake is underlined across its operands", () => {
    const expression = "trigger.flag && trigger.item";
    const found = check(expression).diagnostics;
    expect(textOf(expression, (found[0] as Diagnostic).range)).toBe("trigger.item");
  });

  test("a syntax error has a width to underline", () => {
    const found = only("trigger.");
    expect(found.code).toBe("syntax");
    expect(found.range.end).toBeGreaterThan(found.range.start);
    expect(found.range.end).toBeLessThanOrEqual("trigger.".length);
  });

  test("every diagnostic of a table is inside the text", () => {
    for (const expression of ["quote.totl + trigger.itm", "trigger.item + 1 + quote.nope", "(("]) {
      for (const one of check(expression).diagnostics) {
        expect(one.range.start).toBeGreaterThanOrEqual(0);
        expect(one.range.end).toBeLessThanOrEqual(expression.length);
      }
    }
  });
});

// --- more than one mistake --------------------------------------------------------------------

describe("every mistake is reported, not the first", () => {
  test("three mistakes in one expression", () => {
    const found = check("quote.totl + trigger.itm + (trigger.item + 1)").diagnostics;
    expect(found.map((one) => one.code).sort()).toEqual([
      "type_mismatch",
      "unknown_key",
      "unknown_key",
    ]);
  });
});

// --- guards -----------------------------------------------------------------------------------

describe("guards and optional access", () => {
  test("has() guards what follows it, and trigger.line alone is a start that does not send it", () => {
    expect(check("has(trigger.line) && trigger.line == 'a'", startsScope).diagnostics).toEqual([]);
    expect(only("trigger.line", startsScope).code).toBe("start_missing");
    expect(check("trigger.?line.orValue('')", startsScope).diagnostics).toEqual([]);
  });

  test("a typed start that does not send a field is an error, naming both", () => {
    const found = only("trigger.line", startsScope);
    expect(found.severity).toBe("error");
    expect(found.message).toContain('by_hand does not send "line": only low does');
  });

  test("a field every typed start sends, but one declares optional, stays a warning", () => {
    const both: FlowBody = {
      nodes: {
        a: manual({ sku: { type: "string" }, note: { type: "string" } }, ["sku"]),
        b: manual({ sku: { type: "string" }, note: { type: "string" } }, ["sku", "note"]),
        here: set,
      },
      edges: [
        { from: "a", to: "here" },
        { from: "b", to: "here" },
      ],
    };
    const found = only("trigger.note", scopeAt(both, "here", "values/y", context));
    expect(found.code).toBe("optional_field");
    expect(found.severity).toBe("warning");
  });

  test("an untyped start never makes it an error", () => {
    const loose: FlowBody = {
      nodes: {
        low: manual({ sku: { type: "string" }, line: { type: "string" } }, ["sku", "line"]),
        any: { type: "trigger", trigger: { type: "manual" } } as FlowNode,
        here: set,
      },
      edges: [
        { from: "low", to: "here" },
        { from: "any", to: "here" },
      ],
    };
    expect(check("trigger.line", scopeAt(loose, "here", "values/y", context)).diagnostics).toEqual(
      [],
    );
  });

  test("a map is read against the object it must be: a missing required key is an error, an extra key a warning", () => {
    const shape = schemaToScopeType({
      type: "object",
      properties: { sku: { type: "string" }, total: { type: "number" } },
      required: ["sku", "total"],
    });
    const found = checkExpression("{'sku': 'a', 'extra': 1}", singleScope, { shape }).diagnostics;
    expect(found.map((one) => [one.code, one.severity])).toEqual([
      ["unknown_key", "warning"],
      ["missing_key", "error"],
    ]);
    expect(checkExpression("{'sku': 'a', 'total': 1}", singleScope, { shape }).diagnostics).toEqual(
      [],
    );
    expect(checkExpression("trigger", singleScope, { shape }).diagnostics).toEqual([]);
  });

  test("a guard does not leak out of its side", () => {
    expect(
      check("trigger.opt == 'a' && has(trigger.opt)").diagnostics.map((one) => one.code),
    ).toEqual(["optional_field"]);
    expect(
      check("has(trigger.opt) || trigger.opt == 'a'").diagnostics.map((one) => one.code),
    ).toEqual(["optional_field"]);
  });

  test("a guard of one path does not guard another", () => {
    expect(
      check("has(trigger.opt) && trigger.nope == 'a'").diagnostics.map((one) => one.code),
    ).toEqual(["unknown_key"]);
  });

  test("a guard works in both branches of ?:", () => {
    expect(check("has(trigger.opt) ? trigger.opt : ''").diagnostics).toEqual([]);
    expect(check("has(trigger.opt) ? '' : trigger.opt").diagnostics.map((one) => one.code)).toEqual(
      ["optional_field"],
    );
    expect(check("!has(trigger.opt) ? '' : trigger.opt").diagnostics).toEqual([]);
  });

  test("a step that ran on some ways is guarded by has(steps.x), also by its short name", () => {
    const scope = scopeAt(branched, "place", "values/y", context);
    expect(
      check("has(steps.approve) && steps.approve.output.total > 0", scope).diagnostics,
    ).toEqual([]);
    expect(check("has(steps.approve) && approve.total > 0", scope).diagnostics).toEqual([]);
    expect(check("steps.?approve.?output.?total.orValue(0)", scope).diagnostics).toEqual([]);
  });

  test("a step on the error path: output is guarded, error is there", () => {
    const scope = scopeAt(failing, "handler", "values/y", context);
    expect(check("steps.quote.error.message", scope).diagnostics).toEqual([]);
    expect(only("steps.quote.output", scope).code).toBe("step_error_path");
  });

  test("a step that may have failed has an optional output", () => {
    const both: FlowBody = {
      nodes: { go: manual({}, []), quote: script("inventory/quote"), ok: set, bad: set, end: set },
      edges: [
        { from: "go", to: "quote" },
        { from: "quote", to: "ok" },
        { from: "quote", to: "bad", error: true },
        { from: "ok", to: "end" },
        { from: "bad", to: "end" },
      ],
    };
    const scope = scopeAt(both, "end", "values/y", context);
    const found = only("steps.quote.output.total", scope);
    expect(found.code).toBe("optional_field");
    expect(found.message).toBe(
      "steps.quote.output is not there when the step took its error path. Write steps.quote.?output, or check has(steps.quote.output) first",
    );
    expect(
      check("has(steps.quote.output) && steps.quote.output.total > 0", scope).diagnostics,
    ).toEqual([]);
    expect(check("steps.quote.?output.?total.orValue(0.0)", scope).diagnostics).toEqual([]);
  });
});

// --- equality and numbers ---------------------------------------------------------------------

describe("what the engine runs is not an error", () => {
  test("equality and in across number kinds, and against null", () => {
    for (const expression of [
      "trigger.quantity == 1",
      "trigger.quantity in [1, 2]",
      "trigger.item == null",
      "trigger.quantity == null",
      "null == trigger.item",
      "trigger.name != 'a'",
    ]) {
      expect(check(expression).diagnostics, expression).toEqual([]);
    }
  });

  test("the doubles hint, and a type error", () => {
    const hint = only("trigger.quantity + 1");
    expect(hint.code).toBe("doubles");
    expect(hint.message).toContain("write 1.0 instead of 1");
    const wrong = only("trigger.item + 1");
    expect(wrong.code).toBe("type_mismatch");
    expect(wrong.message).toBe("trigger.item is text; a whole number cannot be added to it");
  });

  test("a start that declares nothing may send anything: no error for what the others send", () => {
    const mixed: FlowBody = {
      nodes: {
        low: { type: "trigger", trigger: { type: "manual" } } as FlowNode,
        by_hand: manual({ sku: { type: "string" } }, ["sku"]),
        here: set,
      },
      edges: [
        { from: "low", to: "here" },
        { from: "by_hand", to: "here" },
      ],
    };
    const scope = scopeAt(mixed, "here", "values/y", context);
    expect(check("trigger.sku", scope).diagnostics).toEqual([]);
  });

  test("anything on an untyped value is never wrong", () => {
    // `inventory/other` has no contract: its output is untyped.
    const open: FlowBody = {
      nodes: { go: manual({}, []), other: script("inventory/other"), here: set },
      edges: [
        { from: "go", to: "other" },
        { from: "other", to: "here" },
      ],
    };
    const scope = scopeAt(open, "here", "values/y", context);
    for (const expression of [
      "other.total + 1",
      "other.a.b.c.startsWith(1)",
      "steps.other.output.total * 'a'",
      "other.x && other.y",
      "other.list.map(i, i.z + 1)",
      "other.?missing.orValue(0) + 1",
    ]) {
      expect(check(expression, scope).diagnostics, expression).toEqual([]);
    }
  });
});

// --- result type ------------------------------------------------------------------------------

describe("what an expression gives", () => {
  test("the type", () => {
    expect(check("quote.total").type).toEqual({ kind: "double" });
    expect(check("quote.amount + 'x'").type).toEqual({ kind: "string" });
    expect(check("quote.needs_approval && true").type).toEqual({ kind: "bool" });
    expect(check("trigger.tags").type).toEqual({ kind: "list", item: { kind: "string" } });
    expect(check("size(trigger.tags)").type).toEqual({ kind: "double" });
    expect(check("trigger.tags.map(t, t + 'x')").type).toEqual({
      kind: "list",
      item: { kind: "string" },
    });
    expect(check("trigger.item == 'a' ? 1.0 : 2.0").type).toEqual({ kind: "double" });
    expect(check("trigger.item == 'a' ? 1.0 : 'b'").type).toBeUndefined();
    expect(check("trigger.?opt.orValue('')").type).toEqual({ kind: "string" });
    expect(check("trigger.").type).toBeUndefined();
  });

  test("a branch's when must give true or false: text is an error, an untyped step is not", () => {
    const text = checkExpression("trigger.item", singleScope, { expect: "bool" });
    expect(text.diagnostics.map((one) => [one.code, one.message])).toEqual([
      ["wrong_result", "this gives text; here it must give true or false"],
    ]);
    expect(
      checkExpression("quote.needs_approval", singleScope, { expect: "bool" }).diagnostics,
    ).toEqual([]);
    expect(
      checkExpression("trigger.quantity > 1", singleScope, { expect: "bool" }).diagnostics,
    ).toEqual([]);
    const open: FlowBody = {
      nodes: { go: manual({}, []), other: script("inventory/other"), here: set },
      edges: [
        { from: "go", to: "other" },
        { from: "other", to: "here" },
      ],
    };
    const scope = scopeAt(open, "here", "values/y", context);
    expect(checkExpression("steps.other.output.ok", scope, { expect: "bool" }).diagnostics).toEqual(
      [],
    );
    expect(checkExpression("other.ok", scope, { expect: "bool" }).diagnostics).toEqual([]);
  });

  test("an optional value is not a boolean", () => {
    const found = checkExpression("trigger.?flag", singleScope, { expect: "bool" }).diagnostics;
    expect(found.map((one) => one.code)).toEqual(["wrong_result"]);
    expect(
      checkExpression("trigger.?flag.orValue(false)", singleScope, { expect: "bool" }).diagnostics,
    ).toEqual([]);
  });

  test("a number is taken where a number is expected, a whole number literal too", () => {
    expect(checkExpression("1", singleScope, { expect: "double" }).diagnostics).toEqual([]);
    expect(
      checkExpression("'a'", singleScope, { expect: "double" }).diagnostics.map((one) => one.code),
    ).toEqual(["wrong_result"]);
  });
});

// --- safety -----------------------------------------------------------------------------------

describe("tenant text", () => {
  test("a 4000-character expression is accepted, a longer one is refused before parsing", () => {
    const ok = `${"1 + ".repeat(999)}1`; // 3997 characters
    expect(ok.length).toBeLessThanOrEqual(MAX_EXPRESSION_LENGTH);
    expect(errors(check(ok).diagnostics).map((one) => one.code)).not.toContain("too_long");
    const long = "x".repeat(MAX_EXPRESSION_LENGTH + 1);
    const found = only(long);
    expect(found.code).toBe("too_long");
    expect(found.message).toBe("an expression is at most 4000 characters; this one has 4001");
    expect(found.range).toEqual({ start: 0, end: 4001 });
  });

  test("an expression at the node limit is read; one over it is refused with a message", () => {
    const within = Array.from({ length: 900 }, () => "1").join("+");
    expect(check(within).diagnostics).toEqual([]);
    const over = Array.from({ length: 1100 }, () => "1").join("+");
    const found = only(over.slice(0, MAX_EXPRESSION_LENGTH));
    expect(found.severity).toBe("error");
    expect(found.code).toBe("too_complex");
  });

  test("a deep expression is refused, not a crash", () => {
    const deep = `${"(".repeat(200)}1${")".repeat(200)}`;
    expect(check(deep).diagnostics.map((one) => one.severity)).toEqual(["error"]);
  });

  test("blank text, and strange text, never throw", () => {
    expect(check("").diagnostics).toEqual([]);
    expect(check("   ").diagnostics).toEqual([]);
    for (const expression of ["'", "}{", "a.b.", "\u0000", "[1,", "x ? y", "a..b", "1 2"]) {
      expect(() => check(expression)).not.toThrow();
      expect(() => completionsAt(expression, expression.length, singleScope)).not.toThrow();
    }
  });

  test("it does not evaluate: matches() with a heavy pattern costs nothing", () => {
    const started = Date.now();
    check("trigger.item.matches('(a+)+$')");
    expect(Date.now() - started).toBeLessThan(500);
  });
});

// --- completion -------------------------------------------------------------------------------

describe("completionsAt", () => {
  const at = (expression: string, scope: FlowScope = singleScope) =>
    completionsAt(expression, expression.length, scope);
  const labels = (list: { label: string }[]) => list.map((one) => one.label);

  test("after steps.quote.output. the five fields with types and descriptions", () => {
    const list = at("steps.quote.output.").filter((one) => one.kind === "field");
    expect(labels(list)).toEqual(["unit_price", "total", "amount", "needs_approval", "lead_days"]);
    expect(list.find((one) => one.label === "total")).toMatchObject({
      type: { kind: "double" },
      description: "The whole price, in cents.",
      insert: ".total",
      replace: { start: 18, end: 19 },
    });
    expect(list.find((one) => one.label === "amount")?.sample).toBe("$378.00");
    expect(list.find((one) => one.label === "needs_approval")?.type).toEqual({ kind: "bool" });
  });

  test("after quote. the same, by the short name", () => {
    expect(labels(at("quote.").filter((one) => one.kind === "field"))).toEqual([
      "unit_price",
      "total",
      "amount",
      "needs_approval",
      "lead_days",
    ]);
  });

  test("after trigger. the starts' fields, the optional ones marked and inserted as .?", () => {
    const list = at("trigger.", startsScope).filter((one) => one.kind === "field");
    expect(labels(list)).toEqual(["sku", "line", "quantity"]);
    expect(list.find((one) => one.label === "sku")).toMatchObject({ insert: ".sku" });
    expect(list.find((one) => one.label === "line")).toMatchObject({
      optional: true,
      insert: ".?line",
    });
    expect(list.find((one) => one.label === "quantity")).toMatchObject({
      optional: true,
      insert: ".?quantity",
    });
  });

  test("a prefix narrows, and a replaced range includes the dot", () => {
    const list = at("1.0 + trigger.qu", singleScope);
    expect(labels(list.filter((one) => one.kind === "field"))).toEqual(["quantity"]);
    expect(list[0]?.replace).toEqual({ start: 13, end: 16 });
  });

  test("after .? every field is inserted with .?", () => {
    const list = at("trigger.?", singleScope).filter((one) => one.kind === "field");
    expect(list.map((one) => one.insert)).toContain(".?item");
  });

  test("after steps. the steps that can be read, and not the ones that have not run", () => {
    const list = at("steps.", scopeAt(branched, "place", "values/y", context));
    expect(list.filter((one) => one.kind === "step").map((one) => [one.label, one.insert])).toEqual(
      [
        ["go", ".go"],
        ["quote", ".quote"],
        ["route", ".route"],
        ["approve", ".?approve"],
      ],
    );
    const fanScope = scopeAt(fan, "a", "values/y", context);
    expect(labels(at("steps.", fanScope))).not.toContain("b");
  });

  test("after steps.x. output and error", () => {
    expect(labels(at("steps.quote.").filter((one) => one.kind === "field"))).toEqual(["output"]);
    const failScope = scopeAt(failing, "handler", "values/y", context);
    expect(labels(at("steps.quote.", failScope).filter((one) => one.kind === "field"))).toEqual([
      "error",
    ]);
  });

  test("at a word start: the roots and step names, the functions and keywords", () => {
    const list = at("");
    expect(list.filter((one) => one.kind === "start").map((one) => one.label)).toEqual(["trigger"]);
    expect(labels(list.filter((one) => one.kind === "step"))).toEqual(
      expect.arrayContaining(["steps", "quote"]),
    );
    expect(labels(list)).toContain("now");
    expect(labels(list.filter((one) => one.kind === "function"))).toContain("size");
    expect(labels(list.filter((one) => one.kind === "keyword"))).toEqual(["true", "false", "null"]);
    expect(labels(at("qu"))).toEqual(["quote"]);
    expect(labels(at("1.0 + tri"))).toEqual(["trigger"]);
  });

  test("after a value of a known type its functions, with what they say", () => {
    const text = at("trigger.item.").filter((one) => one.kind === "function");
    expect(labels(text)).toEqual(expect.arrayContaining(["startsWith", "size", "trim", "split"]));
    expect(text.find((one) => one.label === "startsWith")).toMatchObject({
      type: { kind: "bool" },
      signature: "text.startsWith(prefix)",
      insert: "startsWith(",
    });
    expect(text.find((one) => one.label === "trim")?.insert).toBe("trim()");
    const list = at("trigger.tags.").filter((one) => one.kind === "function");
    expect(labels(list)).toEqual(
      expect.arrayContaining(["map", "filter", "exists", "all", "size"]),
    );
    expect(labels(list)).not.toContain("startsWith");
    expect(labels(at("trigger.quantity.").filter((one) => one.kind === "function"))).toEqual([]);
  });

  test("an optional value offers orValue", () => {
    expect(labels(at("trigger.?opt."))).toContain("orValue");
  });

  test("a syntax error in the middle of typing gives a diagnostic and still gives completions", () => {
    const expression = "trigger.";
    expect(check(expression).diagnostics.map((one) => one.code)).toEqual(["syntax"]);
    expect(labels(at(expression).filter((one) => one.kind === "field"))).toContain("quantity");
    const half = "quote.total + trigger.";
    expect(check(half).diagnostics.map((one) => one.code)).toEqual(["syntax"]);
    expect(labels(at(half))).toContain("item");
  });

  test("in the middle of the text, only what is before the cursor counts", () => {
    const expression = "trigger.ite + 1.0";
    expect(labels(completionsAt(expression, 11, singleScope))).toEqual(["item"]);
  });

  test("inside a string there is nothing to complete", () => {
    expect(at("trigger.item == 'tri")).toEqual([]);
    expect(at("trigger.clinic + 'nor", valuesScope)).toEqual([]);
    expect(at("'a' + \"quo")).toEqual([]);
  });

  test("an open object offers no fields and does not fail", () => {
    const open: FlowBody = {
      nodes: { go: manual({}, []), other: script("inventory/other"), here: set },
      edges: [
        { from: "go", to: "other" },
        { from: "other", to: "here" },
      ],
    };
    const scope = scopeAt(open, "here", "values/y", context);
    expect(at("other.", scope)).toEqual([]);
  });
});

describe("a field's allowed values", () => {
  const at = (expression: string, scope: FlowScope = valuesScope) =>
    completionsAt(expression, expression.length, scope);
  const values = (list: { label: string; kind: string }[]) =>
    list.filter((one) => one.kind === "value").map((one) => one.label);

  test("after == and != the values are offered, quoted, before the names", () => {
    const list = at("trigger.clinic == ");
    expect(values(list)).toEqual(["northside", "riverside", "hilltop"]);
    expect(list[0]).toMatchObject({
      kind: "value",
      insert: "'northside'",
      replace: { start: 18, end: 18 },
      description: "One of the values trigger.clinic takes",
    });
    expect(list.some((one) => one.label === "trigger")).toBe(true);
    expect(values(at("trigger.clinic!='"))).toEqual(["northside", "riverside", "hilltop"]);
    expect(values(at("has(trigger.clinic) && trigger.clinic==ri"))).toEqual(["riverside"]);
  });

  test("a begun quote is kept, and the quote an editor closed is replaced", () => {
    const expression = `trigger.clinic == "hi"`;
    const [one] = completionsAt(expression, expression.length - 1, valuesScope);
    expect(one).toMatchObject({
      label: "hilltop",
      insert: '"hilltop"',
      replace: { start: 18, end: expression.length },
    });
  });

  test("the items of in [ are offered, without those already written", () => {
    expect(values(at("trigger.clinic in ["))).toEqual(["northside", "riverside", "hilltop"]);
    expect(values(at("trigger.clinic in ['northside', "))).toEqual(["riverside", "hilltop"]);
    expect(values(at("trigger.clinic in ['northside', 'h"))).toEqual(["hilltop"]);
  });

  test("an optional field offers them too; free text and other places do not", () => {
    expect(values(at("trigger.?nearby == "))).toEqual(["northside", "riverside", "hilltop"]);
    expect(values(at("trigger.name == "))).toEqual([]);
    expect(values(at("trigger.clinic + "))).toEqual([]);
    expect(values(at("trigger.clinic.size() == "))).toEqual([]);
  });

  test("a literal that is not one of them is a warning, never an error", () => {
    for (const expression of [
      "trigger.clinic == 'eastside'",
      "'eastside' != trigger.clinic",
      "trigger.clinic in ['northside', 'eastside']",
    ]) {
      const { diagnostics } = checkExpression(expression, valuesScope);
      expect(diagnostics).toHaveLength(1);
      const [one] = diagnostics as [Diagnostic];
      expect(one).toMatchObject({ severity: "warning", code: "not_a_value" });
      expect(textOf(expression, one.range)).toBe("'eastside'");
      expect(one.message).toBe(
        'clinic is one of northside, riverside or hilltop, so it is never "eastside"',
      );
    }
    expect(checkExpression("trigger.clinic == 'hilltop'", valuesScope).diagnostics).toEqual([]);
    expect(
      checkExpression("trigger.clinic in ['hilltop', 'riverside']", valuesScope).diagnostics,
    ).toEqual([]);
    expect(checkExpression("trigger.name == 'eastside'", valuesScope).diagnostics).toEqual([]);
  });
});

// --- the examples -----------------------------------------------------------------------------

describe("every flow in examples/ gives no error", () => {
  const found: string[] = [];
  const walk = (dir: URL) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules") continue;
      const path = new URL(`${name}`, dir);
      if (statSync(path).isDirectory()) walk(new URL(`${name}/`, dir));
      else if (name.endsWith(".flow.yaml")) found.push(join(path.pathname));
    }
  };
  walk(new URL("../../../examples/", import.meta.url));

  test("the corpus, with the warnings it has listed here", () => {
    expect(found.length).toBeGreaterThan(0);
    const warnings: string[] = [];
    for (const file of found) {
      const body = parse(readFileSync(file, "utf8")).body as FlowBody;
      for (const { path, expression } of flowExpressions(body)) {
        const scope = scopeAtPath(body, path) as FlowScope;
        const expect_ = /\/cases\/\d+\/when$|\/trigger\/filter$/.test(path) ? "bool" : undefined;
        const result = checkExpression(expression, scope, expect_ ? { expect: expect_ } : {});
        for (const one of result.diagnostics) {
          if (one.severity === "error") {
            throw new Error(`${file} ${path}: ${expression}: ${one.message}`);
          }
          warnings.push(`${file.split("/examples/")[1]} ${path}: ${one.message}`);
        }
      }
    }
    // Each warning of the corpus is listed here. There are none today.
    expect(warnings).toEqual([]);
  });
});

// Fernhill's own `inventory/reorder` has no type mistake: `inventory/quote` returns `total` as well
// as `amount`, and both starts send `line`. The seed is correct, so the checker is shown on copies
// of it that are changed here (decision 0009, Consequences; issue #160).
describe("a copy of Fernhill's reorder flow whose quote has no total", () => {
  const file = new URL(
    "../../../examples/fernhill/platform/inventory/reorder.flow.yaml",
    import.meta.url,
  );
  const body = parse(readFileSync(file, "utf8")).body as FlowBody;
  const without = {
    ...QUOTE,
    properties: Object.fromEntries(
      Object.entries(QUOTE.properties).filter(([name]) => name !== "total"),
    ),
    required: QUOTE.required.filter((name) => name !== "total"),
  };
  const copy: SchemaContext = {
    scriptOutput: (path) => (path === "inventory/quote" ? without : undefined),
  };

  test("the unedited flow with the real contract gives no error", () => {
    for (const { path, expression } of flowExpressions(body)) {
      const scope = scopeAtPath(body, path, context) as FlowScope;
      expect(
        errors(checkExpression(expression, scope).diagnostics),
        `${path}: ${expression}`,
      ).toEqual([]);
    }
  });

  test("the error is at `total` of quote.total, naming what the step returns", () => {
    const wrong = flowExpressions(body).filter((one) => one.expression.includes("quote.total"));
    expect(wrong.map((one) => one.path)).toEqual([
      "/body/nodes/place/inputs/total",
      "/body/nodes/refused/inputs/total",
    ]);
    for (const { path, expression } of wrong) {
      const scope = scopeAtPath(body, path, copy) as FlowScope;
      const found = errors(checkExpression(expression, scope).diagnostics);
      expect(found, path).toHaveLength(1);
      const [one] = found as [Diagnostic];
      expect(textOf(expression, one.range)).toBe("total");
      expect(one.range.start).toBe(expression.indexOf("quote.total") + "quote.".length);
      expect(one.message).toBe(
        'quote returns unit_price, amount, needs_approval and lead_days; it has no "total"',
      );
    }
  });
});

describe("a copy of Fernhill's reorder flow whose by_hand start does not send line", () => {
  const file = new URL(
    "../../../examples/fernhill/platform/inventory/reorder.flow.yaml",
    import.meta.url,
  );
  const events = new URL(
    "../../../examples/fernhill/platform/inventory/low.event.yaml",
    import.meta.url,
  );
  const body = parse(readFileSync(file, "utf8")).body as FlowBody;
  const low = parse(readFileSync(events, "utf8")).body.payload;
  const typed: SchemaContext = {
    ...context,
    eventPayload: (name) => (name === "inventory/low" ? low : undefined),
  };
  const byHand = body.nodes.by_hand as Extract<FlowNode, { type: "trigger" }>;
  const input = (byHand.trigger as unknown as { input: { properties: object; required: string[] } })
    .input;
  const lacking: FlowBody = {
    ...body,
    nodes: {
      ...body.nodes,
      by_hand: {
        ...byHand,
        trigger: {
          ...byHand.trigger,
          input: {
            ...input,
            properties: Object.fromEntries(
              Object.entries(input.properties).filter(([name]) => name !== "line"),
            ),
            required: input.required.filter((name) => name !== "line"),
          },
        },
      } as FlowNode,
    },
  };

  test("the unedited flow, with both starts typed, gives no error", () => {
    for (const { path, expression } of flowExpressions(body)) {
      const scope = scopeAtPath(body, path, typed) as FlowScope;
      expect(
        errors(checkExpression(expression, scope).diagnostics),
        `${path}: ${expression}`,
      ).toEqual([]);
    }
  });

  test("place's trigger.line is refused, naming the start that does not send it", () => {
    const path = "/body/nodes/place/inputs/line";
    const expression = flowExpressions(lacking).find((one) => one.path === path)?.expression ?? "";
    const scope = scopeAtPath(lacking, path, typed) as FlowScope;
    const found = errors(checkExpression(expression, scope).diagnostics);
    expect(found).toHaveLength(1);
    const [one] = found as [Diagnostic];
    expect(textOf(expression, one.range)).toContain("line");
    expect(one.message).toContain('by_hand does not send "line": only low does');
  });
});

describe("the values a text may take, said as a list", () => {
  const timed = (run: () => unknown) => {
    const start = performance.now();
    run();
    return performance.now() - start;
  };
  test("the last two are joined with or", () => {
    for (const [names, said] of [
      [[], ""],
      [["open"], "open"],
      [["open", "closed"], "open or closed"],
      [["open", "closed", "held"], "open, closed or held"],
      [["salt and pepper", "oil"], "salt or pepper and oil"],
      [["oil", "salt and pepper"], "oil or salt and pepper"],
      [["a and b", "c and d", "e"], "a and b, c or d and e"],
      [["a,b", "c"], "a,b or c"],
      [["a", "b,c"], "a and b,c"],
      [["a", "b and c,d"], "a and b and c,d"],
      [["$1", "$&"], "$1 or $&"],
    ] as const) {
      expect(orList([...names]), names.join("|")).toBe(said);
    }
    expect(orList(["open", "closed", "held"])).toBe("open, closed or held");
  });

  test("values of 200 KB are listed in under 500 ms", () => {
    const names = [" and ".repeat(40_000), "b,"];
    expect(timed(() => orList(names))).toBeLessThan(500);
    expect(orList(names)).toBe(`${" and ".repeat(40_000)} and b,`);
  });
});
