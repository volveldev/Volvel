// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  ConnectionsBody,
  problemCount,
  SECTION_ORDER,
  sectionsFor,
  ThisFlow,
} from "./screens/FlowInspector.tsx";
import { StepDrawer } from "./screens/flow/StepDrawer.tsx";
import { show } from "./testing.tsx";

configure({ asyncUtilTimeout: 10_000 });

const ports = (...ids: string[]) => ids.map((id) => ({ id, label: id.replace("case:", "") }));
const OUT = ports("next", "error");

let runs: () => Response;
beforeEach(() => {
  runs = () => new Response(JSON.stringify({ items: [] }), { status: 200 });
  vi.stubGlobal("fetch", async () => runs());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a kind uses the sections its settings and its ports give it, in one fixed order", () => {
  // Runs → Input → Gives → Then → Options (board 8, rule 3), Reaches a row between.
  expect(sectionsFor("script", OUT)).toEqual([
    "runs",
    "input",
    "gives",
    "reaches",
    "next",
    "options",
  ]);
  expect(sectionsFor("subflow", OUT)).toEqual(["runs", "input", "gives", "next"]);
  expect(sectionsFor("trigger", ports("next"))).toEqual(["runs", "next"]);
  // A fail has its message and nothing after it; a join what arrives (its Runs), what each gave, and what follows.
  expect(sectionsFor("fail", [])).toEqual(["input"]);
  expect(sectionsFor("join", ports("next"))).toEqual(["runs", "gives", "next"]);
  expect(sectionsFor("delay", ports("next"))).toEqual(["input", "next"]);
  expect(sectionsFor("set", ports("next", "error"))).toEqual(["input", "gives", "next"]);
  expect(sectionsFor("branch", ports("case:big", "case:otherwise", "error"))).toEqual([
    "runs",
    "next",
  ]);
  for (const type of ["script", "foreach", "branch", "set", "approval", "respond", "join"]) {
    const sections = sectionsFor(type, ports("next", "case:a", "error"));
    expect(sections).toEqual(SECTION_ORDER.filter((name) => sections.includes(name)));
  }
});

const drawer = (over: Partial<Parameters<typeof StepDrawer>[0]> = {}) => (
  <StepDrawer
    kind="script"
    name="quote"
    sections={sectionsFor("script", OUT)}
    sentence={[{ text: "Runs " }, { code: "inventory/quote" }, { text: "." }]}
    runs={<p>The script</p>}
    input={<p>sku</p>}
    then={<p>Goes on</p>}
    onRename={() => undefined}
    onDuplicate={() => {}}
    onRemove={() => {}}
    onClose={() => {}}
    {...over}
  />
);

test("a section with nothing, or one the kind does not use, is not drawn; the rest are labelled regions in order", () => {
  show(
    drawer({
      kind: "trigger",
      sections: sectionsFor("trigger", ports("next")),
      input: <p>never drawn</p>,
      gives: null,
    }),
  );
  expect(
    screen.getByRole("region", { name: "What the step is" }).getAttribute("data-section"),
  ).toBe("runs");
  expect(screen.getByRole("region", { name: "What follows" })).toBeTruthy();
  expect(screen.queryByText("never drawn")).toBeNull();
  expect(screen.queryByRole("region", { name: "What it takes" })).toBeNull();
  expect(screen.queryByRole("region", { name: "What it gives" })).toBeNull();
  expect(screen.getByText("Or drag from a dot on the canvas.")).toBeTruthy();
});

test("the header: kind, name with a pencil to rename, ⋯ with Duplicate and Remove, and ×", async () => {
  const rename = vi.fn((to: string) => (to === "steps" ? "steps is a reserved name." : undefined));
  const close = vi.fn();
  show(drawer({ onRename: rename, onClose: close }));
  expect(screen.getByRole("heading", { name: "quote" })).toBeTruthy();
  expect(screen.getByText("Script")).toBeTruthy();
  expect(screen.getByText("inventory/quote").closest("[data-sentence]")).toBeTruthy();
  // No Name box and no red button at the bottom.
  expect(screen.queryByRole("textbox", { name: "Step name" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Remove this step/ })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Rename quote" }));
  const box = screen.getByRole("textbox", { name: "Step name" });
  fireEvent.change(box, { target: { value: "steps" } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(rename).toHaveBeenCalledWith("steps");
  expect(screen.getByRole("alert").textContent).toBe("steps is a reserved name.");
  // Escape gives the name back.
  fireEvent.keyDown(box, { key: "Escape" });
  expect(screen.queryByRole("textbox", { name: "Step name" })).toBeNull();
  expect(screen.getByRole("heading", { name: "quote" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Rename quote" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Step name" }), {
    target: { value: "price" },
  });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Step name" }), { key: "Enter" });
  expect(rename).toHaveBeenLastCalledWith("price");

  fireEvent.click(screen.getByRole("button", { name: "Close the step's settings" }));
  expect(close).toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "More for quote" })).toBeTruthy();
});

test("the header and the sections come in keyboard order: pencil, ⋯, ×, then the sections", () => {
  show(drawer());
  const order = [
    ...document.querySelectorAll<HTMLElement>("button, [data-section], [data-sentence]"),
  ].map(
    (one) =>
      one.dataset.section ??
      one.getAttribute("aria-label") ??
      (one.dataset.sentence !== undefined ? "sentence" : ""),
  );
  expect(order.slice(0, 4)).toEqual([
    "Rename quote",
    "More for quote",
    "Close the step's settings",
    "sentence",
  ]);
  expect(order.filter((one) => ["runs", "input", "next"].includes(one))).toEqual([
    "runs",
    "input",
    "next",
  ]);
});

test("problems sit under their section in plain words, with no buttons, and the count goes to the first", () => {
  show(
    drawer({
      kind: "foreach",
      sections: sectionsFor("foreach", OUT),
      problems: [
        { message: "each has no script chosen.", field: "script" },
        { message: "each needs a list for Items.", field: "items" },
      ],
    }),
  );
  const runs = screen.getByRole("region", { name: "What the step is" });
  const input = screen.getByRole("region", { name: "What it takes" });
  expect(within(runs).getByText("each has no script chosen.")).toBeTruthy();
  expect(within(input).getByText("each needs a list for Items.")).toBeTruthy();
  for (const box of document.querySelectorAll("[data-problem]"))
    expect(box.querySelector("button")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "2 problems on this step, go to the first" }));
  expect(document.activeElement?.textContent).toBe("each has no script chosen.");
});

test("a read-only drawer has no pencil and no ⋯, and its settings cannot be changed; × still closes", () => {
  const close = vi.fn();
  show(drawer({ readOnly: true, onClose: close, runs: <input aria-label="A setting" /> }));
  expect(screen.queryByRole("button", { name: "Rename quote" })).toBeNull();
  expect(screen.queryByRole("button", { name: "More for quote" })).toBeNull();
  expect(
    (screen.getByLabelText("A setting") as HTMLInputElement).closest("fieldset")?.disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Close the step's settings" }));
  expect(close).toHaveBeenCalled();
});

const targets = [
  { id: "a", kind: "Script" },
  { id: "b", kind: "Set values" },
];

const then = (leaving: string[], connect: () => void, disconnect: () => void) => (
  <ConnectionsBody
    section="next"
    id="x"
    ports={OUT}
    targets={targets}
    leaving={() => leaving}
    onConnect={connect}
    onDisconnect={disconnect}
  />
);

test("choosing a step in Then makes the connection, and End of flow takes it away", () => {
  const connect = vi.fn();
  const disconnect = vi.fn();
  const { rerender } = show(then([], connect, disconnect));
  fireEvent.change(screen.getByLabelText("Next"), { target: { value: "a" } });
  expect(connect).toHaveBeenCalledWith("next", "a");
  rerender(then(["a"], connect, disconnect));
  const next = screen.getByLabelText("Next") as HTMLSelectElement;
  expect(next.value).toBe("a");
  // Changing where it goes is one connection made, replacing the old one, so one undo takes it back.
  fireEvent.change(next, { target: { value: "b" } });
  expect(connect).toHaveBeenLastCalledWith("next", "b", "a");
  expect(disconnect).not.toHaveBeenCalled();
  fireEvent.change(next, { target: { value: "" } });
  expect(disconnect).toHaveBeenCalledWith("next", "a");
});

test("a problem that names its step in its words does not name it twice", () => {
  show(
    thisFlow({
      problems: [
        { message: "place has no script chosen.", node: "place" },
        { message: "needs a script.", node: "quote" },
      ],
    }),
  );
  const list = screen.getByRole("list", { name: "To fix" });
  const [first, second] = within(list).getAllByRole("button");
  expect(first?.textContent).toBe("place has no script chosen.");
  expect(second?.textContent).toBe("quote: needs a script.");
});

test("each case has a picker of its own, and the failure path offers to stop the run", () => {
  const connect = vi.fn();
  const disconnect = vi.fn();
  show(
    <>
      <ConnectionsBody
        section="where"
        id="route"
        ports={ports("case:big", "case:otherwise", "error")}
        targets={targets}
        leaving={(handle) => (handle === "case:big" ? ["b"] : [])}
        onConnect={connect}
        onDisconnect={disconnect}
      />
      <ConnectionsBody
        section="fails"
        id="route"
        ports={ports("error")}
        targets={targets}
        leaving={() => []}
        onConnect={connect}
        onDisconnect={disconnect}
      />
    </>,
  );
  expect((screen.getByLabelText("big goes to") as HTMLSelectElement).value).toBe("b");
  fireEvent.change(screen.getByLabelText("otherwise goes to"), { target: { value: "a" } });
  expect(connect).toHaveBeenCalledWith("case:otherwise", "a");
  fireEvent.change(screen.getByLabelText("big goes to"), { target: { value: "" } });
  expect(disconnect).toHaveBeenCalledWith("case:big");
  const fails = screen.getByLabelText("If it fails") as HTMLSelectElement;
  expect(within(fails).getByRole("option", { name: "Stop the run" })).toBeTruthy();
  fireEvent.change(fails, { target: { value: "a" } });
  expect(connect).toHaveBeenCalledWith("error", "a");
});

const thisFlow = (over: Partial<Parameters<typeof ThisFlow>[0]> = {}) => (
  <ThisFlow
    root="/tenants/t1/workspaces/w1"
    link="/t/t1/workspaces/w1"
    path="orders/sync"
    description="Syncs orders"
    maxDescription={500}
    onDescription={() => {}}
    problems={[]}
    onGoToProblem={() => {}}
    {...over}
  />
);

test("This flow lists the problems with their step, and each one goes to its place", () => {
  const go = vi.fn();
  const problem = { message: "needs a script.", node: "place", field: "script" };
  show(thisFlow({ problems: [problem, { message: "Add a way to start." }], onGoToProblem: go }));
  const list = screen.getByRole("list", { name: "To fix" });
  fireEvent.click(within(list).getByRole("button", { name: /place.*needs a script/ }));
  expect(go).toHaveBeenCalledWith(problem);
  // A problem about the flow as a whole has no place to go to.
  expect(within(list).getAllByRole("button")).toHaveLength(1);
  expect(within(list).getByText("Add a way to start.")).toBeTruthy();
});

test("a flow with nothing wrong says so, and a new flow has no runs and no error", () => {
  show(thisFlow({ path: undefined }));
  expect(screen.getByText("Nothing to fix.")).toBeTruthy();
  expect(screen.getByText(/No runs yet/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("Last runs shows the runs, an empty flow, and a failed read with a retry", async () => {
  runs = () =>
    new Response(
      JSON.stringify({
        items: [{ id: "r1", state: "succeeded", createdAt: new Date().toISOString() }],
      }),
      { status: 200 },
    );
  show(thisFlow());
  const row = await screen.findByRole("link", { name: /Succeeded/ });
  expect(row.getAttribute("href")).toBe("/t/t1/workspaces/w1/runs/r1");
  expect(screen.getByRole("link", { name: "All runs in Operate" })).toBeTruthy();
  cleanup();

  runs = () => new Response(JSON.stringify({ items: [] }), { status: 200 });
  show(thisFlow({ path: "orders/other" }));
  expect(await screen.findByText("This flow has not run yet.")).toBeTruthy();
  cleanup();

  runs = () =>
    new Response(JSON.stringify({ code: "boom", detail: "No answer." }), { status: 500 });
  show(thisFlow({ path: "orders/third" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy());
  // The rest of the panel works.
  expect(screen.getByLabelText("What it does")).toBeTruthy();
});

test("the header count is said for a person and for a screen reader", () => {
  expect(problemCount(1)).toEqual({
    text: "1 problem to fix",
    label: "1 problem to fix, go to the first",
  });
  expect(problemCount(3).text).toBe("3 problems to fix");
});
