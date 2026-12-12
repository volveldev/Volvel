// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { FlowScope, ScopeKind } from "@volvel/manifest";
import { useState } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { SampleData } from "./kit/celScope.ts";
import { CelField } from "./screens/CelField.tsx";
import { FlowScopeContext, type FlowScopeValue } from "./screens/FlowScope.tsx";

/** Board 10: a start that sends an item and a sku, a quote that gives lines, a For each after it. */
const object = (fields: Record<string, { kind: string }>) => ({
  kind: "object" as const,
  open: false as const,
  fields: Object.fromEntries(
    Object.entries(fields).map(([name, type]) => [name, { type, optional: false }]),
  ),
});
const scope = {
  roots: {
    trigger: {
      type: object({ item: { kind: "string" }, sku: { kind: "string" } }),
      presence: "certain",
    },
    quote: {
      type: {
        ...object({ amount: { kind: "string" }, total: { kind: "double" } }),
        fields: {
          ...object({ amount: { kind: "string" }, total: { kind: "double" } }).fields,
          lines: { type: { kind: "list", item: { kind: "string" } }, optional: false },
        },
      },
      presence: "certain",
    },
  },
  absent: [],
} as unknown as FlowScope;
const samples: SampleData = {
  trigger: { item: "Amoxicillin", sku: "AMX-250" },
  steps: { quote: { amount: "$378.00", total: 37800, lines: ["a", "b", "c"] } },
  from: "the last test run",
};

let contracts: FlowScopeValue["contracts"] = "ready";
let withSamples = true;

function Field({ start = "", expect: kind }: { start?: string; expect?: ScopeKind }) {
  const [value, setValue] = useState(start);
  const shared = {
    node: "each",
    scopeOf: () => scope,
    checkOf: () => ({}),
    samples: withSamples ? samples : undefined,
    contracts,
    steps: [
      { id: "quote", kind: "script", label: "quote" },
      { id: "each", kind: "foreach", label: "each" },
    ],
    problems: [],
  } as unknown as FlowScopeValue;
  return (
    <FlowScopeContext.Provider value={shared}>
      <CelField
        name="items"
        label="Items"
        value={value}
        onChange={setValue}
        field="items"
        expect={kind}
      />
      <output data-testid="value">{value}</output>
    </FlowScopeContext.Provider>
  );
}

beforeEach(() => {
  contracts = "ready";
  withSamples = true;
});
afterEach(() => {
  cleanup();
});

/** The focus moves back a frame after the picker closes. */
const frame = () =>
  act(async () => {
    await new Promise((done) => requestAnimationFrame(() => done(undefined)));
  });

const valueNow = () => screen.getByTestId("value").textContent;
const picker = () => screen.getByRole("region", { name: /Items: pick/ });

test("at rest each chip says what it held, or its type when nothing ran", () => {
  render(<Field start="trigger.sku" expect="string" />);
  const chips = screen.getByRole("button", { name: /^Items/ });
  expect(chips.textContent).toContain("trigger · sku");
  expect(chips.querySelector("[data-chip-note]")?.textContent).toBe('= "AMX-250"');
  cleanup();
  withSamples = false;
  render(<Field start="trigger.sku" expect="string" />);
  expect(document.querySelector("[data-chip-note]")?.textContent).toBe("text");
  cleanup();
  // An expression that is not a path is its code, with nothing beside it.
  render(<Field start="size(quote.lines) + 1.0" />);
  expect(document.querySelector("[data-chip-note]")).toBeNull();
  expect(screen.getByRole("button", { name: /^Items/ }).textContent).toContain(
    "size(quote.lines) + 1.0",
  );
});

test("by keyboard: the chips, then Pick, then the large view; a letter typed on the chips edits", () => {
  render(<Field start="trigger" expect="list" />);
  const chips = screen.getByRole("button", { name: /^Items/ });
  const pick = screen.getByRole("button", { name: "Choose a list for Items" });
  const large = screen.getByRole("button", { name: "Open editor for Items" });
  // In the order they are on the page, which is the order of Tab.
  const order = [chips, pick, large].map((one) =>
    Array.from(document.querySelectorAll("button")).indexOf(one as HTMLButtonElement),
  );
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(order[1]).toBe((order[0] as number) + 1);
  chips.focus();
  fireEvent.keyDown(chips, { key: "." });
  const box = screen.getByRole("textbox", { name: "Items" }) as HTMLTextAreaElement;
  expect(box.value).toBe("trigger.");
  // The broken expression is said in plain words, with no parser words and no fix.
  fireEvent.keyDown(box, { key: "Escape" });
  expect(screen.getByText('"trigger." needs a name after the dot')).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  // A modifier key is not typing.
  fireEvent.keyDown(screen.getByRole("button", { name: /^Items/ }), { key: "c", ctrlKey: true });
  expect(screen.queryByRole("textbox", { name: "Items" })).toBeNull();
});

test("Pick lists what fits first, greys the rest with why, and choosing sets the field", async () => {
  render(<Field expect="list" />);
  const pick = screen.getByRole("button", { name: "Choose a list for Items" });
  fireEvent.click(pick);
  const panel = picker();
  // The search has the focus.
  expect(document.activeElement).toBe(
    within(panel).getByRole("combobox", { name: "Find a value" }),
  );
  const fits = within(panel).getByRole("group", { name: "Lists you can use here" });
  const options = within(fits).getAllByRole("option");
  expect(options.map((one) => one.getAttribute("data-path"))).toEqual(["quote.lines"]);
  expect(options[0]?.textContent).toContain("3 items in the last test run");
  const others = within(panel).getByRole("group", { name: "Not lists" });
  const greyed = within(others).getAllByRole("option");
  expect(greyed.every((one) => one.getAttribute("aria-disabled") === "true")).toBe(true);
  expect(greyed.map((one) => one.getAttribute("data-path"))).toEqual([
    "trigger.item",
    "trigger.sku",
    "quote.amount",
  ]);
  expect(greyed[0]?.textContent).toContain("text");
  expect(others.textContent).toContain("and 1 more, grayed because Items needs a list.");
  // Enter chooses the active one.
  fireEvent.keyDown(within(panel).getByRole("combobox"), { key: "Enter" });
  expect(valueNow()).toBe("quote.lines");
  expect(screen.getByRole("button", { name: /^Choose/ }).getAttribute("aria-expanded")).toBe(
    "false",
  );
  await frame();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Items/ }));
});

test("in the picker the arrows move, Escape closes and gives the focus back to Pick", async () => {
  render(<Field expect="string" />);
  const pick = screen.getByRole("button", { name: "Choose text for Items" });
  fireEvent.click(pick);
  const search = within(picker()).getByRole("combobox");
  const active = () => document.getElementById(search.getAttribute("aria-activedescendant") ?? "");
  expect(active()?.getAttribute("data-path")).toBe("trigger.item");
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(active()?.getAttribute("data-path")).toBe("trigger.sku");
  fireEvent.keyDown(search, { key: "ArrowUp" });
  expect(active()?.getAttribute("data-path")).toBe("trigger.item");
  fireEvent.keyDown(search, { key: "Escape" });
  expect(pick.getAttribute("aria-expanded")).toBe("false");
  await frame();
  expect(document.activeElement).toBe(pick);
  expect(valueNow()).toBe("");
});

test("a text field offers to type a value, written as quoted text", () => {
  render(<Field expect="string" />);
  fireEvent.click(screen.getByRole("button", { name: "Choose text for Items" }));
  const search = within(picker()).getByRole("combobox");
  fireEvent.change(search, { target: { value: "AMX 9" } });
  const typed = within(picker()).getByRole("option", { name: /as the text/ });
  fireEvent.click(typed);
  expect(valueNow()).toBe('"AMX 9"');
});

test("Write an expression instead opens the large editor", async () => {
  render(<Field expect="list" />);
  fireEvent.click(screen.getByRole("button", { name: "Choose a list for Items" }));
  fireEvent.click(within(picker()).getByRole("button", { name: "Write an expression instead" }));
  await act(async () => {});
  expect(screen.getByText("Data you can use here")).toBeTruthy();
});

test("its states: types still being read, types that could not be, and nothing that fits", () => {
  contracts = "loading";
  render(<Field expect="list" />);
  fireEvent.click(screen.getByRole("button", { name: "Choose a list for Items" }));
  expect(within(picker()).getByText("Reading what this step can use…")).toBeTruthy();
  cleanup();
  contracts = "failed";
  render(<Field expect="list" />);
  fireEvent.click(screen.getByRole("button", { name: "Choose a list for Items" }));
  expect(within(picker()).getByText(/could not be read/)).toBeTruthy();
  cleanup();
  contracts = "ready";
  withSamples = false;
  render(<Field expect="bool" />);
  fireEvent.click(screen.getByRole("button", { name: "Choose a yes/no value for Items" }));
  expect(
    within(picker()).getByText("Nothing here is a yes/no value yet. Write an expression instead."),
  ).toBeTruthy();
  expect(within(picker()).getByText(/Types only, no sample yet/)).toBeTruthy();
  expect(within(picker()).getByRole("group", { name: "Not yes/no values" })).toBeTruthy();
});
