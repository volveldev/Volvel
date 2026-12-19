import { describe, expect, test } from "vitest";
import type { BundleManifest } from "./bundle.js";
import { bundleExpressions } from "./bundle-check.js";
import {
  checkFlow,
  type FlowBody,
  flowExpressions,
  responseHeaderAllowed,
  upgradeFlowBody,
} from "./flow.js";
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

describe("the headers a respond step may set", () => {
  test("headers a proxy in front acts on are not set by a flow", () => {
    for (const name of [
      "X-Accel-Redirect",
      "X-Accel-Buffering",
      "X-Sendfile",
      "X-Sendfile2",
      "X-Lighttpd-Send-File",
      "x-envoy-upstream-service-time",
      "X-LiteSpeed-Location",
      "X-Forwarded-Host",
      "X-Volvel-Tenant",
    ]) {
      expect(responseHeaderAllowed(name), name).toBe(false);
    }
  });

  test("a flow's own x- headers and the listed ones are set", () => {
    for (const name of ["X-Order", "x-accelerated", "X-Sender", "Content-Type", "Cache-Control"]) {
      expect(responseHeaderAllowed(name), name).toBe(true);
    }
    expect(responseHeaderAllowed("Location", 302)).toBe(true);
    expect(responseHeaderAllowed("Location", 201)).toBe(false);
  });
});

describe("the names of a step's fields", () => {
  const body = (step: object) =>
    ({
      nodes: { start: manual, step },
      edges: [{ from: "start", to: "step" }],
    }) as unknown as FlowBody;

  test("constructor and valueOf are names like any other", () => {
    expect(checkFlow(body({ type: "set", values: { constructor: "1", valueOf: "2" } }))).toEqual(
      [],
    );
    expect(
      checkFlow(body({ type: "script", script: "a/b", inputs: { constructor: "1" } })),
    ).toEqual([]);
  });

  test("__proto__ is refused as an input or a value, naming where", () => {
    // As a saved flow is: JSON, where `__proto__` is a key like any other.
    const set = checkFlow(body(JSON.parse('{"type":"set","values":{"__proto__":"1"}}')));
    expect(set).toEqual([
      {
        path: "/body/nodes/step/values/__proto__",
        message: "`__proto__` is not a name for a field: give it another name",
      },
    ]);
    const script = checkFlow(
      body(JSON.parse('{"type":"script","script":"a/b","inputs":{"__proto__":"1"}}')),
    );
    expect(script.map((one) => one.path)).toEqual(["/body/nodes/step/inputs/__proto__"]);
  });
});
