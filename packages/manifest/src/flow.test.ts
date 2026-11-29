import { describe, expect, test } from "vitest";
import { checkFlow, type FlowBody, flowExpressions } from "./flow.js";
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
