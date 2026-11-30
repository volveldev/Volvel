import { describe, expect, test } from "vitest";
import {
  autoLayout,
  cardSize,
  directionOf,
  firstOf,
  hasNamedPorts,
  onwardPorts,
  portsOf,
} from "./flowCanvas.ts";

const nodes = {
  low: { type: "trigger", trigger: { type: "event", event: "inventory.low" } },
  by_hand: { type: "trigger", trigger: { type: "manual" } },
  quote: { type: "script", script: "inventory/quote" },
  route: { type: "branch", cases: [{ name: "large", when: "quote.amount > 1000.0" }] },
  approve: { type: "approval", title: "Approve a stock order" },
  place: { type: "script", script: "inventory/place-order" },
  refused: { type: "script", script: "inventory/record-refused" },
};
const edges = [
  { from: "low", to: "quote" },
  { from: "by_hand", to: "quote" },
  { from: "quote", to: "route" },
  { from: "route", to: "approve", output: "large" },
  { from: "route", to: "place", output: "otherwise" },
  { from: "approve", to: "place", output: "approved" },
  { from: "approve", to: "refused", output: "refused" },
];

type Box = { x: number; y: number; width: number; height: number };
const boxes = (direction: "vertical" | "horizontal"): Record<string, Box> => {
  const at = autoLayout(nodes, edges, direction);
  return Object.fromEntries(
    Object.entries(at).map(([id, point]) => [
      id,
      { ...point, ...cardSize(nodes[id as keyof typeof nodes], direction) },
    ]),
  );
};
const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe("the ports a step has", () => {
  test("a plain step has the one way on, and the error path", () => {
    expect(portsOf(nodes.quote).map((port) => port.id)).toEqual(["next", "error"]);
    expect(hasNamedPorts(nodes.quote)).toBe(false);
  });
  test("an approval has a named port per outcome, then the error path", () => {
    expect(portsOf(nodes.approve).map((port) => port.id)).toEqual([
      "case:approved",
      "case:refused",
      "case:timed_out",
      "error",
    ]);
    expect(hasNamedPorts(nodes.approve)).toBe(true);
    // The words are the panel's too, and the stored key stays `timed_out`.
    expect(portsOf(nodes.approve).map((port) => port.label)).toEqual([
      "approved",
      "refused",
      "gave up",
      "on error",
    ]);
  });
  test("a start has no error path, and a fail step goes nowhere", () => {
    expect(portsOf(nodes.low).map((port) => port.id)).toEqual(["next"]);
    expect(portsOf({ type: "fail", message: "x" })).toEqual([]);
  });
  test("a branch has a named port per case, then otherwise, then the error path", () => {
    expect(portsOf(nodes.route)).toEqual([
      { id: "case:large", label: "large" },
      { id: "case:otherwise", label: "otherwise" },
      { id: "error", label: "on error" },
    ]);
    expect(onwardPorts(nodes.route)).toHaveLength(2);
    expect(hasNamedPorts(nodes.route)).toBe(true);
  });
});

describe("the size of a card", () => {
  test("a step with named ports is wider across a vertical flow, and taller along a horizontal one", () => {
    const many = {
      type: "branch",
      cases: ["a", "b", "c", "d"].map((name) => ({ name, when: "true" })),
    };
    expect(cardSize(many, "vertical").width).toBeGreaterThan(
      cardSize(nodes.quote, "vertical").width,
    );
    expect(cardSize(many, "horizontal").height).toBeGreaterThan(
      cardSize(nodes.quote, "horizontal").height,
    );
  });
});

describe("autoLayout by direction", () => {
  test("top to bottom puts each step below the one before it, and no card on another", () => {
    const placed = boxes("vertical");
    expect((placed.low as Box).y).toBeLessThan((placed.quote as Box).y);
    expect((placed.quote as Box).y).toBeLessThan((placed.route as Box).y);
    expect((placed.route as Box).y).toBeLessThan((placed.approve as Box).y);
    const ids = Object.keys(placed);
    for (const a of ids)
      for (const b of ids)
        if (a < b) expect(overlap(placed[a] as Box, placed[b] as Box), `${a} on ${b}`).toBe(false);
  });
  test("left to right puts each step to the right of the one before it, and no card on another", () => {
    const placed = boxes("horizontal");
    expect((placed.low as Box).x).toBeLessThan((placed.quote as Box).x);
    expect((placed.quote as Box).x).toBeLessThan((placed.route as Box).x);
    expect((placed.route as Box).x).toBeLessThan((placed.approve as Box).x);
    const ids = Object.keys(placed);
    for (const a of ids)
      for (const b of ids)
        if (a < b) expect(overlap(placed[a] as Box, placed[b] as Box), `${a} on ${b}`).toBe(false);
  });
  test("a branch's targets are in the order of its ports, so that its connections do not cross", () => {
    const direct = {
      route: nodes.route,
      first: { type: "set", values: {} },
      other: { type: "set", values: {} },
    };
    const wired = [
      { from: "route", to: "other", output: "otherwise" },
      { from: "route", to: "first", output: "large" },
    ];
    const vertical = autoLayout(direct, wired, "vertical");
    expect((vertical.first as { x: number }).x).toBeLessThan((vertical.other as { x: number }).x);
    const horizontal = autoLayout(direct, wired, "horizontal");
    expect((horizontal.first as { y: number }).y).toBeLessThan(
      (horizontal.other as { y: number }).y,
    );
  });
  test("an approval's outcomes lead where its ports are, in order (no crossing)", () => {
    // `approved` is before `refused`: what it leads to is first across the flow.
    const vertical = boxes("vertical");
    expect((vertical.place as Box).x).toBeLessThan((vertical.refused as Box).x);
    const horizontal = boxes("horizontal");
    expect((horizontal.place as Box).y).toBeLessThan((horizontal.refused as Box).y);
  });
  test("a flow with no direction is laid out left to right", () => {
    expect(autoLayout(nodes, edges)).toEqual(autoLayout(nodes, edges, "horizontal"));
    expect(directionOf(undefined)).toBe("horizontal");
    expect(directionOf("vertical")).toBe("vertical");
    expect(directionOf("sideways")).toBe("horizontal");
  });
});

describe("the step a flow reads from", () => {
  const steps = [
    { id: "a", position: { x: 300, y: 0 } },
    { id: "b", position: { x: 0, y: 300 } },
  ];
  test("is the first along the way the flow is drawn", () => {
    expect(firstOf(steps, [], "horizontal")).toBe("b");
    expect(firstOf(steps, [], "vertical")).toBe("a");
  });
  test("is one that nothing leads to", () => {
    expect(firstOf(steps, [{ target: "b" }], "horizontal")).toBe("a");
  });
  test("WLK-15: the step after a connection with a long word on it is placed far enough to read it", () => {
    const two = { a: { type: "trigger" }, b: { type: "join" }, c: { type: "join" } } as never;
    const plain = autoLayout(two, [{ from: "a", to: "b" }]);
    const worded = autoLayout(two, [
      { from: "a", to: "b", output: "otherwise" },
      { from: "a", to: "c", output: "large" },
    ]);
    const gap = (p: ReturnType<typeof autoLayout>) => (p.b?.x as number) - (p.a?.x as number);
    expect(gap(worded)).toBeGreaterThan(gap(plain) + 40);
  });
});
