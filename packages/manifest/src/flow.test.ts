import { describe, expect, test } from "vitest";
import type { BundleManifest } from "./bundle.js";
import { bundleExpressions } from "./bundle-check.js";
import { checkFlow, type FlowBody, flowExpressions } from "./flow.js";
import { RESERVED_STEP_NAMES } from "./flow-scope.js";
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

describe("short paths: a step's name is a root of every expression after it", () => {
  const named = (name: string) =>
    checkFlow({
      nodes: { start: manual, [name]: { type: "set", values: { x: "1" } } },
      edges: [{ from: "start", to: name }],
    } as unknown as FlowBody);

  test("a step cannot be called a root or a word CEL keeps, and the issue is at the step", () => {
    for (const name of RESERVED_STEP_NAMES) {
      const found = named(name);
      expect(found, name).toHaveLength(1);
      expect(found[0]?.path).toBe(`/body/nodes/${name}`);
      expect(found[0]?.message, name).toContain(`"${name}"`);
      expect(found[0]?.message, name).toContain("Choose another name");
    }
    expect(named("list")[0]?.message).toBe(
      '"list" is a word CEL keeps, so a step cannot be called that. Choose another name, such as "list_step".',
    );
    expect(named("quote")).toEqual([]);
  });

  test("the six names the owner reserved are among them", () => {
    for (const name of ["trigger", "now", "item", "index", "event", "steps"]) {
      expect(RESERVED_STEP_NAMES).toContain(name);
    }
  });

  test("each expression comes with the names it may read", () => {
    const body = {
      nodes: {
        start: manual,
        quote: { type: "set", values: { total: "1.0" } },
        each: { type: "foreach", items: "trigger.rows", script: "x", input: "{'a': item}" },
        later: { type: "set", values: { y: "quote.total" } },
      },
      edges: [
        { from: "start", to: "quote" },
        { from: "quote", to: "each" },
        { from: "each", to: "later" },
      ],
    };
    const found = bundleExpressions([
      {
        kind: "flow",
        schemaVersion: 1,
        path: "f",
        workspace: "acme",
        ownership: "code",
        body,
      } as unknown as BundleManifest,
    ]);
    const roots = (where: string) => found.find((one) => one.where.endsWith(where))?.roots;
    expect(roots("/body/nodes/later/values/y")).toEqual(
      expect.arrayContaining(["trigger", "steps", "now", "quote", "each"]),
    );
    expect(roots("/body/nodes/later/values/y")).not.toContain("item");
    expect(roots("/body/nodes/each/input")).toEqual(
      expect.arrayContaining(["item", "index", "quote"]),
    );
    expect(roots("/body/nodes/each/items")).not.toContain("item");
  });
});
