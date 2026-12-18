import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import {
  flowProblems,
  inWords,
  JOIN_PROBLEM,
  manifestProblems,
  type ProblemEdge,
  type ProblemNode,
  problemsAt,
  readDetail,
  withoutTrailingComma,
  writeDetail,
} from "./flow-problems.js";

/**
 * The flow checker the editor draws and the assistant's `draft_flow` reports (#266): one module,
 * so a problem is said the same way in both. The editor's own tests (`FlowEditor.test.tsx`,
 * `FlowSteps.test.tsx`, `FlowEditorWalk.test.tsx`) run through it as well.
 */

type Nodes = Record<string, ProblemNode>;

describe("the flow checker", () => {
  test("Fernhill's inventory/reorder: nothing wrong with it, once its scripts, groups and flows are known", () => {
    const file = parse(
      readFileSync(
        new URL("../../../examples/fernhill/platform/inventory/reorder.flow.yaml", import.meta.url),
        "utf8",
      ),
    ) as { body: { nodes: Nodes; edges: ProblemEdge[] } };
    const { nodes, edges } = file.body;
    const groups = new Set(
      Object.values(nodes).flatMap(
        (node) => (node.approvers as { groups?: string[] } | undefined)?.groups ?? [],
      ),
    );
    const found = flowProblems(nodes, edges, new Map(), groups, undefined);
    expect(found).toEqual({ own: [], manifest: [] });
    // With no group known, its approval says so, at its step.
    const none = problemsAt(nodes, edges, new Map(), new Set());
    for (const problem of none) {
      expect(problem.node).toBeDefined();
      expect(problem.field).toBe("approvers");
    }
  });

  test("the editor's own words, each with its step and field", () => {
    const nodes: Nodes = {
      start: { type: "trigger", trigger: { type: "manual" } },
      pick: { type: "script" },
      lonely: { type: "set", values: { a: "" } },
      only: { type: "join" },
    };
    const edges: ProblemEdge[] = [
      { from: "start", to: "pick" },
      { from: "pick", to: "only" },
    ];
    expect(problemsAt(nodes, edges)).toEqual([
      { message: "pick has no script chosen.", node: "pick", field: "script" },
      { message: "Nothing leads to lonely.", node: "lonely" },
      { message: "lonely has a value with no expression.", node: "lonely", field: "values" },
      { message: JOIN_PROBLEM, node: "only" },
    ]);
    expect(problemsAt({}, [])).toEqual([{ message: "Add a way for the flow to start." }]);
  });

  test("a script's required inputs, read from the form it has", () => {
    const nodes: Nodes = {
      start: { type: "trigger", trigger: { type: "manual" } },
      quote: { type: "script", script: "inventory/quote", inputs: { sku: "'A'" } },
    };
    const specs = new Map([
      [
        "inventory/quote",
        {
          input: {
            properties: { sku: { title: "SKU" }, quantity: { title: "Quantity" } },
            required: ["sku", "quantity"],
          },
        },
      ],
    ]);
    expect(problemsAt(nodes, [{ from: "start", to: "quote" }], specs)).toEqual([
      { message: "quote needs: Quantity.", node: "quote", field: "inputs" },
    ]);
  });

  test("what the manifest's check finds that the editor did not say, once, in words", () => {
    const nodes: Nodes = { start: { type: "trigger", trigger: { type: "manual" } } };
    const edges = [{ from: "start", to: "gone" }];
    const found = manifestProblems(nodes, edges, []);
    expect(found.length).toBeGreaterThan(0);
    for (const one of found) expect(one.message).not.toMatch(/^\/body\//);
  });

  test("an address in a manifest, as a person reads it", () => {
    expect(inWords("/body/nodes/mail/with/to must be text")).toBe("mail, with to: must be text");
    expect(inWords("/body/edges/2 names a step that is not there")).toBe(
      "Connection 3: names a step that is not there",
    );
    expect(inWords("Plain words.")).toBe("Plain words.");
  });

  test("an approval's detail reads and writes back the same map", () => {
    const text = "{'Clinic': trigger.clinic, 'Total': string(trigger.total)}";
    const rows = readDetail(text);
    expect(rows).toEqual([
      { label: "Clinic", value: "trigger.clinic" },
      { label: "Total", value: "string(trigger.total)" },
    ]);
    expect(writeDetail(rows ?? [])).toBe(text);
    expect(readDetail("trigger.detail")).toBeNull();
  });
});

describe("a comma at the end of a detail's value", () => {
  test("comes off with the white space around it", () => {
    for (const [text, kept] of [
      ["", ""],
      ["a", "a"],
      ["a,", "a"],
      ["a ,", "a"],
      ["a , ", "a"],
      [" a,\n", " a"],
      ["a,,", "a,"],
      ["a, b", "a, b"],
      [", ", ""],
      [",", ""],
      ["a ,x", "a ,x"],
      ["  ", "  "],
    ] as const) {
      expect(withoutTrailingComma(text), text).toBe(kept);
    }
  });

  test("a long value is read in under 500 ms", () => {
    const text = `a${" ".repeat(200_000)}b`;
    const start = performance.now();
    const read = withoutTrailingComma(text);
    expect(performance.now() - start).toBeLessThan(500);
    expect(read).toBe(text);
  });
});
