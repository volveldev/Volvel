// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { FlowScope } from "@volvel/manifest";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ExpressionPreview, PREVIEW_DELAY_MS } from "./screens/CelField.tsx";
import { CasesEditor } from "./screens/FlowEditor.tsx";
import { FlowScopeContext, type FlowScopeValue } from "./screens/FlowScope.tsx";

const scope: FlowScope = {
  roots: {
    quote: {
      type: {
        kind: "object",
        open: false,
        fields: {
          needs_approval: { type: { kind: "bool" }, optional: false },
          amount: { type: { kind: "double" }, optional: false },
          tier: { type: { kind: "string", enum: ["gold", "basic"] }, optional: false },
          note: { type: { kind: "string" }, optional: true },
        },
      },
      presence: "certain",
    },
  },
  absent: [],
};
const shared: FlowScopeValue = {
  node: "route",
  scopeOf: () => scope,
  samples: undefined,
  contracts: "ready",
  steps: [{ id: "quote", kind: "script", label: "quote" }],
  problems: [],
};

let asked: string[];
beforeEach(() => {
  asked = [];
  vi.stubGlobal("fetch", async (address: string) => {
    asked.push(address);
    return new Response(JSON.stringify({ value: true, flowRun: { id: "r1" } }), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function Editor({
  start,
  onChange,
  took,
  run,
}: {
  start: { name: string; when: string }[];
  onChange?: (cases: { name: string; when: string }[]) => void;
  took?: string | null;
  run?: boolean;
}) {
  const [cases, setCases] = useState(start);
  return (
    <ExpressionPreview.Provider
      value={{
        root: "/t",
        flowRun: run ? "r1" : undefined,
        flow: run ? "orders/x" : undefined,
        version: "1",
      }}
    >
      <FlowScopeContext.Provider value={shared}>
        <CasesEditor
          cases={cases}
          took={took ?? null}
          onChange={(next) => {
            setCases(next);
            onChange?.(next);
          }}
        />
      </FlowScopeContext.Provider>
    </ExpressionPreview.Provider>
  );
}

const last = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.at(-1)?.[0] as { when: string }[];

test("a case reads as a sentence, and 'or' with an amount writes the expression", () => {
  const spy = vi.fn();
  render(<Editor start={[{ name: "large", when: "quote.needs_approval" }]} onChange={spy} />);
  const group = screen.getByRole("group", { name: "Case large" });
  // The chip reads "quote · needs_approval", its root in its own span for the kind colour.
  expect(
    within(group).getByText(
      (_, el) =>
        el?.textContent === "quote · needs_approval" &&
        el.tagName === "SPAN" &&
        el.hasAttribute("data-vx-kind"),
    ),
  ).toBeTruthy();
  const operator = within(group).getByLabelText("Condition 1: operator") as HTMLSelectElement;
  expect(operator.value).toBe("true");
  // A yes/no value has no value box.
  expect(within(group).queryByLabelText("Condition 1: value")).toBeNull();

  fireEvent.click(within(group).getByText("Add condition"));
  fireEvent.click(within(group).getByLabelText("Condition 2: field: choose a value"));
  const box = within(group).getByRole("combobox", { name: "Condition 2: field" });
  fireEvent.change(box, { target: { value: "quote.amount" } });
  fireEvent.keyDown(box, { key: "Enter" });
  const second = within(group).getByRole("group", { name: "Condition 2" });
  // A number offers its comparisons.
  const options = [
    ...(within(second).getByLabelText("Condition 2: operator") as HTMLSelectElement).options,
  ].map((one) => one.text);
  expect(options).toEqual([
    "is",
    "is not",
    "is over",
    "is under",
    "is at least",
    "is at most",
    "is between",
  ]);
  fireEvent.change(within(second).getByLabelText("Condition 2: operator"), {
    target: { value: "over" },
  });
  fireEvent.change(within(second).getByLabelText("Condition 2: value"), {
    target: { value: "500" },
  });
  fireEvent.click(within(group).getByLabelText("Or"));
  expect(last(spy)[0]?.when).toBe("quote.needs_approval || quote.amount > 500");
});

test("a case no sentence can say opens as an expression and is not rewritten", () => {
  const spy = vi.fn();
  render(<Editor start={[{ name: "odd", when: "a && (b || c)" }]} onChange={spy} />);
  const group = screen.getByRole("group", { name: "Case odd" });
  expect(within(group).getByText(/cannot say this one/)).toBeTruthy();
  expect(within(group).queryByText("Show as a sentence")).toBeNull();
  expect(spy).not.toHaveBeenCalled();
});

test("an enum offers its values as a select", () => {
  render(<Editor start={[{ name: "t", when: "quote.tier == 'gold'" }]} />);
  const group = screen.getByRole("group", { name: "Case t" });
  const value = within(group).getByLabelText("Condition 1: value") as HTMLSelectElement;
  expect(value.tagName).toBe("SELECT");
  expect([...value.options].map((one) => one.value)).toEqual(["", "gold", "basic"]);
  expect(value.value).toBe("gold");
});

test("a value outside the field's values is sized to its text and never cut", () => {
  render(<Editor start={[{ name: "t", when: "quote.tier == 'eastside'" }]} />);
  const group = screen.getByRole("group", { name: "Case t" });
  const value = within(group).getByLabelText("Condition 1: value") as HTMLSelectElement;
  expect([...value.options].map((one) => one.value)).toContain("eastside");
  expect(value.value).toBe("eastside");
  expect(value.style.width).toContain("calc(8ch");
  const operator = within(group).getByLabelText("Condition 1: operator") as HTMLSelectElement;
  expect(operator.style.width).toMatch(/^calc\(\d+ch/);
});

test("a typed value's box grows with what is typed", () => {
  render(<Editor start={[{ name: "t", when: "quote.amount > 500" }]} />);
  const value = screen.getByLabelText("Condition 1: value") as HTMLInputElement;
  expect(value.style.width).toContain("calc(4ch");
  fireEvent.change(value, { target: { value: "1234567" } });
  expect((screen.getByLabelText("Condition 1: value") as HTMLInputElement).style.width).toContain(
    "calc(7ch",
  );
});

test("a case from the sentence view can be written as an expression and read back", () => {
  render(<Editor start={[{ name: "t", when: "quote.amount > 500" }]} />);
  const group = screen.getByRole("group", { name: "Case t" });
  fireEvent.click(within(group).getByText("Write as an expression"));
  expect(within(group).getByText("Show as a sentence")).toBeTruthy();
  fireEvent.click(within(group).getByText("Show as a sentence"));
  expect(within(group).getByLabelText("Condition 1: operator")).toBeTruthy();
});

test("a new case is empty and says so, and 'otherwise' is drawn last", () => {
  const spy = vi.fn();
  render(<Editor start={[{ name: "a", when: "quote.needs_approval" }]} onChange={spy} />);
  fireEvent.click(screen.getByText("Add a case"));
  expect(last(spy).at(-1)?.when).toBe("");
  expect(screen.getByText("Choose a value")).toBeTruthy();
  expect(screen.getByText("Case: otherwise")).toBeTruthy();
  expect(screen.getByText("When no case holds.")).toBeTruthy();
});

test("with no run nothing is claimed; with one the case says which way it went", async () => {
  render(<Editor start={[{ name: "a", when: "quote.needs_approval" }]} took="a" />);
  expect(screen.queryByText(/With the test run/)).toBeNull();
  cleanup();
  vi.useFakeTimers();
  render(<Editor start={[{ name: "a", when: "quote.needs_approval" }]} took="a" run />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS + 10);
  });
  expect(screen.getByText(/With the test run: true, so it went this way/)).toBeTruthy();
});
