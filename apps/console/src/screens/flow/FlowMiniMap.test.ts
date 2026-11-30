import { expect, test } from "vitest";
import { miniMapClass, miniMapPaint, miniMapStroke } from "./FlowMiniMap.tsx";

const step = (id: string, type: string, selected = false) => ({
  data: { id, node: { type } as never },
  selected,
});

test("a step on the minimap is painted in its kind's ink, from the shared kind table", () => {
  const none = new Map<string, string[]>();
  expect(miniMapPaint(step("start", "trigger"), none).fill).toBe("var(--vx-kind-start)");
  expect(miniMapPaint(step("price", "script"), none).fill).toBe("var(--vx-kind-script)");
  expect(miniMapPaint(step("route", "branch"), none).fill).toBe("var(--vx-kind-logic)");
  expect(miniMapPaint(step("meet", "join"), none).fill).toBe("var(--vx-kind-logic)");
  expect(miniMapPaint(step("ok", "approval"), none).fill).toBe("var(--vx-kind-wait)");
  expect(miniMapPaint(step("odd", "unknown"), none).fill).toBe("var(--vx-line-strong)");
  // At rest the outline is the fill: no outline shows.
  expect(miniMapPaint(step("price", "script"), none).stroke).toBe("var(--vx-kind-script)");
});

test("a step with problems is outlined in danger, the chosen one outlined and thicker", () => {
  const problems = new Map([["meet", ["meet waits for nothing."]]]);
  expect(miniMapPaint(step("meet", "join"), problems).stroke).toBe("var(--vx-danger)");
  expect(miniMapPaint(step("meet", "join", true), problems).stroke).toBe("var(--vx-danger)");
  expect(miniMapPaint(step("price", "script", true), problems).stroke).toBe("var(--vx-ink)");
  expect(miniMapStroke(true)).toBeGreaterThan(miniMapStroke(false));
});

test("the map shows from lg up, from sm only when asked for, and never on a phone", () => {
  expect(miniMapClass(false)).toBe("max-lg:hidden");
  expect(miniMapClass(true)).toBe("max-sm:hidden");
});
