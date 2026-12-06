import type { Edge } from "@xyflow/react";
import { describe, expect, test } from "vitest";
import { fitAcross, TOUCH_ZOOM } from "./flowCanvas.ts";
import { FIT, readableView } from "./screens/CanvasFrame.tsx";
import {
  carryName,
  firstStepOf,
  followCases,
  insertAfter,
  insertBetween,
  keepsAddress,
  problemsAt,
  problemsOf,
  stepNameFor,
  stepOrder,
} from "./screens/FlowEditor.tsx";
import { headerProblem } from "./screens/FlowStepAnswer.tsx";
import { setNameProblem } from "./screens/FlowStepSet.tsx";
import {
  type Connecting,
  connectingWords,
  connectKey,
  startConnecting,
  stepToward,
  wayOf,
} from "./screens/flow/canvasKeys.ts";

test("a flow with nothing wrong has no problems", () => {
  expect(
    problemsOf(
      {
        start: { type: "trigger", trigger: { type: "manual" } },
        check: { type: "script", script: "orders/check" },
        route: { type: "branch", cases: [{ name: "large", when: "true" }] },
      },
      [
        { from: "start", to: "check" },
        { from: "check", to: "route" },
      ],
    ),
  ).toEqual([]);
});

test("what is missing is said step by step, before the server is asked", () => {
  expect(
    problemsOf(
      {
        run: { type: "script", script: "" },
        other: { type: "subflow", flow: "" },
        each: { type: "foreach", items: "trigger.items" },
        listen: { type: "trigger", trigger: { type: "event", event: "" } },
      },
      [{ from: "listen", to: "run" }],
    ),
  ).toEqual([
    "run has no script chosen.",
    "Nothing leads to other.",
    "other has no flow chosen.",
    "Nothing leads to each.",
    "each needs a script or a flow to run for each item.",
    "listen has no event chosen.",
  ]);
  expect(problemsOf({ only: { type: "join" } }, [])).toEqual([
    "Add a way for the flow to start.",
    "Nothing leads to only.",
  ]);
});

test("a flow chosen by the data needs an expression and a list to choose from", () => {
  const start = { type: "trigger", trigger: { type: "manual" } };
  const edges = [{ from: "start", to: "next" }];
  expect(
    problemsOf(
      { start, next: { type: "subflow", flowFrom: "trigger.flow", allow: ["a/b"] } },
      edges,
    ),
  ).toEqual([]);
  expect(problemsOf({ start, next: { type: "subflow", flowFrom: "", allow: [] } }, edges)).toEqual([
    "next needs an expression that gives the flow to start.",
    "next needs at least one flow it may start.",
  ]);
});

test("steps are listed in the order a run reaches them, then those nothing reaches", () => {
  const edges = [
    { source: "start", target: "check" },
    { source: "check", target: "notify" },
    { source: "check", target: "stop" },
    { source: "notify", target: "check" },
  ];
  expect(stepOrder(["stop", "notify", "orphan", "check", "start"], edges, ["start"])).toEqual([
    "start",
    "check",
    "notify",
    "stop",
    "orphan",
  ]);
});

test("a step added from the palette stays new when it is renamed, and one that was loaded stays loaded (FLW-03)", () => {
  expect(carryName(new Set(["every_day"]), "every_day", "daily").has("daily")).toBe(true);
  expect(carryName(new Set(), "loaded", "renamed").has("renamed")).toBe(false);
});

const at = (id: string, x = 0) => ({ id, position: { x, y: 0 } });
const edge = (source: string, target: string, sourceHandle = "next"): Edge => ({
  id: `${source}->${target}`,
  source,
  target,
  sourceHandle,
});

test("a branch added in the middle takes the connection on its first case (FLW-07)", () => {
  const placed = insertAfter(
    [at("first"), at("second", 280)],
    [edge("first", "second")],
    "first",
    "branch",
    { type: "branch", cases: [{ name: "yes", when: "true" }] } as never,
  );
  expect(placed.edges.map((one) => [one.source, one.target, one.sourceHandle])).toEqual([
    ["branch", "second", "case:yes"],
    ["first", "branch", "next"],
  ]);
});

const down = (id: string, y = 0, x = 0) => ({ id, position: { x, y } });

test("drawn top to bottom, a new step goes below the one it follows and takes over where it went", () => {
  const placed = insertAfter(
    [down("first"), down("second", 300)],
    [edge("first", "second")],
    "first",
    "added",
    { type: "set", values: {} } as never,
    "vertical",
  );
  expect(placed.position.x).toBe(0);
  expect(placed.position.y).toBeGreaterThan(0);
  expect(placed.edges.map((one) => [one.source, one.target])).toEqual([
    ["added", "second"],
    ["first", "added"],
  ]);
});

test("a step is put clear of another, across the flow when drawn top to bottom, down it when drawn left to right", () => {
  const nodes = [down("first"), down("taken", 150)];
  const below = insertAfter(nodes, [], "first", "added", undefined, "vertical").position;
  expect(below.y).toBe(150);
  expect(below.x).toBeGreaterThan(200);
  const right = insertAfter(
    [at("first"), { id: "taken", position: { x: 280, y: 0 } }],
    [],
    "first",
    "added",
    undefined,
    "horizontal",
  ).position;
  expect(right.x).toBe(280);
  expect(right.y).toBeGreaterThan(80);
});

test("with nothing to follow, a step goes past everything along the flow, unjoined", () => {
  const nodes = [down("first"), down("second", 150)];
  const placed = insertAfter(nodes, [], undefined, "added", undefined, "vertical");
  expect(placed.position.y).toBe(300);
  expect(placed.edges).toEqual([]);
  expect(insertAfter([at("first"), at("second", 280)], [], undefined, "added").position.x).toBe(
    560,
  );
});

describe("a step put on a connection", () => {
  test.each([
    ["horizontal", [at("first"), at("second", 560)]],
    ["vertical", [down("first"), down("second", 300)]],
  ] as const)(
    "drawn %s it ends the connection, and a new one leaves it for where that went",
    (direction, nodes) => {
      const placed = insertBetween(
        [...nodes],
        [edge("first", "second")],
        "first->second",
        "added",
        { type: "set", values: {} } as never,
        direction,
      );
      expect(
        placed?.edges.map((one) => [one.id, one.source, one.target, one.sourceHandle]),
      ).toEqual([
        ["first->second", "first", "added", "next"],
        ["added->second", "added", "second", "next"],
      ]);
      // Between the two ends along the flow, and nothing moved, as there was room.
      const along = (point: { x: number; y: number }) =>
        direction === "vertical" ? point.y : point.x;
      expect(along(placed?.position as never)).toBeGreaterThan(0);
      expect(along(placed?.position as never)).toBeLessThan(along(nodes[1]?.position as never));
      expect(placed?.moved).toEqual({});
    },
  );
  test("a branch case's connection keeps its case name on the first half", () => {
    const placed = insertBetween(
      [at("route"), at("next", 560)],
      [edge("route", "next", "case:large")],
      "route->next",
      "added",
      { type: "set", values: {} } as never,
    );
    expect(placed?.edges.map((one) => [one.source, one.target, one.sourceHandle])).toEqual([
      ["route", "added", "case:large"],
      ["added", "next", "next"],
    ]);
  });
  test("a branch put on a connection goes on by its first case", () => {
    const placed = insertBetween(
      [at("first"), at("second", 560)],
      [edge("first", "second")],
      "first->second",
      "route",
      { type: "branch", cases: [{ name: "yes", when: "true" }] } as never,
    );
    expect(placed?.edges.at(-1)).toMatchObject({
      source: "route",
      target: "second",
      sourceHandle: "case:yes",
      label: "yes",
    });
  });
  test("an approval put on a connection goes on by its first outcome, and a connection from an outcome keeps its name", () => {
    const put = insertBetween(
      [at("first"), at("second", 560)],
      [edge("first", "second")],
      "first->second",
      "ask",
      { type: "approval", title: "'Ok?'" } as never,
    );
    expect(put?.edges.at(-1)).toMatchObject({
      source: "ask",
      sourceHandle: "case:approved",
      label: "approved",
    });
    const on = insertBetween(
      [at("ask"), at("second", 560)],
      [edge("ask", "second", "case:refused")],
      "ask->second",
      "added",
      { type: "set", values: {} } as never,
    );
    expect(on?.edges[0]).toMatchObject({ sourceHandle: "case:refused", target: "added" });
  });
  test("a fail step put on a connection leaves nothing after it", () => {
    const placed = insertBetween(
      [at("first"), at("second", 560)],
      [edge("first", "second")],
      "first->second",
      "stop",
      { type: "fail", message: "'x'" } as never,
    );
    expect(placed?.edges.map((one) => [one.source, one.target])).toEqual([["first", "stop"]]);
  });
  test("where the ends are too near, everything after the old end moves along to make room", () => {
    const placed = insertBetween(
      [down("first"), down("second", 150), down("third", 300), down("aside", 0, 400)],
      [edge("first", "second"), edge("second", "third")],
      "first->second",
      "added",
      { type: "set", values: {} } as never,
      "vertical",
    );
    expect(placed?.moved).toEqual({ second: { x: 0, y: 300 }, third: { x: 0, y: 450 } });
    expect(placed?.position.y).toBe(150);
  });
  test("a connection that is not there puts nothing", () => {
    expect(
      insertBetween([at("first")], [], "gone", "added", { type: "set", values: {} } as never),
    ).toBeUndefined();
  });
});

test("the step a flow reads from is the first along the way it is drawn", () => {
  const steps = [
    { id: "right", position: { x: 300, y: 0 } },
    { id: "below", position: { x: 0, y: 300 } },
  ];
  expect(firstStepOf(steps, [], "horizontal")).toBe("below");
  expect(firstStepOf(steps, [], "vertical")).toBe("right");
});

test("a fail step added in the middle leaves nothing connected after it (FLW-07)", () => {
  const placed = insertAfter(
    [at("first"), at("second", 280)],
    [edge("first", "second")],
    "first",
    "fail",
    { type: "fail", message: "'Stopped'" } as never,
  );
  expect(placed.edges.map((one) => [one.source, one.target])).toEqual([["first", "fail"]]);
});

test("a case removed takes its connection, and one renamed keeps it, even past another's name (FLW-08)", () => {
  const edges = [
    edge("route", "a1", "case:a"),
    edge("route", "ab1", "case:ab"),
    edge("route", "m", "case:maybe"),
  ];
  const cases = [{ name: "a" }, { name: "ab" }];
  expect(followCases(edges, "route", cases).map((one) => one.target)).toEqual(["a1", "ab1"]);
  const renamed = followCases(edges.slice(0, 2), "route", [{ name: "bc" }, { name: "ab" }], {
    from: "a",
    to: "bc",
  });
  expect(renamed.map((one) => [one.target, one.sourceHandle])).toEqual([
    ["a1", "case:bc"],
    ["ab1", "case:ab"],
  ]);
});

test("the editor sees every fault in a branch's connections that a deploy would refuse (FLW-08)", () => {
  const nodes = {
    start: { type: "trigger", trigger: { type: "manual" } },
    route: {
      type: "branch",
      cases: [
        { name: "a", when: "true" },
        { name: "a", when: "false" },
      ],
    },
    one: { type: "join" },
    two: { type: "join" },
    stop: { type: "fail", message: "'x'" },
  };
  const problems = problemsOf(nodes as never, [
    { from: "start", to: "route" },
    { from: "route", to: "one", output: "maybe" },
    { from: "route", to: "two" },
    { from: "route", to: "stop", output: "a" },
    { from: "stop", to: "one" },
  ]);
  expect(problems).toContain('route has no case "maybe", and a connection leaves by it to one.');
  expect(problems).toContain(
    "A connection leaves route to two without saying which case it follows.",
  );
  expect(problems).toContain(
    'route needs a different name for each case, and "otherwise" is taken.',
  );
  expect(problems).toContain("stop ends the flow, so nothing can follow it.");
});

test("rows with a taken or bad name are flagged and not saved over another value (FLW-06)", () => {
  const rows = [
    { name: "one", value: "1" },
    { name: "one", value: "2" },
  ];
  expect(setNameProblem(rows, 1)).toMatch(/used twice/);
  expect(setNameProblem(rows, 0)).toBeUndefined();
  expect(headerProblem([{ name: "Set-Cookie", value: "''" }], 0)).toMatch(/may not set/);
  expect(headerProblem([{ name: "value_1", value: "''" }], 0)).toMatch(/hyphens/);
  expect(headerProblem([{ name: "x-header", value: "''" }], 0)).toBeUndefined();
});

test("a webhook or form start with no key keeps its address by taking its old name as its key (FLW-04)", () => {
  expect(keepsAddress({ type: "trigger", trigger: { type: "webhook" } } as never)).toBe(true);
  expect(keepsAddress({ type: "trigger", trigger: { type: "form" } } as never)).toBe(true);
  expect(keepsAddress({ type: "trigger", key: "old", trigger: { type: "webhook" } } as never)).toBe(
    false,
  );
  expect(keepsAddress({ type: "trigger", trigger: { type: "manual" } } as never)).toBe(false);
});

test("a field a step needs, left empty, is said with its step (FLW-09)", () => {
  const said = problemsOf(
    {
      start: { type: "trigger", trigger: { type: "manual" } },
      ask: { type: "approval", title: "" },
      stop: { type: "fail", message: "" },
      pick: { type: "branch", cases: [{ name: "big", when: "" }] },
      put: { type: "set", values: { total: "" } },
      each: { type: "foreach", items: "", script: "a/b" },
    },
    ["ask", "stop", "pick", "put", "each"].map((to) => ({ from: "start", to })),
  );
  expect(said).toEqual([
    "ask needs a title for the approval.",
    "stop needs a message to fail with.",
    "pick has a case with no condition.",
    "put has a value with no expression.",
    "each needs an expression that gives the items to go through.",
  ]);
});

test("WLK-15: header names that differ only in case are one name, and only the first is saved", () => {
  const rows = [
    { name: "X-One", value: "1" },
    { name: "x-one", value: "2" },
  ];
  expect(headerProblem(rows, 1)).toMatch(/set twice/);
  // Other values are named exactly as typed.
  expect(setNameProblem(rows, 1)).toBeUndefined();
});

test("an approval that asks a group the tenant no longer has is said, once the groups are known", () => {
  const nodes = {
    start: { type: "trigger", trigger: { type: "manual" } },
    ok: { type: "approval", title: "Ship it?", approvers: { groups: ["ops", "gone"] } },
  } as never;
  const edges = [{ from: "start", to: "ok" }];
  // Not read yet: nothing is said, as nothing is known.
  expect(problemsOf(nodes, edges)).toEqual([]);
  expect(problemsOf(nodes, edges, new Map(), new Set(["ops"]))).toEqual([
    "ok asks the group gone, which this tenant does not have. Choose another group, or ask a tenant admin to make it.",
  ]);
  expect(problemsOf(nodes, edges, new Map(), new Set(["ops", "gone"]))).toEqual([]);
});

test("FLW-23: a step named from a script path, a long text and too many cases are said before saving", () => {
  expect(stepNameFor("jobs/2nd")).toMatch(/^[a-z][a-z0-9_]*$/);
  expect(stepNameFor("jobs/Daily-Sync")).toMatch(/^[a-z][a-z0-9_]*$/);
  const start = { type: "trigger", trigger: { type: "manual" } } as never;
  const cases = Array.from({ length: 21 }, (_, n) => ({ name: `c${n}`, when: "true" }));
  const found = problemsAt(
    {
      start,
      ask: { type: "approval", title: "x".repeat(201) },
      pick: { type: "branch", cases },
      calc: { type: "set", values: { total: "1 + ".repeat(600) } },
    } as never,
    [
      { from: "start", to: "ask" },
      { from: "start", to: "pick", output: "c0" },
      { from: "start", to: "calc" },
    ],
  ).map((one) => one.message);
  expect(found.some((m) => /ask.*200/.test(m))).toBe(true);
  expect(found.some((m) => /pick.*20 cases/.test(m))).toBe(true);
  expect(found.some((m) => /calc.*2,000/.test(m))).toBe(true);
});

test("NARROW-5: fitting the flow never shrinks it below a size its text can be read at", () => {
  expect(FIT.minZoom).toBeGreaterThanOrEqual(0.7);
});

test("POLISH-005: a flow too wide to read whole at 0.7 opens on its first step, a touch target; one that fits is fitted whole (#549)", () => {
  // Fernhill's billing/chase-unpaid, about 980 by 150 flow units, its first step at the left.
  const flow = { x: 0, y: 0, width: 980, height: 150 };
  const start = { x: 0, y: 40, height: 60 };
  // 1440 px: whole and centred, as the canvas fits it.
  const laptop = readableView(flow, { width: 963, height: 600 }, "horizontal", 16, { start });
  expect(laptop.zoom).toBeGreaterThanOrEqual(FIT.minZoom);
  expect(laptop.x).toBeCloseTo(963 / 2 - 490 * laptop.zoom);
  // 768 and 390 px: on the first step at the left, centred on it, at a zoom it can be tapped at.
  for (const frame of [
    { width: 704, height: 600 },
    { width: 390, height: 450 },
  ]) {
    const view = readableView(flow, frame, "horizontal", 16, { start });
    expect(view.zoom).toBe(TOUCH_ZOOM);
    expect(view.x).toBe(16);
    expect(view.y).toBeCloseTo(frame.height / 2 - 70 * TOUCH_ZOOM);
  }
  // Drawn downwards and longer than the canvas: from its top, clear of the Add step button.
  const down = readableView(
    { x: 0, y: 0, width: 300, height: 1400 },
    { width: 963, height: 600 },
    "vertical",
    16,
    { top: 56 },
  );
  expect(down.y).toBe(56);
  expect(down.zoom).toBe(1);
});

test("POLISH-005: a wide flow opens on its first step: nothing leads to it, furthest left, then highest", () => {
  const at = (id: string, x: number, y: number) => ({ id, position: { x, y } });
  const steps = [at("find", 300, 0), at("weekly", 0, 80), at("by_hand", 0, 0), at("chase", 600, 0)];
  const edges = [{ target: "find" }, { target: "chase" }];
  expect(firstStepOf(steps, edges)).toBe("by_hand");
  expect(firstStepOf([at("a", 0, 0), at("b", 100, 0)], [{ target: "a" }, { target: "b" }])).toBe(
    "a",
  );
  expect(firstStepOf([], [])).toBeUndefined();
});

test("an event start's filter that reads trigger is a problem, since only event is there (FLW-filter)", () => {
  const listen = (filter: string) => ({
    listen: { type: "trigger", trigger: { type: "event", event: "orders/paid", filter } },
  });
  expect(problemsOf(listen("event.payload.amount > 100"), [])).toEqual([]);
  expect(problemsOf(listen("trigger.amount > 100"), [])).toEqual([
    "listen's filter reads trigger, which an event start does not have. Read the event instead: event.payload or event.name.",
  ]);
});

describe("the canvas by keyboard (#159)", () => {
  // Two starts lead to quote, quote to route; route's cases: large to approve, otherwise to place.
  const steps = [
    { id: "low", position: { x: 0, y: 0 } },
    { id: "by_hand", position: { x: 300, y: 0 } },
    { id: "quote", position: { x: 150, y: 150 } },
    { id: "route", position: { x: 150, y: 300 } },
    { id: "approve", position: { x: 0, y: 450 } },
    { id: "place", position: { x: 300, y: 450 } },
  ];
  const links = [
    { source: "low", target: "quote", sourceHandle: "next" },
    { source: "by_hand", target: "quote", sourceHandle: "next" },
    { source: "quote", target: "route", sourceHandle: "next" },
    { source: "route", target: "place", sourceHandle: "case:otherwise" },
    { source: "route", target: "approve", sourceHandle: "case:large" },
  ];
  const rank = (_step: string, handle: string) =>
    ["case:large", "case:otherwise", "error"].indexOf(handle);
  const go = (from: string | undefined, key: string, direction: "vertical" | "horizontal") => {
    const way = wayOf(key, direction);
    return way ? stepToward(from, way, steps, links, direction, rank) : undefined;
  };

  test("drawn top to bottom, Down goes along the flow, Up back, and Right and Left across", () => {
    expect(go("quote", "ArrowDown", "vertical")).toBe("route");
    // A branch goes on by its first case, in the order the cases are tried.
    expect(go("route", "ArrowDown", "vertical")).toBe("approve");
    expect(go("approve", "ArrowRight", "vertical")).toBe("place");
    expect(go("place", "ArrowLeft", "vertical")).toBe("approve");
    expect(go("route", "ArrowUp", "vertical")).toBe("quote");
    // The starts are side by side: across goes from one to the next.
    expect(go("low", "ArrowRight", "vertical")).toBe("by_hand");
    expect(go("place", "ArrowDown", "vertical")).toBeUndefined();
    // With nothing focused, the first arrow goes to the step the flow starts from.
    expect(go(undefined, "ArrowDown", "vertical")).toBe("low");
  });

  test("drawn left to right, Right goes along the flow and Down across", () => {
    expect(go("quote", "ArrowRight", "horizontal")).toBe("route");
    expect(go("route", "ArrowLeft", "horizontal")).toBe("quote");
    expect(go("approve", "ArrowDown", "horizontal")).toBe("place");
    expect(go("place", "ArrowUp", "horizontal")).toBe("approve");
    expect(wayOf("Enter", "horizontal")).toBeUndefined();
  });

  test("C connects by the next way out to the step after it first; arrows choose, Enter connects", () => {
    const ports = [{ id: "next", label: "" }];
    const started = startConnecting("quote", ports, steps, links, new Set(["low", "by_hand"]));
    expect(started?.phase).toBe("target");
    // Where next already goes is offered first, then the rest after it along the flow.
    expect(started?.targets).toEqual(["route", "place", "approve"]);
    expect(connectingWords(started as Connecting)).toBe(
      "Connecting quote by next to route, 1 of 3. Arrows choose the step, Enter connects, Escape cancels.",
    );
    const moved = connectKey(started as Connecting, "ArrowDown", links);
    const on = (moved as { connecting: Connecting }).connecting;
    expect(on.targets[on.target]).toBe("place");
    expect(connectKey(on, "Enter", links)).toEqual({
      done: { source: "quote", handle: "next", target: "place" },
    });
    expect(connectKey(on, "Escape", links)).toEqual({ cancel: true });
    expect(connectKey(on, "x", links)).toBeUndefined();
  });

  test("a step with several ways out chooses the way first, and the step it already goes to comes first", () => {
    const ports = [
      { id: "case:large", label: "large" },
      { id: "case:otherwise", label: "otherwise" },
      { id: "error", label: "on error" },
    ];
    const started = startConnecting("route", ports, steps, links, new Set(["low", "by_hand"]));
    expect(started?.phase).toBe("port");
    const second = (
      connectKey(started as Connecting, "ArrowRight", links) as { connecting: Connecting }
    ).connecting;
    expect(second.ports[second.port]?.id).toBe("case:otherwise");
    expect(second.targets[second.target]).toBe("place");
    const chosen = (connectKey(second, "Enter", links) as { connecting: Connecting }).connecting;
    expect(chosen.phase).toBe("target");
    expect(connectKey(chosen, "Enter", links)).toEqual({
      done: { source: "route", handle: "case:otherwise", target: "place" },
    });
    // A step with no way out cannot start one.
    expect(startConnecting("place", [], steps, links)).toBeUndefined();
  });

  test("a flow drawn downwards opens as wide as a phone, from its top, and a card stays a touch target", () => {
    const wide = fitAcross({ x: 0, y: 0, width: 600, height: 1400 }, { width: 390, height: 600 });
    expect(wide.zoom).toBe(TOUCH_ZOOM);
    expect(wide.y).toBe(16);
    expect(60 * wide.zoom).toBeGreaterThanOrEqual(44);
    const narrow = fitAcross(
      { x: 100, y: 50, width: 300, height: 1400 },
      { width: 390, height: 600 },
    );
    expect(narrow.zoom).toBe(1);
    // Centred across the screen.
    expect(narrow.x + 250 * narrow.zoom).toBe(195);
  });
});
