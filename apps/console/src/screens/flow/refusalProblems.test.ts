import { describe, expect, test } from "vitest";
import { refusedCount, splitRefusal } from "../../kit/flowRefusal.ts";
import { fieldOfRefusal, mergeProblems, refusalProblems } from "./refusalProblems.ts";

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

  test("a flow other than the open one is named, with no step to go to", () => {
    const { flows } = splitRefusal([checker("other/flow", "a/input", "wrong")]);
    expect(refusalProblems(flows, "orders/handle", nodes)).toEqual([
      { message: "a, input: wrong", flow: "other/flow" },
    ]);
  });

  test("the field of each place the checker names", () => {
    const all = { s: { values: { a: "", b: "" }, headers: { x: "" } } };
    expect(fieldOfRefusal(all, "s", "values/b")).toBe("value-1");
    expect(fieldOfRefusal(all, "s", "headers/x")).toBe("value-0");
    expect(fieldOfRefusal(all, "s", "inputs/to")).toBe("input-to");
    expect(fieldOfRefusal(all, "s", "cases/2/when")).toBe("when-2");
    expect(fieldOfRefusal(all, "s", "items")).toBe("items");
    expect(fieldOfRefusal(all, "s", undefined)).toBeUndefined();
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
