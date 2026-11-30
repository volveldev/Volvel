import { expect, test } from "vitest";
import { pasteSteps } from "./flowClipboard.ts";
import {
  freeStepName,
  renameFieldInExpression,
  renameFieldInNode,
  renameInExpression,
  renameInNode,
  stepNameProblem,
} from "./flowRename.ts";

test("renaming a field of the start rewrites trigger.<name> and trigger['<name>'], and nothing else", () => {
  expect(
    renameFieldInExpression(
      "trigger.line + trigger['line'] + has(trigger.line) + 'trigger.line' + trigger.lines + quote.line",
      "line",
      "stock",
    ),
  ).toEqual({
    expression:
      "trigger.stock + trigger['stock'] + has(trigger.stock) + 'trigger.line' + trigger.lines + quote.line",
    count: 3,
  });
  // A macro that binds `trigger` for itself reads its own.
  expect(
    renameFieldInExpression("xs.map(trigger, trigger.line) + [trigger.line]", "line", "stock")
      .expression,
  ).toBe("xs.map(trigger, trigger.line) + [trigger.stock]");
  const { node, count } = renameFieldInNode(
    { type: "script", script: "inventory/place-order", inputs: { line: "trigger.line" } },
    "line",
    "stock",
  );
  expect(node.inputs).toEqual({ line: "trigger.stock" });
  expect(count).toBe(1);
});

const rename = (expression: string, from = "quote", to = "price") =>
  renameInExpression(expression, from, to);

test("a short path, a long one, a quoted key and has() are all renamed", () => {
  expect(rename("quote.amount + steps.quote.output.amount + steps['quote'].output.amount")).toEqual(
    {
      expression: "price.amount + steps.price.output.amount + steps['price'].output.amount",
      count: 3,
    },
  );
  expect(rename("has(quote.amount) && quote['amount'] > 1.0 && size(quote.lines) > 0")).toEqual({
    expression: "has(price.amount) && price['amount'] > 1.0 && size(price.lines) > 0",
    count: 3,
  });
});

test("optional access is read as the engine reads it", () => {
  expect(rename("quote.?amount.orValue(0.0) + steps.quote.?output.orValue({}).x")).toEqual({
    expression: "price.?amount.orValue(0.0) + steps.price.?output.orValue({}).x",
    count: 2,
  });
});

test("a name inside a string, a field of that name and another step are left alone", () => {
  expect(
    rename("'quote.amount' + trigger.quote + other.quote + quote2.x + steps.other.quote"),
  ).toEqual({
    expression: "'quote.amount' + trigger.quote + other.quote + quote2.x + steps.other.quote",
    count: 0,
  });
});

test("a name a macro binds for itself is its own, inside that macro only", () => {
  // Its receiver is read outside the macro, its body inside.
  expect(rename("steps.list.map(quote, quote.sku)")).toEqual({
    expression: "steps.list.map(quote, quote.sku)",
    count: 0,
  });
  expect(rename("quote.items.map(quote, quote.sku)")).toEqual({
    expression: "price.items.map(quote, quote.sku)",
    count: 1,
  });
  // After the macro, the name is the step again.
  expect(rename("quote.items.filter(quote, quote.ok).size() == quote.n")).toEqual({
    expression: "price.items.filter(quote, quote.ok).size() == price.n",
    count: 2,
  });
});

test("a node's expressions are all renamed in both forms, and a flow is not left half-renamed", () => {
  const { node, count } = renameInNode(
    {
      type: "set",
      values: { a: "quote.amount", b: "steps.quote.output.amount", c: "'quote.amount'" },
    },
    "quote",
    "price",
  );
  expect(count).toBe(2);
  expect(node.values).toEqual({
    a: "price.amount",
    b: "steps.price.output.amount",
    c: "'quote.amount'",
  });
});

test("a step's name says why it cannot be used, naming the word and a way out", () => {
  expect(stepNameProblem("quote", ["start"])).toBeUndefined();
  for (const word of ["list", "in", "now", "item", "trigger", "index", "event", "steps"]) {
    const why = stepNameProblem(word, []);
    expect(why, word).toContain(`"${word}"`);
    expect(why, word).toContain(`"${word}_step"`);
  }
  expect(stepNameProblem("list", [])).toMatch(/word CEL keeps/);
  expect(stepNameProblem("now", [])).toMatch(/an expression already reads/);
  expect(stepNameProblem("Quote", [])).toMatch(/lowercase/);
  expect(stepNameProblem("quote", ["start", "quote"])).toMatch(/already called quote/);
  expect(stepNameProblem("", [])).toMatch(/needs a name/);
});

test("a new or pasted step never takes a name an expression keeps", () => {
  expect(freeStepName("list", new Set())).toBe("list_step");
  expect(freeStepName("list", new Set(["list_step"]))).toBe("list_step_2");
  expect(freeStepName("run", new Set(["run"]))).toBe("run_2");
  const pasted = pasteSteps(
    {
      volvelFlowSteps: 1,
      steps: [
        { id: "list", position: { x: 0, y: 0 }, node: { type: "set", values: { n: "'x'" } } },
        {
          id: "use",
          position: { x: 0, y: 0 },
          node: { type: "set", values: { a: "list.n", b: "steps.list.output.n" } },
        },
      ],
      edges: [{ from: "list", to: "use" }],
    },
    ["start"],
    { x: 0, y: 0 },
  );
  expect(pasted.renamed).toEqual({ list: "list_step", use: "use" });
  expect(pasted.steps.find((step) => step.id === "use")?.node).toMatchObject({
    values: { a: "list_step.n", b: "steps.list_step.output.n" },
  });
});
