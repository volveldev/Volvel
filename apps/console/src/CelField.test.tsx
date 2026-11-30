// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CheckOptions } from "@volvel/manifest";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CelField, ExpressionPreview, PREVIEW_DELAY_MS, shortJson } from "./screens/CelField.tsx";
import { FlowScopeContext, type FlowScopeValue } from "./screens/FlowScope.tsx";

const root = "/tenants/t1/workspaces/w1";
let asked: URLSearchParams[];
let answer: (query: URLSearchParams) => unknown;

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  answer = (query) => ({
    value: query.get("expression") === "true" ? true : 42,
    flowRun: { id: "r1" },
  });
  vi.stubGlobal("fetch", async (address: string) => {
    const query = new URL(address, "http://x").searchParams;
    asked.push(query);
    return new Response(JSON.stringify(answer(query)), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Field({
  start = "",
  noRun,
  condition,
  items,
}: {
  start?: string;
  noRun?: boolean;
  condition?: boolean;
  items?: string;
}) {
  const [value, setValue] = useState(start);
  return (
    <ExpressionPreview.Provider
      value={{ root, flowRun: noRun ? undefined : "r1", flow: "orders/intake", version: "1" }}
    >
      <CelField
        name="x"
        label="Expression"
        value={value}
        onChange={setValue}
        condition={condition}
        items={items}
      />
    </ExpressionPreview.Provider>
  );
}

const settle = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PREVIEW_DELAY_MS + 10);
  });
};

test("asks once typing stops, against the test run, and shows what it gives", async () => {
  render(<Field />);
  fireEvent.click(screen.getByRole("button", { name: /^Expression/ }));
  const input = screen.getByLabelText("Expression");
  for (const text of ["s", "st", "steps.totals.output.count"]) {
    fireEvent.change(input, { target: { value: text } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
  }
  expect(asked).toHaveLength(0);
  await settle();
  expect(asked).toHaveLength(1);
  expect(Object.fromEntries(asked[0] as URLSearchParams)).toEqual({
    expression: "steps.totals.output.count",
    flowRun: "r1",
  });
  expect(screen.getByRole("status").textContent).toBe("Gives 42");
});

test("an error is said in the engine's words, and with no run, what to do", async () => {
  answer = () => ({ error: "No such key: phnoe", flowRun: { id: "r1" } });
  render(<Field start="steps.lookup.output.phnoe" />);
  await settle();
  expect(screen.getByRole("status").textContent).toBe("No such key: phnoe");
  cleanup();
  answer = () => ({ note: "Run a test to see its value.", flowRun: null });
  render(<Field start="trigger.x" noRun />);
  await settle();
  expect(asked.at(-1)?.get("flow")).toBe("orders/intake");
  expect(screen.getByRole("status").textContent).toBe("Run a test to see its value.");
});

test("a case that gives something other than true or false says so, and a foreach sends its items", async () => {
  render(<Field start="steps.totals.output.count" condition />);
  await settle();
  expect(screen.getByRole("status").textContent).toMatch(
    /Gives 42 — a case must give true or false/,
  );
  cleanup();
  render(<Field start="true" condition />);
  await settle();
  expect(screen.getByRole("status").textContent).toBe("Gives true");
  cleanup();
  render(<Field start="item.sku" items="trigger.items" />);
  await settle();
  expect(asked.at(-1)?.get("items")).toBe("trigger.items");
  // An empty field asks nothing.
  cleanup();
  const before = asked.length;
  render(<Field start="  " />);
  await settle();
  expect(asked).toHaveLength(before);
});

test("a long value is shortened to one line", () => {
  expect(shortJson({ a: 1 })).toBe('{"a":1}');
  expect(shortJson("x".repeat(500))).toHaveLength(160);
  expect(shortJson(undefined)).toBe("null");
});

test("at rest the field shows chips; Enter opens the editor and Escape returns, keeping the text", () => {
  render(<Field start="trigger.quantity" />);
  const chip = screen.getByRole("button", { name: /^Expression/ });
  expect(chip.textContent).toContain("trigger · quantity");
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(chip);
  const box = screen.getByRole("textbox", { name: "Expression" }) as HTMLTextAreaElement;
  expect(box.value).toBe("trigger.quantity");
  fireEvent.change(box, { target: { value: "trigger.quantity + 1" } });
  fireEvent.keyDown(box, { key: "Escape" });
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByRole("button", { name: /^Expression/ }).textContent).toContain(
    "trigger.quantity + 1",
  );
  // Focus is back on the chips.
  expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Expression/ }));
  fireEvent.click(screen.getByRole("button", { name: /^Expression/ }));
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Expression" }), { key: "Enter" });
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("Open editor shows the data you can use and what it gives", async () => {
  render(<Field start="trigger.x" />);
  fireEvent.click(screen.getByRole("button", { name: "Open editor for Expression" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(screen.getByText("Data you can use here")).toBeTruthy();
  expect(screen.getByText("With the test run's data, this gives")).toBeTruthy();
});

test("the chips' accessible name is the label and then the words shown on them", () => {
  render(<Field start="trigger.quantity" />);
  expect(screen.getByRole("button", { name: "Expression trigger · quantity" })).toBeTruthy();
});

// A field inside a flow editor: its scope, and the options its place in the step is checked with.
const trigger = (fields: Record<string, { type: object; optional: boolean }>) => ({
  roots: {
    trigger: {
      type: { kind: "object", fields, open: false },
      presence: "certain" as const,
    },
  },
  absent: [],
});

function InFlow({
  start,
  scope,
  check,
}: {
  start: string;
  scope: ReturnType<typeof trigger>;
  check: CheckOptions;
}) {
  const shared = {
    node: "pick",
    scopeOf: () => scope,
    checkOf: () => check,
    samples: undefined,
    contracts: "ready" as const,
    steps: [],
    problems: [],
  } as unknown as FlowScopeValue;
  return (
    <FlowScopeContext.Provider value={shared}>
      <CelField name="x" label="Expression" value={start} onChange={() => {}} field="input" />
    </FlowScopeContext.Provider>
  );
}

const marked = (kind: "danger" | "attention") =>
  document.querySelectorAll(`[data-cel-chips] [class*="decoration-${kind}"]`).length;

test("a warning shows at rest as an error does: a quieter colour, on the chip and on the box", () => {
  const sku = { sku: { type: { kind: "string" as const }, optional: false } };
  const shape = { kind: "object" as const, fields: sku, open: false as const };
  // A key the object does not take is a warning, not an error.
  render(<InFlow start="{'sku': 'A', 'colour': 'red'}" scope={trigger(sku)} check={{ shape }} />);
  const box = document.querySelector("[data-cel-chips]");
  expect(document.querySelector("[data-cel-box]")?.className).toContain("border-attention");
  expect(box?.getAttribute("aria-invalid")).toBeNull();
  expect(marked("attention")).toBeGreaterThan(0);
  expect(marked("danger")).toBe(0);
  expect(document.querySelector(".text-attention")).not.toBeNull();
});

test("a script input's map shape and kind, given by its place in the step, mark the box too (#197)", () => {
  const sku = { sku: { type: { kind: "string" }, optional: false } };
  const shape = {
    kind: "object" as const,
    fields: { sku: { type: { kind: "string" as const }, optional: false } },
    open: false as const,
  };
  // The box asks the flow's scope for the options of its field: no `expect` is passed to it.
  render(<InFlow start="{'other': 1}" scope={trigger(sku)} check={{ shape }} />);
  const box = document.querySelector("[data-cel-chips]");
  expect(box?.getAttribute("aria-invalid")).toBe("true");
  expect(document.querySelector("[data-cel-box]")?.className).toContain("border-danger");
  expect(marked("danger")).toBeGreaterThan(0);
  cleanup();
  render(<InFlow start="'many'" scope={trigger(sku)} check={{ expect: "double" }} />);
  expect(document.querySelector("[data-cel-chips]")?.getAttribute("aria-invalid")).toBe("true");
  cleanup();
  render(<InFlow start="'many'" scope={trigger(sku)} check={{}} />);
  expect(document.querySelector("[data-cel-chips]")?.getAttribute("aria-invalid")).toBeNull();
});
