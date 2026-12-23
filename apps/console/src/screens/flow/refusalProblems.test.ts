import { describe, expect, test } from "vitest";
import { refusedCount, splitRefusal } from "../../kit/flowRefusal.ts";
import { mergeProblems, refusalProblems, settleKinds } from "./refusalProblems.ts";

const checker = (flow: string, where: string, sentence: string) => ({
  path: `${flow} (flow)`,
  message: `/body/nodes/${where} ${sentence} (at 0-9)`,
});

const nodes = { total: { values: { count: "1", sum: "steps.ghost.output.n" } } };

describe("a refusal read as the flow's problems", () => {
  test("a type error goes to its step and field, without the checker's offsets", () => {
    const { flows, rest } = splitRefusal([
      checker("orders/handle", "total/values/sum", "steps.ghost has no output.n; it returns id"),
      { path: "scripts/x", message: "does not build" },
    ]);
    expect(rest).toEqual([{ path: "scripts/x", message: "does not build" }]);
    const [one] = refusalProblems(flows, "orders/handle", nodes);
    expect(one).toEqual({
      message: 'total, value "sum": steps.ghost has no output.n; it returns id',
      node: "total",
      field: "value-1",
    });
    expect(refusedCount(flows)).toBe("1 type error");
  });

  test("the server's fields are read first, and the text only when they are absent", () => {
    const text = checker("orders/handle", "total/values/sum", "from the text");
    const { flows } = splitRefusal([
      {
        ...text,
        flow: "orders/handle",
        node: "total",
        field: "values/sum",
        range: { start: 0, end: 9 },
        sentence: "from the fields",
      },
      text,
    ]);
    expect(flows.map((one) => [one.node, one.where, one.sentence, one.typed])).toEqual([
      ["total", "values/sum", "from the fields", true],
      ["total", "values/sum", "from the text", true],
    ]);
    expect(flows[0]?.words).toBe("total, values sum: from the fields");
  });

  test("a step with no type, which no field of it shows, is listed with its step", () => {
    const { flows } = splitRefusal([
      {
        path: "orders/handle (flow)",
        message: '/body/nodes/total/type is missing: it must be one of "set", "script"',
      },
    ]);
    expect(refusalProblems(flows, "orders/handle", nodes)).toEqual([
      {
        message: 'total, type: is missing: it must be one of "set", "script"',
        node: "total",
        field: "type",
      },
    ]);
  });

  test("a flow other than the open one is named, with no step to go to", () => {
    const { flows } = splitRefusal([checker("other/flow", "a/input", "wrong")]);
    expect(refusalProblems(flows, "orders/handle", nodes)).toEqual([
      { message: "a, input: wrong", flow: "other/flow" },
    ]);
  });

  test("a problem the editor already lists is not listed twice, nor a repeat of the refusal", () => {
    const { flows } = splitRefusal([
      checker("f", "total/values/sum", "no such key"),
      checker("f", "total/values/sum", "no such key"),
      checker("f", "total/values/count", "another"),
    ]);
    const refused = refusalProblems(flows, "f", nodes);
    const own = [{ message: 'total, value "sum": no such key', node: "total", field: "value-1" }];
    expect(mergeProblems(own, refused).map((one) => one.message)).toEqual([
      'total, value "sum": no such key',
      'total, value "count": another',
    ]);
    // The editor's own wording of the same fault, with the sentence inside it, counts as the same.
    expect(
      mergeProblems([{ message: "total: this says no such key here", node: "total" }], refused).map(
        (one) => one.message,
      ),
    ).toEqual(["total: this says no such key here", 'total, value "count": another']);
  });

  test("counts errors that are not about an expression as errors", () => {
    const { flows } = splitRefusal([
      { path: "f (flow)", message: "/body/nodes/a no trigger leads to this node" },
    ]);
    expect(refusedCount(flows)).toBe("1 error");
    expect(flows[0]?.node).toBe("a");
  });
});

describe("a refusal counts each mistake once, by its kind", () => {
  const evaluator = (where: string, said: string) => ({
    path: "f (flow)",
    message: `/body/nodes/${where} is not a valid expression: ${said}`,
  });
  const typed = { total: { values: { count: "1", sum: "1.0 + 'a'" } } };

  test("an expression the evaluator refuses and the editor's check finds is one line, and a type error", () => {
    const flows = settleKinds(
      splitRefusal([evaluator("total/values/sum", "no such overload: double + string")]).flows,
      "f",
      typed,
    );
    expect(refusedCount(flows)).toBe("1 type error");
    // The editor's own check of the same field says it in its words: the refusal adds no line.
    const own = [
      { message: "total: no operator + takes a number and text", node: "total", field: "value-1" },
    ];
    expect(mergeProblems(own, refusalProblems(flows, "f", typed))).toEqual(own);
  });

  test("one that does not parse is said so, whoever found it", () => {
    const broken = { total: { values: { count: "1", sum: "1 +" } } };
    const flows = settleKinds(
      splitRefusal([evaluator("total/values/sum", "Unexpected token: EOF")]).flows,
      "f",
      broken,
    );
    expect(refusedCount(flows)).toBe("1 expression that does not parse");
    const { flows: checked } = splitRefusal([
      checker("f", "total/values/sum", "this is not a complete expression: Unexpected token: EOF"),
    ]);
    expect(refusedCount(checked)).toBe("1 expression that does not parse");
    // In plain words since #220.
    const { flows: plain } = splitRefusal([
      checker("f", "total/values/sum", '"+" needs a value after it'),
    ]);
    expect(refusedCount(plain)).toBe("1 expression that does not parse");
  });

  test("the same field named twice is one mistake, and kinds are counted apart", () => {
    const flows = settleKinds(
      splitRefusal([
        evaluator("total/values/sum", "no such overload: double + string"),
        checker("f", "total/values/sum", "no operator + takes a number and text"),
        { path: "f (flow)", message: "/body/nodes/total no trigger leads to this node" },
      ]).flows,
      "f",
      typed,
    );
    expect(refusedCount(flows)).toBe("1 type error and 1 other error");
  });
});

test("a long refusal is read in under 500 ms", () => {
  const message = `/body/nodes/total/values/sum x${" ".repeat(200_000)}y`;
  const start = performance.now();
  const { flows } = splitRefusal([{ path: "orders/handle (flow)", message }]);
  expect(performance.now() - start).toBeLessThan(500);
  expect(flows[0]?.typed).toBe(false);
  expect(flows[0]?.node).toBe("total");
});
