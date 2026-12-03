import { describe, expect, test } from "vitest";
import { applyChanges, bodyFrom, type Change } from "./kernel/assistant/patch.js";

/**
 * A change to part of a body (#373): set, remove and add by a dotted path, applied in order to a
 * copy, or refused as a whole in words that name the change and what is there.
 */

const FLOW = {
  direction: "vertical",
  nodes: {
    by_hand: { type: "trigger", trigger: { type: "manual" } },
    approve: { type: "approval", title: "Approve a large order", approvers: { groups: ["pm"] } },
    notify: { type: "set", values: { said: "yes" } },
  },
  edges: [
    { from: "by_hand", to: "approve" },
    { from: "approve", to: "notify", output: "approved" },
    { from: "approve", to: "notify", output: "refused" },
  ],
};
const DASHBOARD = {
  widgets: [
    { id: "low", type: "table", title: "Low stock" },
    { id: "orders", type: "chart", title: "Orders" },
  ],
};

const refusal = (body: Record<string, unknown>, changes: Change[]) => {
  try {
    applyChanges(body, changes);
  } catch (error) {
    return (error as Error & { detail?: string }).detail ?? (error as Error).message;
  }
  throw new Error("the changes were applied");
};

describe("applyChanges", () => {
  test("set changes one field, and nothing else; the body given is not touched", () => {
    const after = applyChanges(FLOW, [{ set: "nodes.approve.title", to: "Approve a big order" }]);
    expect(after.nodes).toEqual({
      ...FLOW.nodes,
      approve: { ...FLOW.nodes.approve, title: "Approve a big order" },
    });
    expect(after.edges).toEqual(FLOW.edges);
    expect(FLOW.nodes.approve.title).toBe("Approve a large order");
  });

  test("remove a step and its connections, then add one; in order", () => {
    const after = applyChanges(FLOW, [
      { remove: "nodes.notify" },
      { remove: "edges", where: { to: "notify" } },
      { add: "nodes.done", value: { type: "set", values: {} } },
      { add: "edges", value: { from: "approve", to: "done", output: "approved" } },
    ]);
    expect(Object.keys(after.nodes as object)).toEqual(["by_hand", "approve", "done"]);
    expect(after.edges).toEqual([
      { from: "by_hand", to: "approve" },
      { from: "approve", to: "done", output: "approved" },
    ]);
  });

  test("a list's item by its id or its index", () => {
    const after = applyChanges(DASHBOARD, [
      { set: "widgets.orders.title", to: "Orders this week" },
      { set: "widgets.0.title", to: "Low on stock" },
      { remove: "widgets.low" },
    ]);
    expect(after.widgets).toEqual([{ id: "orders", type: "chart", title: "Orders this week" }]);
  });

  test("an edge by its index, and where with an object compared whatever its key order", () => {
    expect(applyChanges(FLOW, [{ set: "edges.2.output", to: "timed_out" }]).edges).toContainEqual({
      from: "approve",
      to: "notify",
      output: "timed_out",
    });
    const body = { rules: [{ when: { b: 2, a: 1 } }, { when: { a: 2 } }] };
    expect(applyChanges(body, [{ remove: "rules", where: { when: { a: 1, b: 2 } } }])).toEqual({
      rules: [{ when: { a: 2 } }],
    });
  });

  test("a path that is not there is refused, naming what is", () => {
    expect(refusal(FLOW, [{ set: "nodes.aprove.title", to: "x" }])).toBe(
      "Change 1 (set `nodes.aprove.title`): `nodes` has no `aprove`. It has `by_hand`, `approve` and `notify`. Nothing was changed.",
    );
    expect(refusal(FLOW, [{ remove: "nodes.approve.timeout" }])).toBe(
      "Change 1 (remove `nodes.approve.timeout`): `nodes.approve` has no `timeout`. It has `type`, `title` and `approvers`. Nothing was changed.",
    );
    expect(refusal(DASHBOARD, [{ set: "widgets.stock.title", to: "x" }])).toBe(
      "Change 1 (set `widgets.stock.title`): `widgets` has no item `stock`. It has `low` and `orders`. Nothing was changed.",
    );
    expect(refusal(FLOW, [{ remove: "edges.9" }])).toBe(
      "Change 1 (remove `edges.9`): `edges` has no item `9`. Give an index from 0 to 2, or an item's `id`. Nothing was changed.",
    );
    expect(refusal(FLOW, [{ set: "nodes.approve.title.text", to: "x" }])).toBe(
      "Change 1 (set `nodes.approve.title.text`): `nodes.approve.title` is a string, which has no `text`. Nothing was changed.",
    );
  });

  test("a change that is not one of the three, or misses its value, is refused; one refusal refuses all", () => {
    expect(refusal(FLOW, [{ set: "direction", to: "horizontal" }, { set: "nodes.x" }])).toBe(
      "Change 2 (set `nodes.x`): It gives no `to`. Nothing was changed.",
    );
    expect(refusal(FLOW, [{ set: "a", remove: "b" } as Change])).toBe(
      "Change 1: A change is one of `set`, `remove` or `add`. Nothing was changed.",
    );
    expect(refusal(FLOW, [{ add: "nodes.approve", value: {} }])).toBe(
      "Change 1 (add `nodes.approve`): `nodes.approve` is already there: `set` replaces it. Nothing was changed.",
    );
    expect(refusal(FLOW, [{ remove: "edges", where: { to: "nowhere" } }])).toBe(
      'Change 1 (remove `edges`): No item of `edges` has {"to":"nowhere"}. Nothing was changed.',
    );
    expect(refusal(FLOW, [{ set: "nodes..title", to: "x" }])).toMatch(/names joined by dots/);
    expect(refusal(FLOW, [{ set: "__proto__.polluted", to: true }])).toMatch(
      /names joined by dots/,
    );
  });
});

describe("bodyFrom", () => {
  const whole = (body: Record<string, unknown>) => body;
  const refused = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("not refused");
  };

  test("a whole body, or changes to what is there; never both, and never changes to nothing", () => {
    expect(bodyFrom({ body: { a: 1 } }, null, "flow", whole)).toEqual({ a: 1 });
    expect(bodyFrom({ changes: [{ set: "a", to: 2 }] }, { a: 1 }, "flow", whole)).toEqual({ a: 2 });
    expect(refused(() => bodyFrom({ body: {}, changes: [] }, { a: 1 }, "flow", whole))).toBe(
      "Give the whole `body`, or `changes` to what is there: not both.",
    );
    expect(refused(() => bodyFrom({ path: "inventory/x" }, null, "flow", whole))).toBe(
      "Give the flow's whole `body`, or its `changes`.",
    );
    expect(
      refused(() =>
        bodyFrom({ path: "inventory/x", changes: [{ remove: "a" }] }, null, "flow", whole),
      ),
    ).toBe("There is no flow at inventory/x to change: give its whole `body`.");
    expect(
      refused(() =>
        bodyFrom({ path: "x", create: true, changes: [{ remove: "a" }] }, { a: 1 }, "flow", whole),
      ),
    ).toBe("A new flow is given as its whole `body`, not `changes`.");
  });
});
