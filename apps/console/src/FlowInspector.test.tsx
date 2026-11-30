// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  ConnectionsBody,
  problemCount,
  SECTION_ORDER,
  StepSections,
  sectionsFor,
  ThisFlow,
} from "./screens/FlowInspector.tsx";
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
  expect(sectionsFor("script", OUT)).toEqual(["runs", "input", "uses", "next", "fails"]);
  expect(sectionsFor("subflow", OUT)).toEqual(["runs", "input", "next", "fails"]);
  expect(sectionsFor("trigger", ports("next"))).toEqual(["runs", "next"]);
  // A fail has its message and nothing after it; a join what arrives and what follows.
  expect(sectionsFor("fail", [])).toEqual(["runs", "input"]);
  expect(sectionsFor("join", ports("next"))).toEqual(["runs", "arrives", "next"]);
  expect(sectionsFor("delay", ports("next"))).toEqual(["runs", "input", "next"]);
  expect(sectionsFor("delay", ports("next", "error"))).toEqual(["runs", "input", "next", "fails"]);
  expect(sectionsFor("set", ports("next", "error"))).toEqual(["runs", "input", "next", "fails"]);
  expect(sectionsFor("branch", ports("case:big", "case:otherwise", "error"))).toEqual([
    "runs",
    "where",
    "fails",
  ]);
  for (const type of ["script", "foreach", "branch", "set", "approval", "respond", "join"]) {
    const sections = sectionsFor(type, ports("next", "case:a", "error"));
    expect(sections).toEqual(SECTION_ORDER.filter((name) => sections.includes(name)));
  }
});

test("a section a kind does not use is not drawn, and the ones it does are labelled regions", () => {
  show(
    <StepSections
      type="trigger"
      ports={ports("next")}
      bodies={{ runs: <p>What starts it</p>, input: <p>never drawn</p>, next: <p>Goes on</p> }}
    />,
  );
  expect(
    screen.getByRole("region", { name: "What the step is" }).getAttribute("data-section"),
  ).toBe("runs");
  expect(screen.getByRole("region", { name: "What follows" })).toBeTruthy();
  expect(screen.queryByText("never drawn")).toBeNull();
  expect(screen.queryByRole("region", { name: "What it takes" })).toBeNull();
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
  const fails = screen.getByLabelText("When it fails") as HTMLSelectElement;
  expect(within(fails).getByRole("option", { name: "Stop and mark the run failed" })).toBeTruthy();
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
