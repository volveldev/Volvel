import { describe, expect, test } from "vitest";
import { checkExpression } from "./flow-check.js";
import { scopeAt } from "./flow-scope.js";
import { checkFlowTypes, flowTypeProblemText } from "./flow-types.js";

const quote = (properties: Record<string, unknown>) => ({
  kind: "script",
  path: "inventory/quote",
  body: { output: { type: "object", properties, required: Object.keys(properties) } },
});
const untyped = { kind: "script", path: "inventory/quote", body: {} };
const flow = (nodes: Record<string, unknown>, edges: unknown[], path = "flows/f") => ({
  kind: "flow",
  path,
  body: { nodes, edges },
});
const place = (input: string) =>
  flow(
    {
      start: { type: "trigger", trigger: { type: "manual" } },
      quote: { type: "script", script: "inventory/quote", input: "trigger" },
      place: { type: "script", script: "inventory/place", input },
    },
    [
      { from: "start", to: "quote" },
      { from: "quote", to: "place" },
    ],
  );
const branch = (when: string) =>
  flow(
    {
      start: { type: "trigger", trigger: { type: "manual" } },
      pick: { type: "branch", cases: [{ name: "a", when }] },
      x: { type: "set", values: { n: "1" } },
    },
    [
      { from: "start", to: "pick" },
      { from: "pick", to: "x", output: "a" },
    ],
  );

describe("checkFlowTypes", () => {
  test("a key the step does not return is an error that names the flow, the field and what exists", () => {
    const found = checkFlowTypes([
      quote({ amount: { type: "string" } }),
      place("steps.quote.output.total"),
    ]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      flow: "flows/f",
      path: "/body/nodes/place/input",
      field: "input",
    });
    expect(found[0]?.message).toMatch(/total/);
    expect(found[0]?.message).toMatch(/amount/);
    expect(found[0]?.message).toMatch(/\(at \d+-\d+\)$/);
    expect(flowTypeProblemText(found[0] as never)).toMatch(
      /^flows\/f \(flow\): \/body\/nodes\/place\/input /,
    );
  });

  test("the same flow with the key restored has none", () => {
    expect(
      checkFlowTypes([quote({ total: { type: "number" } }), place("steps.quote.output.total")]),
    ).toEqual([]);
  });

  test("an untyped script is never refused", () => {
    expect(checkFlowTypes([untyped, place("steps.quote.output.anything.deep")])).toEqual([]);
  });

  test("a branch's when must be true or false", () => {
    expect(checkFlowTypes([untyped, branch('"yes"')])).toHaveLength(1);
    expect(checkFlowTypes([untyped, branch("true")])).toEqual([]);
  });

  test("what ran on the parallel ways into a join is certain after it; a script that lists no properties is untyped", () => {
    const parallel = flow(
      {
        start: { type: "trigger", trigger: { type: "manual" } },
        left: { type: "script", script: "inventory/quote", input: "{}" },
        right: { type: "script", script: "inventory/quote", input: "{}" },
        both: { type: "join" },
        total: { type: "set", values: { sum: "steps.left.output.n + steps.right.output.n" } },
      },
      [
        { from: "start", to: "left" },
        { from: "start", to: "right" },
        { from: "left", to: "both" },
        { from: "right", to: "both" },
        { from: "both", to: "total" },
      ],
    );
    expect(checkFlowTypes([quote({}), parallel])).toEqual([]);
  });

  test("a step that only maybe ran is a warning, never a refusal", () => {
    const body = {
      nodes: {
        start: { type: "trigger", trigger: { type: "manual" } },
        size: { type: "branch", cases: [{ name: "large", when: "true" }] },
        large_path: { type: "set", values: { kind: "'large'" } },
        small_path: { type: "set", values: { kind: "'small'" } },
        together: { type: "join" },
        done: {
          type: "set",
          values: {
            kind: "has(steps.large_path) ? steps.large_path.output.kind : steps.small_path.output.kind",
          },
        },
      },
      edges: [
        { from: "start", to: "size" },
        { from: "size", to: "large_path", output: "large" },
        { from: "size", to: "small_path", output: "otherwise" },
        { from: "large_path", to: "together" },
        { from: "small_path", to: "together" },
        { from: "together", to: "done" },
      ],
    };
    expect(checkFlowTypes([flow(body.nodes, body.edges)])).toEqual([]);
    const scope = scopeAt(body as never, "done", "values/kind");
    const found = checkExpression(body.nodes.done.values.kind, scope).diagnostics;
    expect(found.map((one) => one.severity)).toEqual(["warning"]);
  });

  test("an unguarded read of an optional field of a step is a warning, a key never there is an error", () => {
    const optional = quote({ amount: { type: "string" } });
    optional.body.output.required = [];
    expect(checkFlowTypes([optional, place("steps.quote.output.amount")])).toEqual([]);
    expect(checkFlowTypes([optional, place("steps.quote.output.nope")])).toHaveLength(1);
  });

  test("only limits the flows checked", () => {
    const manifests = [
      quote({ amount: { type: "string" } }),
      place("steps.quote.output.total"),
      { ...place("steps.quote.output.nope"), path: "flows/g" },
    ];
    expect(checkFlowTypes(manifests)).toHaveLength(2);
    expect(checkFlowTypes(manifests, { only: new Set(["flows/g"]) })).toHaveLength(1);
  });

  test("a flow of 200 steps with long expressions checks in well under a second", () => {
    const nodes: Record<string, unknown> = {
      start: { type: "trigger", trigger: { type: "manual" } },
    };
    const edges: unknown[] = [];
    const long = Array.from({ length: 40 }, (_, i) => `'a${i}'`).join(" + ");
    let previous = "start";
    for (let i = 0; i < 199; i++) {
      nodes[`s${i}`] = { type: "set", values: { v: long } };
      edges.push({ from: previous, to: `s${i}` });
      previous = `s${i}`;
    }
    const began = performance.now();
    checkFlowTypes([flow(nodes, edges)]);
    expect(performance.now() - began).toBeLessThan(1000);
  });
});
