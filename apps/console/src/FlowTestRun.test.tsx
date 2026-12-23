// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FlowEditor } from "./screens/FlowEditor.tsx";
import type { FlowRunDetail, StepRow } from "./screens/Flows.tsx";
import { RunBanner } from "./screens/flow/RunBanner.tsx";
import { isStored, kindOf, readRun, routeOf, rowsOf } from "./screens/flow/runState.ts";
import { StepRun } from "./screens/flow/StepRun.tsx";
import { type FlowSample, sameValue } from "./screens/flow/samples.ts";
import { answer, show } from "./testing.tsx";

const root = "/tenants/t1/workspaces/w1";
const link = "/t/t1/workspaces/w1";
let calls: { method: string; path: string; body: unknown }[];
let refuse: string | undefined;

beforeEach(() => {
  calls = [];
  refuse = undefined;
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({
      method,
      path: address.split("?")[0] as string,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    if (method !== "GET" && refuse) {
      return new Response(JSON.stringify({ status: 403, code: "forbidden", detail: refuse }), {
        status: 403,
      });
    }
    return method === "GET"
      ? new Response(JSON.stringify({ items: [], state: "succeeded", lines: [] }), { status: 200 })
      : new Response(null, { status: 204 });
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const step = (node: string, more: Record<string, unknown> = {}): StepRow =>
  ({
    node,
    item: "",
    status: "succeeded",
    state: "succeeded",
    outputName: null,
    input: null,
    output: null,
    error: null,
    handled: false,
    runId: null,
    childFlowRunId: null,
    wakeAt: null,
    detail: {},
    copiedFrom: null,
    startedAt: "2026-11-15T10:00:00.000Z",
    pickedUpAt: null,
    finishedAt: "2026-11-15T10:00:00.312Z",
    ...more,
  }) as unknown as StepRow;
const waiting = (extra: Record<string, unknown> = {}) =>
  step("approve", {
    status: "waiting",
    state: "waiting_approval",
    finishedAt: null,
    detail: { title: "Approve a stock order" },
    ...extra,
  });
const run = (state: string, steps: unknown[], more: Record<string, unknown> = {}) =>
  ({
    id: "11111111-2222-3333-4444-555555555555",
    flow: "inventory/reorder",
    status: state === "waiting_approval" ? "waiting" : state,
    state,
    triggerNode: "low",
    createdAt: "2026-11-15T10:00:00.000Z",
    finishedAt: state === "waiting_approval" ? null : "2026-11-15T10:00:01.400Z",
    error: null,
    input: { sku: "AMX-250" },
    trigger: { type: "manual", draft: true },
    steps,
    ...more,
  }) as unknown as FlowRunDetail;

const NODES = ["low", "quote", "route", "approve", "place", "refused"];
const EDGES = [
  { id: "a", source: "low", target: "quote", sourceHandle: "next" },
  { id: "b", source: "quote", target: "route", sourceHandle: "next" },
  { id: "c", source: "route", target: "approve", sourceHandle: "case:large" },
  { id: "d", source: "route", target: "place", sourceHandle: "case:otherwise" },
  { id: "e", source: "approve", target: "place", sourceHandle: "case:approved" },
  { id: "f", source: "approve", target: "refused", sourceHandle: "case:refused" },
  { id: "g", source: "quote", target: "refused", sourceHandle: "error" },
];

test("a branch's case and an approval's outcome decide which connection was taken", () => {
  const route = step("route", { outputName: "large" });
  expect(routeOf({ sourceHandle: "case:large" }, route)).toBe("taken");
  expect(routeOf({ sourceHandle: "case:otherwise" }, route)).toBe("dead");
  expect(routeOf({ sourceHandle: "error" }, route)).toBe("dead");
  const refused = step("approve", { status: "failed", state: "failed", outputName: "refused" });
  // A refusal nobody routed fails the step, but the error path is for real failures.
  expect(routeOf({ sourceHandle: "error" }, refused)).toBe("dead");
  expect(routeOf({ sourceHandle: "case:refused" }, refused)).toBe("dead");
  const broke = step("quote", { status: "failed", state: "failed" });
  expect(routeOf({ sourceHandle: "error" }, broke)).toBe("taken");
  expect(routeOf({ sourceHandle: "next" }, broke)).toBe("dead");
  expect(routeOf({ sourceHandle: "next" }, waiting())).toBe("open");
  expect(routeOf({ sourceHandle: "next" }, undefined)).toBe("open");
});

test("a run waiting at an approval says what it has not reached, a running one leaves what may yet start plain, and a finished one says what it never did", () => {
  const reading = readRun(
    run("waiting_approval", [
      step("low"),
      step("quote"),
      step("route", { outputName: "large" }),
      waiting(),
    ]),
    NODES,
    EDGES,
  );
  // Nothing moves until it is decided: what is not reached yet says so, as the design shows.
  expect([...reading.notReached].sort()).toEqual(["place", "refused"]);
  expect(reading.routes.get("c")).toBe("taken");
  expect(reading.routes.get("d")).toBe("dead");
  expect(reading.routes.get("e")).toBe("open");
  const going = readRun(
    run("running", [step("low"), step("quote", { status: "running", state: "running" })]),
    NODES,
    EDGES,
  );
  // `route` may yet start, and so may what follows it; nothing is called not reached.
  expect([...going.notReached]).toEqual([]);
  const done = readRun(
    run("succeeded", [
      step("low"),
      step("quote"),
      step("route", { outputName: "large" }),
      step("approve", { outputName: "approved" }),
      step("place"),
    ]),
    NODES,
    EDGES,
  );
  expect([...done.notReached]).toEqual(["refused"]);
  expect(done.routes.get("e")).toBe("taken");
  expect(done.routes.get("f")).toBe("dead");
});

test("a run that was stopped says everything it never started was not reached", () => {
  const stopped = readRun(
    run("canceled", [
      step("low"),
      step("quote"),
      step("route", { outputName: "large" }),
      waiting({ status: "canceled", state: "canceled" }),
    ]),
    NODES,
    EDGES,
  );
  expect([...stopped.notReached].sort()).toEqual(["place", "refused"]);
});

test("values are typed from what they are, masked values stay masked, and a declared type that is not it is a problem", () => {
  expect(kindOf(3)).toBe("number");
  expect(kindOf(true)).toBe("yes/no");
  expect(kindOf([1])).toBe("list");
  expect(kindOf(null)).toBe("nothing");
  expect(isStored({ stored: "ref" })).toBe(true);
  expect(isStored({ stored: "ref", missing: true })).toBe(true);
  expect(isStored({ stored: "ref", more: 1 })).toBe(false);
  const rows = rowsOf(
    { amount: "12", token: "[redacted]", lines: [1, 2, 3] },
    { properties: { amount: { type: "number" }, token: { type: "number" } } },
  );
  expect(rows.map((one) => [one.name, one.kind, one.masked])).toEqual([
    ["amount", "text", false],
    ["token", "text", true],
    ["lines", "list", false],
  ]);
  expect(rows[0]?.mismatch).toBe("Declared as number, but it is text.");
  expect(rows[1]?.mismatch).toBeUndefined();
  expect(sameValue({ a: 1, b: [1] }, { b: [1], a: 1 })).toBe(true);
  expect(sameValue({ a: 1 }, { a: 2 })).toBe(false);
});

test("the banner says what the run is doing, with the sample it started from, and offers Approve as me", async () => {
  let changed = 0;
  show(
    <RunBanner
      root={root}
      link={link}
      run={run("waiting_approval", [step("low"), waiting()])}
      sample="Amoxicillin low"
      onClose={() => {}}
      onChanged={() => {
        changed += 1;
      }}
    />,
  );
  const banner = screen.getByRole("region", { name: "Test run status" });
  expect(banner.textContent).toMatch(
    /The test run is waiting at approve, started by low with the sample “Amoxicillin low”/,
  );
  expect(within(banner).getByRole("link", { name: "Open the run" }).getAttribute("href")).toBe(
    `${link}/runs/11111111-2222-3333-4444-555555555555`,
  );
  fireEvent.click(within(banner).getByRole("button", { name: "Approve as me" }));
  const said = await answer("Approve as me", "fine");
  expect(said).toMatch(/Approve “Approve a stock order” as yourself/);
  await waitFor(() => expect(changed).toBe(1));
  expect(calls.at(-1)).toEqual({
    method: "POST",
    path: `/api/v1${root}/flow-runs/11111111-2222-3333-4444-555555555555/approvals/approve/test-decision`,
    body: { decision: "approve", comment: "fine" },
  });
});

test("the banner says what a test run does, and what it does not do (#934)", () => {
  show(
    <RunBanner
      root={root}
      link={link}
      run={run("running", [step("low"), step("quote", { status: "running", state: "running" })])}
      onClose={() => {}}
    />,
  );
  const banner = screen.getByRole("region", { name: "Test run status" });
  expect(banner.textContent).toContain(
    "A test runs the steps for real: they can change data and send messages. It does not deploy the flow.",
  );
});

test("a refusal by the server is shown in the banner as a notice that stays", async () => {
  refuse = "Only the person who started this test run may decide it.";
  show(
    <RunBanner
      root={root}
      link={link}
      run={run("waiting_approval", [step("low"), waiting()])}
      onClose={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Approve as me" }));
  await answer("Approve as me");
  expect(await screen.findByText(/Only the person who started this test run/)).toBeTruthy();
  expect(screen.getByText(/with the input it was given/)).toBeTruthy();
});

test("Stop cancels the run without asking, says Stopping until it is over, and Run again follows", async () => {
  let again = 0;
  const { rerender } = show(
    <RunBanner
      root={root}
      link={link}
      run={run("running", [step("low"), step("quote", { status: "running", state: "running" })])}
      onClose={() => {}}
      onRunAgain={() => {
        again += 1;
      }}
    />,
  );
  expect(screen.queryByRole("button", { name: "Approve as me" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() =>
    expect(calls.at(-1)?.path).toBe(
      "/api/v1/tenants/t1/workspaces/w1/flow-runs/11111111-2222-3333-4444-555555555555/cancel",
    ),
  );
  expect(screen.getByRole("button", { name: "Stopping…" })).toBeTruthy();
  rerender(
    <RunBanner
      root={root}
      link={link}
      run={run("canceled", [step("low"), waiting({ status: "canceled", state: "canceled" })])}
      onClose={() => {}}
      onRunAgain={() => {
        again += 1;
      }}
    />,
  );
  expect(screen.getByRole("region", { name: "Test run status" }).textContent).toMatch(
    /The test run was stopped/,
  );
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Run again" }));
  expect(again).toBe(1);
});

test("a viewer sees the last run and no buttons; a run that failed names the step; one that cannot be read is not running", () => {
  const failed = run(
    "failed",
    [step("low"), step("place", { status: "failed", state: "failed" })],
    {
      error: { message: "no stock" },
    },
  );
  const { rerender } = show(
    <RunBanner root={root} link={link} run={failed} mayRun={false} onClose={() => {}} />,
  );
  const banner = screen.getByRole("region", { name: "Test run status" });
  expect(banner.textContent).toMatch(/The test run failed at place/);
  expect(within(banner).queryByRole("button", { name: "Stop" })).toBeNull();
  expect(within(banner).queryByRole("button", { name: "Run again" })).toBeNull();
  rerender(
    <RunBanner
      root={root}
      link={link}
      run={undefined}
      error="The run was not found."
      onClose={() => {}}
    />,
  );
  expect(screen.getByText(/could not be read\. The run was not found\./)).toBeTruthy();
  expect(screen.queryByText(/is running/)).toBeNull();
  rerender(<RunBanner root={root} link={link} run={undefined} saving onClose={() => {}} />);
  expect(screen.getByText(/Saving the draft/)).toBeTruthy();
});

test("a step shows what it got and gave as typed rows, folded lists, its error path, and saves a sample", async () => {
  const quoted = run("succeeded", [
    step("low", { output: { sku: "AMX-250" } }),
    step("quote", {
      input: { sku: "AMX-250", quantity: 24, token: "[redacted]" },
      output: { amount: 1240.5, needs_approval: true, lines: [1, 2, 3] },
    }),
  ]);
  let saved = 0;
  show(
    <StepRun run={quoted} node="quote" type="script" root={root} onSaved={() => (saved += 1)} />,
  );
  const got = screen.getByRole("region", { name: "It got" });
  expect(within(got).getByText("sku")).toBeTruthy();
  expect(within(got).getByText("quantity")).toBeTruthy();
  expect(within(got).getByText("hidden")).toBeTruthy();
  const gave = screen.getByRole("region", { name: "It gave" });
  expect(within(gave).getByText("3 items")).toBeTruthy();
  expect(within(gave).getByText("1240.5")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save as a sample" }));
  await answer("Save the sample", "Amoxicillin low");
  await waitFor(() => expect(saved).toBe(1));
  expect(calls.at(-1)).toEqual({
    method: "POST",
    path: `/api/v1${root}/flow-samples`,
    body: {
      flow: "inventory/reorder",
      start: "low",
      name: "Amoxicillin low",
      flowRunId: "11111111-2222-3333-4444-555555555555",
    },
  });
});

test("someone who may not change the flow is told why they cannot save a sample", () => {
  show(
    <StepRun
      run={run("succeeded", [step("low"), step("quote")])}
      node="quote"
      type="script"
      root={root}
      maySave={false}
    />,
  );
  const button = screen.getByRole("button", { name: "Save as a sample" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  const why = document.getElementById(button.getAttribute("aria-describedby") ?? "");
  expect(why?.textContent).toMatch(/needs resource:write in this workspace/);
});

test("the editor asks resource:write of the workspace before it offers to save a sample, as the server does", async () => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (address: string) => {
    if (address.includes("/allowed?")) asked.push(decodeURIComponent(address.split("?")[1] ?? ""));
    return new Response(JSON.stringify({ items: [], allowed: [] }), { status: 200 });
  });
  show(<FlowEditor root={root} link={link} path="orders/count" />);
  await waitFor(() => expect(asked).toContain("permissions=resource:write"));
});

test("a value kept elsewhere says so, a handled error says the flow went on, a step never reached says why", () => {
  const r = run("failed", [
    step("a", {
      input: { stored: "ref-1" },
      status: "failed",
      state: "failed",
      handled: true,
      error: { message: "boom" },
    }),
  ]);
  show(<StepRun run={r} node="a" type="script" root={root} />);
  expect(screen.getByText("Too large to show. Read it in a script.")).toBeTruthy();
  expect(screen.getByText(/The flow carried on down its error path/)).toBeTruthy();
  cleanup();
  show(<StepRun run={r} node="never" type="script" root={root} />);
  expect(screen.getByText(/did not reach/)).toBeTruthy();
  cleanup();
  show(<StepRun run={r} node="a" type="set" root={root} />);
});

test("a step of a For each shows how many items are done and opens one item's got and gave", () => {
  const each = run("succeeded", [
    step("each"),
    step("each", { item: "0", input: { sku: "x" }, output: { ok: true } }),
    step("each", { item: "1", input: { sku: "y" }, output: { ok: false } }),
  ]);
  show(<StepRun run={each} node="each" type="foreach" root={root} />);
  expect(screen.getByText(/2 of 2 items done/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "1" }));
  expect(within(screen.getByRole("region", { name: "It got" })).getByText('"y"')).toBeTruthy();
});

/**
 * The banner over the canvas, as the editor draws it (#196). The browser can run the banner's
 * closing timer late: after React has drawn it open again, before the effect that clears the
 * timer has run. Here that timer is never cleared and is fired after each read, so a banner
 * that depends on the clearing being on time is caught.
 */
describe("the test run's banner in the editor", () => {
  const RUN = "11111111-2222-3333-4444-555555555555";
  const api = `/api/v1${root}`;
  const body = {
    nodes: {
      start: { type: "trigger", trigger: { type: "manual" } },
      tally: { type: "set", values: { n: "1" } },
    },
    edges: [{ from: "start", to: "tally" }],
  };
  let reads: FlowRunDetail[];
  let late: (() => void)[];
  /** What each test run was started with. */
  let started: Record<string, unknown>[];
  /** The samples kept for the start. */
  let kept: FlowSample[];
  const sample = (id: string, name: string, input: unknown): FlowSample => ({
    id,
    name,
    input,
    flowRunId: null,
    createdAt: "2026-11-15T09:00:00.000Z",
    flow: "orders/count",
    start: "start",
  });
  const fireLate = () =>
    act(() => {
      for (const callback of late.splice(0)) callback();
    });
  const done = () =>
    run("succeeded", [step("start"), step("tally")], {
      flow: "orders/count",
      triggerNode: "start",
    });

  beforeEach(() => {
    reads = [];
    late = [];
    started = [];
    kept = [];
    history.replaceState(null, "", "/");
    const timer = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: () => void,
      ms?: number,
      ...rest: unknown[]
    ) => {
      if (ms === 280) {
        late.push(callback);
        return 0;
      }
      return timer(callback, ms, ...rest);
    }) as typeof setTimeout);
    vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const path = address.split("?")[0] as string;
      const send = (status: number, reply: unknown) =>
        new Response(reply === null ? null : JSON.stringify(reply), { status });
      if (method === "POST" && path === `${api}/test-runs`) {
        started.push(JSON.parse(init.body as string));
        return send(200, { runId: RUN });
      }
      if (path === `${api}/flow-samples`) return send(200, { items: kept });
      if (method !== "GET") return send(204, null);
      if (path === `${api}/flow-runs/${RUN}`) {
        // Each read gives the next answer, and the last one from then on.
        const answer = reads.length > 1 ? reads.shift() : reads[0];
        return answer ? send(200, answer) : send(404, { code: "not_found", detail: "" });
      }
      if (path === `${api}/drafts/orders/count`)
        return send(404, { code: "not_found", detail: "" });
      if (path === `${api}/resources/orders/count`) return send(200, { ownership: "ui", body });
      return send(200, { items: [] });
    });
  });

  const startTest = async () => {
    show(<FlowEditor root={root} link={link} path="orders/count" />);
    fireEvent.click(await screen.findByRole("button", { name: "Test" }));
    fireEvent.click(await screen.findByRole("button", { name: "Run a test" }));
  };
  const said = async () =>
    (await screen.findByRole("region", { name: "Test run status" })).textContent ?? "";

  test("appears for a run that is already finished by its first read", async () => {
    reads = [done()];
    await startTest();
    await waitFor(() => expect(window.location.search).toContain(`run=${RUN}`));
    fireLate();
    await waitFor(async () => expect(await said()).toContain("The test run succeeded"));
    fireLate();
    expect(await said()).toContain("Run again");
  });

  test("appears for a run that finishes while the banner is first drawn", async () => {
    reads = [
      run("running", [step("start"), step("tally", { status: "running", state: "running" })], {
        flow: "orders/count",
        triggerNode: "start",
        finishedAt: null,
      }),
      done(),
    ];
    await startTest();
    await waitFor(async () => expect(await said()).toContain("is running"));
    fireLate();
    await waitFor(async () => expect(await said()).toContain("The test run succeeded"), {
      timeout: 5000,
    });
    fireLate();
    expect(await said()).toContain("Run again");
  });

  test("appears for a run opened from ?run= after a reload", async () => {
    reads = [done()];
    history.replaceState(null, "", `/?run=${RUN}`);
    show(<FlowEditor root={root} link={link} path="orders/count" />);
    fireLate();
    await waitFor(async () => expect(await said()).toContain("The test run succeeded"));
    fireLate();
    expect(await said()).toContain("Run again");
  });

  test("names the sample the run recorded, of two with the same input, after a reload", async () => {
    kept = [
      sample("aaaaaaaa-0000-0000-0000-000000000001", "First twin", { n: 2 }),
      sample("aaaaaaaa-0000-0000-0000-000000000002", "Second twin", { n: 2 }),
    ];
    reads = [
      { ...done(), input: { n: 2 }, trigger: { type: "manual", sample: kept[1]?.id as string } },
    ];
    history.replaceState(null, "", `/?run=${RUN}`);
    show(<FlowEditor root={root} link={link} path="orders/count" />);
    fireLate();
    await waitFor(async () => expect(await said()).toContain("with the sample “Second twin”"));
  });

  test("Run again after a reload runs the input of the run on screen", async () => {
    reads = [{ ...done(), input: { n: 7 } }];
    history.replaceState(null, "", `/?run=${RUN}`);
    show(<FlowEditor root={root} link={link} path="orders/count" />);
    fireLate();
    await waitFor(async () => expect(await said()).toContain("Run again"));
    fireLate();
    const banner = screen.getByRole("region", { name: "Test run status" });
    fireEvent.click(within(banner).getByRole("button", { name: "Run again" }));
    await waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]).toMatchObject({ flow: "orders/count", input: { n: 7 } });
  });

  test("a run whose input is gone is not run again as it was: the form asks for a new input (#1308)", async () => {
    reads = [{ ...done(), input: { stored: `flow-runs/${RUN}/run/input.json`, missing: true } }];
    history.replaceState(null, "", `/?run=${RUN}`);
    show(<FlowEditor root={root} link={link} path="orders/count" />);
    fireLate();
    expect(
      await screen.findByText(/is not in the file storage any more. Give a new input/),
    ).toBeTruthy();
    const banner = screen.getByRole("region", { name: "Test run status" });
    expect(within(banner).queryByRole("button", { name: "Run again" })).toBeNull();
    expect(started).toHaveLength(0);
  });

  test("a test started from a sample names it, and one changed from it does not", async () => {
    kept = [sample("aaaaaaaa-0000-0000-0000-000000000003", "Pair", { n: 3 })];
    reads = [done()];
    show(<FlowEditor root={root} link={link} path="orders/count" />);
    fireEvent.click(await screen.findByRole("button", { name: "Test" }));
    const chooser = await screen.findByRole("combobox", { name: "Use a sample" });
    fireEvent.change(chooser, { target: { value: kept[0]?.id } });
    fireEvent.click(await screen.findByRole("button", { name: "Run a test" }));
    await waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]).toMatchObject({ input: { n: 3 }, sample: kept[0]?.id });
  });
});
