// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { show } from "../../testing.tsx";
import { newScriptPathProblem, type PickedStep, placeLine, StepPicker } from "./StepPicker.tsx";

afterEach(cleanup);

const SCRIPTS = [
  {
    path: "inventory/check-stock",
    label: "inventory/check-stock",
    description: "Reads stock levels",
  },
  { path: "inventory/notify-manager", label: "Notify the manager", description: "Messages them" },
  { path: "orders/draft-one", label: "orders/draft-one", draft: true },
];

const BUILT_IN = [
  { path: "core/http-request", label: "HTTP request", description: "Calls a URL", icon: "globe" },
  { path: "core/send-email", label: "Send email", description: "Sends a message", icon: "mail" },
  { path: "core/table-read", label: "Read rows", description: "Reads a table", icon: "table-2" },
  {
    path: "core/table-write",
    label: "Write a row",
    description: "Writes a table",
    icon: "table-2",
  },
  {
    path: "core/publish-event",
    label: "Publish an event",
    description: "Tells others",
    icon: "radio",
  },
];

function setup(
  over: Partial<Parameters<typeof StepPicker>[0]> = {},
  handlers: { onPick?: (step: PickedStep) => void; onClose?: (focus: boolean) => void } = {},
) {
  const onPick = handlers.onPick ?? vi.fn();
  const onClose = handlers.onClose ?? vi.fn();
  const onNewScript = vi.fn(async () => undefined);
  show(
    <div style={{ position: "relative" }}>
      <StepPicker
        open
        onClose={onClose}
        place={{ after: "quote", before: "route" }}
        scripts={SCRIPTS}
        scriptsState="ready"
        onRetry={vi.fn()}
        builtIn={BUILT_IN}
        builtInState="ready"
        onRetryBuiltIn={vi.fn()}
        stepName={(path) => path.split("/").at(-1) ?? path}
        hasManualStart={false}
        mayWriteScripts
        taken={new Set(SCRIPTS.map((one) => one.path))}
        onPick={onPick}
        onNewScript={onNewScript}
        onDrop={vi.fn()}
        {...over}
      />
    </div>,
  );
  return { onPick, onClose, onNewScript };
}

const names = () =>
  screen.getAllByRole("option").map((one) => one.querySelector("span span")?.textContent);

test("it says where the step goes, naming real steps", () => {
  expect(placeLine({ after: "quote", before: "route" })).toBe(
    "Goes between quote and route; it gets quote's output.",
  );
  expect(placeLine({ after: "quote" })).toBe("Goes after quote.");
  expect(placeLine({})).toBe("Goes anywhere; it has no input.");
});

test("the groups are Your scripts, Built in, Flow, Logic and Starts, in that order, and the search has focus", async () => {
  setup({ place: {} });
  const field = screen.getByRole("combobox", { name: "Find a step" });
  await waitFor(() => expect(document.activeElement).toBe(field));
  const groups = screen.getAllByRole("group").map((one) => one.getAttribute("aria-label"));
  expect(groups).toEqual(["Your scripts", "Built in", "Flow", "Logic", "Starts"]);
  expect(screen.getByText("Goes anywhere; it has no input.")).toBeTruthy();
});

const inGroup = (name: string) =>
  within(screen.getByRole("group", { name }))
    .getAllByRole("option")
    .map((one) => one.querySelector("span span")?.textContent);

test("a script that is only a draft says so, and the built-in steps are a group of their own", () => {
  setup();
  expect(screen.getByText("A draft, not yet deployed.")).toBeTruthy();
  expect(inGroup("Your scripts")).toEqual([
    "inventory/check-stock",
    "Notify the manager",
    "orders/draft-one",
    "New script…",
  ]);
  expect(inGroup("Built in")).toEqual([
    "HTTP request",
    "Send email",
    "Read rows",
    "Write a row",
    "Publish an event",
  ]);
});

test("six or more of the workspace's scripts do not hide the built-in steps, and N more counts only scripts", () => {
  const many = Array.from({ length: 9 }, (_, at) => ({
    path: `inventory/script-${at}`,
    label: `inventory/script-${at}`,
  }));
  setup({ scripts: many });
  expect(inGroup("Your scripts")).toHaveLength(7);
  expect(screen.getByText("3 more. Type to find one.")).toBeTruthy();
  expect(inGroup("Built in")).toHaveLength(5);
});

test("typing mail leaves only Send email under Built in, and Enter adds it as a script step", () => {
  const { onPick } = setup();
  const field = screen.getByRole("combobox", { name: "Find a step" });
  fireEvent.change(field, { target: { value: "mail" } });
  expect(inGroup("Built in")).toEqual(["Send email"]);
  expect(names()).toEqual(["Send email"]);
  fireEvent.keyDown(field, { key: "Enter" });
  const step = (onPick as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as PickedStep;
  expect(step.base).toBe("send-email");
  expect(step.make()).toEqual({ type: "script", script: "core/send-email", inputs: {} });
  // By its path too.
  fireEvent.change(field, { target: { value: "core/table" } });
  expect(names()).toEqual(["Read rows", "Write a row"]);
});

test("built-in steps that could not be listed say so in their group, with Try again, and the rest is offered", () => {
  const retry = vi.fn();
  setup({ builtIn: [], builtInState: "failed", onRetryBuiltIn: retry });
  const group = screen.getByRole("group", { name: "Built in" });
  // Shown in its group, and said outside the listbox, which holds options only.
  expect(group.textContent).toContain("The built-in steps could not be listed");
  expect(screen.getByRole("alert").textContent).toContain("The built-in steps could not be listed");
  expect(screen.getByRole("alert").closest("[role=listbox]")).toBeNull();
  fireEvent.click(
    within(group).getByRole("option", { name: /^Try again\s*:\s*List the built-in steps$/ }),
  );
  expect(retry).toHaveBeenCalled();
  expect(screen.getByRole("option", { name: /^inventory\/check-stock/ })).toBeTruthy();
  expect(screen.getByRole("option", { name: /^Approval/ })).toBeTruthy();
  cleanup();
  setup({ builtIn: [], builtInState: "loading" });
  expect(screen.getByText("Loading the built-in steps…")).toBeTruthy();
});

test("after a step, the starts are not offered: they have no input", () => {
  setup({ place: { after: "quote" } });
  expect(screen.queryByRole("group", { name: "Starts" })).toBeNull();
  expect(screen.getByRole("group", { name: "Flow" })).toBeTruthy();
});

test("typing filters by label, hint and path, and Down and Enter pick the active tile", async () => {
  const { onPick } = setup();
  const field = screen.getByRole("combobox", { name: "Find a step" });
  fireEvent.change(field, { target: { value: "check" } });
  expect(names()).toEqual(["inventory/check-stock"]);
  fireEvent.change(field, { target: { value: "" } });
  fireEvent.keyDown(field, { key: "ArrowDown" });
  expect(field.getAttribute("aria-activedescendant")).toBe(
    screen.getAllByRole("option")[1]?.id as string,
  );
  fireEvent.keyDown(field, { key: "End" });
  expect(screen.getAllByRole("option").at(-1)?.getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(field, { key: "Home" });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onPick).toHaveBeenCalledTimes(1);
  const step = (onPick as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as PickedStep;
  expect(step.base).toBe("check-stock");
  expect(step.make()).toEqual({ type: "script", script: "inventory/check-stock", inputs: {} });
});

test("a hint is searched too, and the kinds of step are found by their words", () => {
  setup();
  const field = screen.getByRole("combobox", { name: "Find a step" });
  fireEvent.change(field, { target: { value: "another flow" } });
  expect(names()).toEqual(["Run a flow"]);
});

test("nothing matching says so, and Enter does nothing", () => {
  const { onPick } = setup();
  const field = screen.getByRole("combobox", { name: "Find a step" });
  fireEvent.change(field, { target: { value: "zzz" } });
  expect(
    screen.getByText("Nothing matches “zzz”. Clear the search to see every step."),
  ).toBeTruthy();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onPick).not.toHaveBeenCalled();
});

test("Escape closes it and gives the focus back; Tab leaves it", () => {
  const { onClose } = setup();
  const field = screen.getByRole("combobox", { name: "Find a step" });
  fireEvent.keyDown(field, { key: "Escape" });
  expect(onClose).toHaveBeenLastCalledWith(true);
  fireEvent.keyDown(field, { key: "Tab" });
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("a workspace with no scripts says so and offers New script…; a failed list says so, with Try again, and the kinds are still there", () => {
  const retry = vi.fn();
  setup({ scripts: [], scriptsState: "ready" });
  expect(screen.getByText(/This workspace has no scripts yet/)).toBeTruthy();
  expect(screen.getByRole("option", { name: /^New script/ })).toBeTruthy();
  cleanup();
  setup({ scripts: [], scriptsState: "failed", onRetry: retry });
  const group = screen.getByRole("group", { name: "Your scripts" });
  // Shown in its group, and said outside the listbox, which holds options only.
  expect(group.textContent).toContain("Your scripts could not be listed");
  expect(screen.getByRole("alert").textContent).toContain("Your scripts could not be listed");
  expect(screen.getByRole("alert").closest("[role=listbox]")).toBeNull();
  fireEvent.click(
    within(group).getByRole("option", { name: /^Try again\s*:\s*List your scripts$/ }),
  );
  expect(retry).toHaveBeenCalled();
  expect(screen.getByRole("option", { name: /^Approval/ })).toBeTruthy();
});

test.each([
  ["Built in", { builtIn: [], builtInState: "failed" as const }, "the built-in steps"],
  ["Your scripts", { scripts: [], scriptsState: "failed" as const }, "your scripts"],
])(
  "a failed %s group's Try again is an option: the arrows reach it, Enter asks again, the search keeps the focus, and Tab still leaves",
  (group, state, what) => {
    const onRetry = vi.fn();
    const onRetryBuiltIn = vi.fn();
    const { onPick, onClose } = setup({ ...state, onRetry, onRetryBuiltIn });
    // Nothing in the page can take the focus but the search, and the Close shown on a phone.
    expect(screen.queryAllByRole("button").map((one) => one.getAttribute("aria-label"))).toEqual([
      "Close",
    ]);
    const field = screen.getByRole("combobox", { name: "Find a step" });
    field.focus();
    const options = screen.getAllByRole("option");
    const at = options.findIndex((one) => one.textContent === `Try again:List ${what}`);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(options[at]?.closest("[role=group]")?.getAttribute("aria-label")).toBe(group);
    for (let step = 0; step < at; step += 1) fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(field.getAttribute("aria-activedescendant")).toBe(options[at]?.id);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(group === "Built in" ? onRetryBuiltIn : onRetry).toHaveBeenCalledTimes(1);
    expect(group === "Built in" ? onRetry : onRetryBuiltIn).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field);
    // A click asks again too, and gives the focus back to the search.
    fireEvent.click(options[at] as HTMLElement);
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "Tab" });
    expect(onClose).toHaveBeenCalledWith(true);
  },
);

test("a search with a failed group keeps its Try again, and still says nothing matches", () => {
  setup({ scripts: [], scriptsState: "failed" });
  const field = screen.getByRole("combobox", { name: "Find a step" });
  fireEvent.change(field, { target: { value: "zzz" } });
  expect(
    screen.getByText("Nothing matches “zzz”. Clear the search to see every step."),
  ).toBeTruthy();
  expect(screen.getByRole("option", { name: /^Try again\s*:\s*List your scripts$/ })).toBeTruthy();
});

test("a second start by hand is offered but refused, with the reason", () => {
  const { onPick } = setup({ place: {}, hasManualStart: true });
  const tile = screen.getByRole("option", { name: /^By hand/ });
  expect(tile.getAttribute("aria-disabled")).toBe("true");
  expect(tile.textContent).toContain("already starts by hand");
  fireEvent.click(tile);
  expect(onPick).not.toHaveBeenCalled();
});

test("New script… asks for a path, refuses a taken or malformed one with the reason, then makes it", async () => {
  const { onNewScript } = setup();
  fireEvent.click(screen.getByRole("option", { name: /^New script/ }));
  const path = await screen.findByRole("textbox", { name: "Path of the script" });
  fireEvent.change(path, { target: { value: "inventory/check-stock" } });
  fireEvent.click(screen.getByRole("button", { name: "Create it and add the step" }));
  expect((await screen.findByRole("alert")).textContent).toContain("already a script here");
  fireEvent.change(path, { target: { value: "Bad Path" } });
  fireEvent.click(screen.getByRole("button", { name: "Create it and add the step" }));
  expect((await screen.findByRole("alert")).textContent).toContain("lowercase letters");
  expect(onNewScript).not.toHaveBeenCalled();
  fireEvent.change(path, { target: { value: "inventory/reorder" } });
  fireEvent.click(screen.getByRole("button", { name: "Create it and add the step" }));
  await waitFor(() => expect(onNewScript).toHaveBeenCalledWith("inventory/reorder"));
});

test("the path rule: empty, malformed and taken are each said", () => {
  const taken = new Set(["a/b"]);
  expect(newScriptPathProblem("", taken)).toMatch(/Give the script a path/);
  expect(newScriptPathProblem("A/b", taken)).toMatch(/lowercase/);
  expect(newScriptPathProblem("a/b", taken)).toMatch(/already a script/);
  expect(newScriptPathProblem("a/c", taken)).toBeUndefined();
});

test("every tile is drawn from tokens: no white, hex or rgb colour is written in the picker", () => {
  const source = readFileSync(join(import.meta.dirname, "StepPicker.tsx"), "utf8");
  expect(source).not.toMatch(/\bbg-white\b|\btext-white\b|#[0-9a-fA-F]{3,8}\b|\brgba?\(/);
  const tile = screen.queryAllByRole("option");
  expect(tile).toEqual([]);
  setup();
  for (const one of screen.getAllByRole("option")) {
    expect(one.className).toMatch(/\bbg-(raised|action-soft)\b/);
    expect(one.className).toMatch(/\bhover:bg-selected\b|\bbg-selected\b/);
    expect(one.className).toContain("text-ink");
    expect(one.querySelector(".text-ink-muted")).toBeTruthy();
  }
});
