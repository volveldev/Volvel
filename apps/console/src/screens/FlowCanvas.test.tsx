// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { drawnConnections, FlowCanvas } from "./FlowCanvas.tsx";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const nodes = {
  start: { type: "trigger", trigger: { type: "webhook" } },
  check: { type: "script", script: "orders/check" },
  route: { type: "branch", cases: [{ name: "large", when: "trigger.total > 1000.0" }] },
  approve: { type: "approval", title: "Approve a large order" },
  send: { type: "script", script: "orders/send-to-erp" },
  report: { type: "set", values: {} },
};
const edges = [
  { from: "start", to: "check" },
  { from: "check", to: "route" },
  { from: "route", to: "approve", output: "large" },
  { from: "route", to: "send", output: "otherwise" },
  { from: "approve", to: "send", output: "approved" },
  { from: "send", to: "report", error: true },
];
const place = (id: string) =>
  document.querySelector(`.react-flow__node[data-id="${id}"]`) as HTMLElement;

beforeEach(() => {
  // happy-dom measures nothing; a card must have a size for the canvas to place it.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(232);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

test("every step is a card that says what it is and how it went, and a step the run did not reach says so", async () => {
  render(
    <FlowCanvas
      nodes={nodes}
      edges={edges}
      layout={{}}
      direction="horizontal"
      statuses={{
        start: "succeeded",
        check: "succeeded",
        route: "succeeded",
        approve: "waiting_approval",
      }}
      selected="approve"
      onSelect={() => {}}
    />,
  );
  await waitFor(() => expect(place("approve")).not.toBeNull());
  expect(place("approve").getAttribute("aria-label")).toBe(
    "approve, approval, Approve a large order, Waiting for approval",
  );
  expect(place("check").getAttribute("aria-label")).toContain("Succeeded");
  expect(place("send").getAttribute("aria-label")).toBe(
    "send, script, orders/send-to-erp, Not reached",
  );
  expect(screen.getAllByText("Not reached")).toHaveLength(2);
});

test("a read-only canvas has no way to connect, drag, add or delete", async () => {
  render(<FlowCanvas nodes={nodes} edges={edges} layout={{}} direction="vertical" />);
  await waitFor(() => expect(place("check")).not.toBeNull());
  expect(document.querySelectorAll(".react-flow__handle.connectable").length).toBe(0);
  expect(document.querySelector('button[aria-label^="Add a step"]')).toBeNull();
  expect(place("check").classList.contains("draggable")).toBe(false);
  expect(place("check").classList.contains("selectable")).toBe(false);
});

test("a canvas with onMove lets a step be nudged by the keyboard and says where all steps are", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const onMove = vi.fn();
  render(
    <FlowCanvas
      nodes={nodes}
      edges={edges}
      layout={{ check: { x: 400, y: 300 } }}
      direction="horizontal"
      onMove={onMove}
    />,
  );
  await waitFor(() => expect(place("check")).not.toBeNull());
  expect(place("check").style.transform).toContain("400px,300px");
  expect(place("check").classList.contains("draggable")).toBe(true);
  // The canvas moves a step by key only where the focus ring shows; happy-dom has no such state.
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (
    this: Element,
    query: string,
  ) {
    return query === ":focus-visible" ? true : matches.call(this, query);
  });
  place("check").focus();
  fireEvent.keyDown(place("check"), { key: "Enter" });
  await waitFor(() => expect(place("check").classList.contains("selected")).toBe(true));
  fireEvent.keyDown(place("check"), { key: "ArrowRight" });
  await vi.advanceTimersByTimeAsync(700);
  await waitFor(() => expect(onMove).toHaveBeenCalled());
  const all = onMove.mock.calls.at(-1)?.[0] as Record<string, { x: number; y: number }>;
  expect(Object.keys(all).sort()).toEqual(Object.keys(nodes).sort());
  expect(all.check?.x).toBeGreaterThan(400);
});

test("choosing a step with Enter tells the page", async () => {
  const onSelect = vi.fn();
  render(
    <FlowCanvas
      nodes={nodes}
      edges={edges}
      layout={{}}
      direction="horizontal"
      onSelect={onSelect}
    />,
  );
  await waitFor(() => expect(place("route")).not.toBeNull());
  place("route").focus();
  fireEvent.keyDown(place("route"), { key: "Enter" });
  await waitFor(() => expect(onSelect).toHaveBeenCalledWith("route"));
});

test("a flow with no steps says so", () => {
  render(<FlowCanvas nodes={{}} edges={[]} layout={{}} direction="horizontal" />);
  expect(screen.getByText("This flow has no steps yet.")).toBeTruthy();
});

test("a card's text is the console's type tokens, not a fixed size", async () => {
  render(<FlowCanvas nodes={nodes} edges={edges} layout={{}} direction="horizontal" />);
  await waitFor(() => expect(place("check")).not.toBeNull());
  expect(place("check").innerHTML).toMatch(/text-code|text-meta/);
  expect(place("check").innerHTML).not.toMatch(/font-size|text-\[\d/);
});

test("the connections taken in a run are drawn strong and the others recede, with the words to say so", () => {
  const runs = new Map([
    ["start", { state: "succeeded" as const }],
    ["check", { state: "succeeded" as const }],
    ["route", { state: "failed" as const }],
    ["report", { state: "succeeded" as const }],
  ]);
  const drawn = drawnConnections(edges, runs);
  const by = (to: string) => drawn.find((edge) => edge.target === to);
  expect(by("check")?.style?.stroke).toBe("var(--vx-action)");
  expect((by("check") as { ariaLabel?: string }).ariaLabel).toContain("taken in this run");
  expect((by("approve") as { ariaLabel?: string }).ariaLabel).toContain("not taken");
  expect(by("report")?.label).toBe("on error");
  expect(drawnConnections(edges, undefined)[0]?.style?.opacity).toBeUndefined();
});

test("with the run's own record, a connection is taken by the case the step chose, not guessed from its ends", () => {
  const routes = new Map([
    ["e0-start-check--", "taken" as const],
    ["e1-check-route--", "dead" as const],
  ]);
  const drawn = drawnConnections(edges, undefined, routes);
  expect(drawn[0]?.style?.stroke).toBe("var(--vx-action)");
  expect(drawn[1]?.style?.strokeDasharray).toBe("5 4");
  expect((drawn[1] as { ariaLabel?: string }).ariaLabel).toContain("not taken");
});
