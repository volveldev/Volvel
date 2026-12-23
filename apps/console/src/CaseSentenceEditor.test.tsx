// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { FlowScope } from "@volvel/manifest";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ExpressionPreview, PREVIEW_DELAY_MS } from "./screens/CelField.tsx";
import { FlowScopeContext, type FlowScopeValue } from "./screens/FlowScope.tsx";
import { CasesEditor } from "./screens/flow/BranchCases.tsx";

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

/** Opens a case's editor by its row, as a person does. */
const openCase = (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${name}\\b`) }));
  return screen.getByRole("group", { name: `Case ${name}` });
};

const last = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.at(-1)?.[0] as { when: string }[];

test("a case reads as a sentence, and 'or' with an amount writes the expression", () => {
  const spy = vi.fn();
  render(<Editor start={[{ name: "large", when: "quote.needs_approval" }]} onChange={spy} />);
  const group = openCase("large");
  // The chip reads "quote · needs_approval", its root in its own span for the kind colour.
  expect(
    within(group).getByText(
      (_, el) =>
        el?.textContent === "quote · needs_approval" &&
        el.tagName === "SPAN" &&
        el.hasAttribute("data-vx-kind"),
    ),
  ).toBeTruthy();
  // A yes/no value is "is true" or "is false", two halves, with its type beside its chip.
  expect((within(group).getByLabelText("is true") as HTMLInputElement).checked).toBe(true);
  expect(within(group).getByText("yes/no")).toBeTruthy();
  // A yes/no value has no value box.
  expect(within(group).queryByLabelText("Condition 1: value")).toBeNull();

  fireEvent.click(within(group).getByRole("button", { name: "Or" }));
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
    "is more than",
    "is less than",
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
  expect(last(spy)[0]?.when).toBe("quote.needs_approval || quote.amount > 500");
  // Two joined one way: the other is chosen beside them.
  fireEvent.click(within(group).getByLabelText("And"));
  expect(last(spy)[0]?.when).toBe("quote.needs_approval && quote.amount > 500");
});

test("a case no sentence can say opens as an expression and is not rewritten", () => {
  const spy = vi.fn();
  render(<Editor start={[{ name: "odd", when: "a && (b || c)" }]} onChange={spy} />);
  const group = openCase("odd");
  expect(within(group).getByText(/cannot say this one/)).toBeTruthy();
  expect(within(group).queryByText("Show as a sentence")).toBeNull();
  expect(spy).not.toHaveBeenCalled();
});

test("an enum offers its values as a select", () => {
  render(<Editor start={[{ name: "t", when: "quote.tier == 'gold'" }]} />);
  const group = openCase("t");
  const value = within(group).getByLabelText("Condition 1: value") as HTMLSelectElement;
  expect(value.tagName).toBe("SELECT");
  expect([...value.options].map((one) => one.value)).toEqual(["", "gold", "basic"]);
  expect(value.value).toBe("gold");
});

test("a value outside the field's values is sized to its text and never cut", () => {
  render(<Editor start={[{ name: "t", when: "quote.tier == 'eastside'" }]} />);
  const group = openCase("t");
  const value = within(group).getByLabelText("Condition 1: value") as HTMLSelectElement;
  expect([...value.options].map((one) => one.value)).toContain("eastside");
  expect(value.value).toBe("eastside");
  expect(value.style.width).toContain("calc(8ch");
  const operator = within(group).getByLabelText("Condition 1: operator") as HTMLSelectElement;
  expect(operator.style.width).toMatch(/^calc\(\d+ch/);
});

test("a typed value's box grows with what is typed", () => {
  render(<Editor start={[{ name: "t", when: "quote.amount > 500" }]} />);
  openCase("t");
  const value = screen.getByLabelText("Condition 1: value") as HTMLInputElement;
  expect(value.style.width).toContain("calc(4ch");
  fireEvent.change(value, { target: { value: "1234567" } });
  expect((screen.getByLabelText("Condition 1: value") as HTMLInputElement).style.width).toContain(
    "calc(7ch",
  );
});

test("a case from the sentence view can be written as an expression and read back", () => {
  render(<Editor start={[{ name: "t", when: "quote.amount > 500" }]} />);
  const group = openCase("t");
  fireEvent.click(within(group).getByText("Write as an expression"));
  expect(within(group).getByText("Show as a sentence")).toBeTruthy();
  fireEvent.click(within(group).getByText("Show as a sentence"));
  expect(within(group).getByLabelText("Condition 1: operator")).toBeTruthy();
});

test("a new case is empty and says so, and 'otherwise' is drawn last", async () => {
  const spy = vi.fn();
  render(<Editor start={[{ name: "a", when: "quote.needs_approval" }]} onChange={spy} />);
  fireEvent.click(screen.getByRole("button", { name: "Case" }));
  expect(last(spy).at(-1)?.when).toBe("");
  // The new case's editor opens on its own, and its row says it has no condition yet.
  expect(await screen.findByRole("group", { name: "Case case_2" })).toBeTruthy();
  expect(screen.getByText("Select a value")).toBeTruthy();
  expect(screen.getByText("No condition yet.")).toBeTruthy();
  expect(screen.getByText("when no case holds")).toBeTruthy();
});

test("with no run nothing is claimed; with one the case says which way it went", async () => {
  render(<Editor start={[{ name: "a", when: "quote.needs_approval" }]} />);
  openCase("a");
  expect(screen.queryByText(/Test run/)).toBeNull();
  cleanup();
  vi.useFakeTimers();
  render(<Editor start={[{ name: "a", when: "quote.needs_approval" }]} took="a" run />);
  openCase("a");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS + 10);
  });
  const line = screen.getByText(/Test run: true, so the run went this way/);
  expect(line.className).toContain("text-success");
});

test("the cases are tried in order: each row says its place, and Alt+Up moves a case earlier", () => {
  const spy = vi.fn();
  render(
    <Editor
      start={[
        { name: "large", when: "quote.needs_approval" },
        { name: "small", when: "quote.amount < 50" },
      ]}
      onChange={spy}
    />,
  );
  const list = screen.getByRole("list", { name: "Cases, tried in order" });
  expect(within(list).getByText("1st")).toBeTruthy();
  expect(within(list).getByText("2nd")).toBeTruthy();
  const small = screen.getByRole("button", { name: /^small\b/ });
  fireEvent.keyDown(small, { key: "ArrowUp", altKey: true });
  expect((last(spy) as unknown as { name: string }[]).map((one) => one.name)).toEqual([
    "small",
    "large",
  ]);
  // Up alone does nothing: the row is the keyboard's, and only Alt moves it.
  spy.mockClear();
  fireEvent.keyDown(screen.getByRole("button", { name: /^large\b/ }), { key: "ArrowUp" });
  expect(spy).not.toHaveBeenCalled();
});

test("a yes/no case switched to is false writes the negation, and the row's sentence follows", () => {
  const spy = vi.fn();
  render(<Editor start={[{ name: "large", when: "quote.needs_approval" }]} onChange={spy} />);
  const group = openCase("large");
  fireEvent.click(within(group).getByLabelText("is false"));
  expect(last(spy)[0]?.when).toBe("!quote.needs_approval");
  const row = screen.getByRole("button", { name: /^large\b/ });
  expect(row.textContent).toContain("is false");
});

test("a branch with no cases says every run leaves by otherwise, and a case can be removed", async () => {
  const spy = vi.fn();
  render(<Editor start={[{ name: "a", when: "quote.needs_approval" }]} onChange={spy} />);
  openCase("a");
  fireEvent.click(screen.getByRole("button", { name: "Remove case" }));
  await waitFor(() => expect(last(spy)).toEqual([]));
  expect(screen.queryByRole("list", { name: "Cases, tried in order" })).toBeNull();
  expect(screen.getByText(/every run goes this way/)).toBeTruthy();
});

test("a case removed as the list goes is still removed, one time", async () => {
  const spy = vi.fn();
  render(<Editor start={[{ name: "a", when: "quote.needs_approval" }]} onChange={spy} />);
  openCase("a");
  fireEvent.click(screen.getByRole("button", { name: "Remove case" }));
  cleanup();
  expect(last(spy)).toEqual([]);
  const times = spy.mock.calls.length;
  await new Promise((done) => setTimeout(done, 300));
  expect(spy).toHaveBeenCalledTimes(times);
});
