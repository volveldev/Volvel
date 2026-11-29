import { describe, expect, test } from "vitest";
import { checkFlow, type FlowBody, flowExpressions, upgradeFlowBody } from "./flow.js";
import { registerPlatformKinds } from "./kinds.js";
import { KindRegistry } from "./registry.js";

const registry = registerPlatformKinds(new KindRegistry());
const manual = { type: "trigger", trigger: { type: "manual" } };

function flow(wait: object, extra: object = {}) {
  return {
    ...extra,
    nodes: { start: manual, pause: { type: "delay", ...wait } },
    edges: [{ from: "start", to: "pause" }],
  };
}
const issues = (body: object) => {
  const result = registry.validateManifest({
    kind: "flow",
    schemaVersion: 1,
    path: "waits",
    workspace: "acme",
    ownership: "code",
    body,
  });
  return result.ok ? [] : result.issues;
};

describe("a flow's direction", () => {
  test("is vertical or horizontal, and optional", () => {
    expect(issues(flow({ seconds: 5 }, { direction: "vertical" }))).toEqual([]);
    expect(issues(flow({ seconds: 5 }, { direction: "horizontal" }))).toEqual([]);
    expect(issues(flow({ seconds: 5 }))).toEqual([]);
  });

  test("refuses anything else, naming where", () => {
    const found = issues(flow({ seconds: 5 }, { direction: "diagonal" }));
    expect(found.length).toBeGreaterThan(0);
    expect(found[0]?.path).toContain("direction");
  });
});

describe("a wait", () => {
  test("takes seconds or until, in the schema", () => {
    expect(issues(flow({ seconds: 5 }))).toEqual([]);
    expect(issues(flow({ until: "now + duration('2s')" }))).toEqual([]);
    expect(issues(flow({ seconds: 2592001 })).length).toBeGreaterThan(0);
    expect(issues(flow({ until: "" })).length).toBeGreaterThan(0);
  });

  test("checkFlow wants exactly one of them, naming the step", () => {
    const check = (wait: object) => checkFlow(flow(wait) as unknown as FlowBody);
    expect(check({ seconds: 5 })).toEqual([]);
    expect(check({ until: "now" })).toEqual([]);
    const both = check({ seconds: 5, until: "now" });
    expect(both).toHaveLength(1);
    expect(both[0]?.path).toBe("/body/nodes/pause/until");
    expect(both[0]?.message).toContain("not both");
    const neither = check({});
    expect(neither).toHaveLength(1);
    expect(neither[0]?.path).toBe("/body/nodes/pause");
    expect(neither[0]?.message).toContain("`seconds` or `until`");
  });

  test("lists until among a flow's expressions", () => {
    expect(flowExpressions(flow({ until: "trigger.when" }) as unknown as FlowBody)).toEqual([
      { path: "/body/nodes/pause/until", expression: "trigger.when" },
    ]);
    expect(flowExpressions(flow({ seconds: 5 }) as unknown as FlowBody)).toEqual([]);
  });
});

describe("an approval's outcomes", () => {
  const nodes = {
    start: manual,
    ask: { type: "approval", title: "Ok?" },
    yes: { type: "set", values: { a: "1" } },
    no: { type: "set", values: { a: "2" } },
    late: { type: "set", values: { a: "3" } },
  };
  const edge = (to: string, more: object = {}) => ({ from: "ask", to, ...more });
  // Only what the edges say: a node nothing leads to is not what these tests are about.
  const check = (edges: object[]) =>
    checkFlow({
      nodes,
      edges: [{ from: "start", to: "ask" }, ...edges],
    } as unknown as FlowBody).filter((one) => one.path.startsWith("/body/edges/"));

  test("an edge out of an approval names approved, refused or timed_out", () => {
    expect(
      check([
        edge("yes", { output: "approved" }),
        edge("no", { output: "refused" }),
        edge("late", { output: "timed_out" }),
      ]),
    ).toEqual([]);
  });

  test("an edge that says nothing is refused, naming the three words", () => {
    const found = check([edge("yes")]);
    expect(found).toHaveLength(1);
    expect(found[0]?.path).toBe("/body/edges/1/output");
    expect(found[0]?.message).toBe(
      'an edge leaving the approval "ask" must say which outcome: approved, refused, timed_out',
    );
  });

  test("a word that is not an outcome is refused, and the error path stays for real failures", () => {
    expect(check([edge("yes", { output: "maybe" })])[0]?.message).toContain('no outcome "maybe"');
    expect(check([edge("no", { error: true })])).toEqual([]);
    expect(check([edge("no", { error: true, output: "refused" })])[0]?.message).toContain(
      "not both",
    );
  });

  test("only a branch or an approval has named outputs", () => {
    const found = checkFlow({
      nodes,
      edges: [
        { from: "start", to: "ask" },
        { from: "yes", to: "no", output: "x" },
      ],
    } as unknown as FlowBody).filter((one) => one.path.startsWith("/body/edges/"));
    expect(found[0]?.message).toContain("only a branch or an approval");
  });

  test("the upgrade labels the approved path and splits an error edge into refused and timed_out", () => {
    const old = {
      nodes,
      edges: [
        { from: "start", to: "ask" },
        edge("yes"),
        edge("no", { error: true }),
        { from: "yes", to: "late", error: true },
      ],
    };
    const upgraded = upgradeFlowBody(old);
    expect(upgraded.edges).toEqual([
      { from: "start", to: "ask" },
      edge("yes", { output: "approved" }),
      edge("no", { output: "refused" }),
      edge("no", { output: "timed_out" }),
      { from: "yes", to: "late", error: true },
    ]);
    expect(check(upgraded.edges.slice(1))).toEqual([]);
    expect(old.edges).toHaveLength(4);
  });

  test("the upgrade is idempotent, and gives an approval with no error edge none", () => {
    const old = { nodes, edges: [edge("yes")] };
    const once = upgradeFlowBody(old);
    expect(once.edges).toEqual([edge("yes", { output: "approved" })]);
    expect(upgradeFlowBody(once)).toBe(once);
    const split = upgradeFlowBody({ nodes, edges: [edge("no", { error: true })] });
    expect(upgradeFlowBody(split)).toBe(split);
    expect(split.edges).toEqual([
      edge("no", { output: "refused" }),
      edge("no", { output: "timed_out" }),
    ]);
    // An approval that already names an outcome is the new shape: its error edge is a real failure's.
    const fresh = {
      nodes,
      edges: [edge("yes", { output: "approved" }), edge("no", { error: true })],
    };
    expect(upgradeFlowBody(fresh)).toBe(fresh);
    const plain = { nodes: { start: manual }, edges: [] };
    expect(upgradeFlowBody(plain)).toBe(plain);
  });
});
