import type { FlowEdge, FlowNode } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, manual, place, until } from "./testing-flows.js";

/**
 * A retry from the failed step, on a version that corrects the flow: it does what the question
 * before it said, and no step is passed over in silence.
 */
let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
}, 90_000);
afterAll(() => t?.stop());

const set = (value: string) => ({ type: "set", values: { ok: value } }) as FlowNode;
const WRONG = set("start.output.nothing.here");
const start = manual as FlowNode;
/** A flow by its steps, and its edges as `from > to`, or `from !> to` for the path of a failure. */
const flow = (nodes: Record<string, FlowNode>, ...edges: string[]) =>
  manifest("flow", "it", {
    nodes: { start, ...nodes },
    edges: edges.map((edge): FlowEdge => {
      const [from, to] = edge.split(/ !?> /) as [string, string];
      return edge.includes(" !> ") ? { from, to, error: true } : { from, to };
    }),
  });

type Place = Awaited<ReturnType<typeof place>>;
const ended = async (p: Place, id: string) =>
  until(async () => {
    const run = await p.flowRun(id);
    return run.status !== "running" && run;
  });
const stepsOf = async (id: string) => {
  const rows = await t.db
    .selectFrom("step_run")
    .select(["node_id", "status", "detail"])
    .where("flow_run_id", "=", id)
    .execute();
  const sorted = rows.sort((a, b) => a.node_id.localeCompare(b.node_id));
  return {
    status: Object.fromEntries(sorted.map((one) => [one.node_id, one.status])),
    kept: sorted.filter((one) => "copiedFrom" in (one.detail as object)).map((one) => one.node_id),
  };
};

/** `first` is done, `count` fails as it starts, and `tell` is marked skipped. */
async function failedRun() {
  const p = await place(t, [
    flow(
      { first: set("1"), count: WRONG, tell: set("1") },
      "start > first",
      "first > count",
      "count > tell",
    ),
  ]);
  const id = await p.start("it");
  expect((await ended(p, id)).status).toBe("failed");
  expect((await stepsOf(id)).status).toMatchObject({ count: "failed", tell: "skipped" });
  return { p, id };
}
const planOf = async (p: Place, id: string) =>
  (await t.admin.get(`${p.ws}/flow-runs/${id}/retry-plan?bundle=active`)).body;
const retry = (p: Place, id: string) =>
  t.admin.post(`${p.ws}/flow-runs/${id}/retry`, { from: "failed", bundle: "active" });

test.each([
  {
    what: "corrected",
    fix: flow(
      { first: set("1"), count: set("1"), tell: set("1") },
      "start > first",
      "first > count",
      "count > tell",
    ),
    again: ["count", "tell"],
  },
  {
    what: "corrected and renamed",
    fix: flow(
      { first: set("1"), count_rows: set("1"), tell: set("1") },
      "start > first",
      "first > count_rows",
      "count_rows > tell",
    ),
    again: ["count_rows", "tell"],
  },
  {
    what: "corrected, with a new step after it",
    fix: flow(
      { first: set("1"), count: set("1"), check: set("1"), tell: set("1") },
      "start > first",
      "first > count",
      "count > check",
      "check > tell",
    ),
    again: ["check", "count", "tell"],
  },
  {
    what: "taken out",
    fix: flow({ first: set("1"), tell: set("1") }, "start > first", "first > tell"),
    again: ["tell"],
  },
])("a failed step that was $what: the steps after it run", async ({ fix, again }) => {
  const { p, id } = await failedRun();
  await p.deploy([fix]);
  const plan = await planOf(p, id);
  expect(plan).toMatchObject({ kept: ["first"], changed: [] });
  expect([...plan.again].sort()).toEqual(again);

  const said = await retry(p, id);
  expect(said.status, JSON.stringify(said.body)).toBe(201);
  expect((await ended(p, said.body.id)).status).toBe("succeeded");
  const did = await stepsOf(said.body.id);
  expect(did.kept).toEqual(plan.kept);
  expect(did.status).toEqual(
    Object.fromEntries(["start", "first", ...again].map((node) => [node, "succeeded"])),
  );
});

test.each([
  {
    what: "renamed",
    fix: flow({ one: set("1"), count: set("1") }, "start > one", "one > count"),
  },
  { what: "taken out", fix: flow({ count: set("1") }, "start > count") },
  {
    what: "put after a new step",
    fix: flow(
      { zero: set("1"), first: set("1"), count: set("1") },
      "start > zero",
      "zero > first",
      "first > count",
    ),
  },
])(
  "a kept step that was $what: the question says so, and the retry is refused",
  async ({ fix }) => {
    const { p, id } = await failedRun();
    await p.deploy([fix]);
    expect(await planOf(p, id)).toMatchObject({ kept: ["first"], changed: ["first"] });
    const said = await retry(p, id);
    expect([said.status, said.body.detail]).toEqual([
      409,
      "Version 2 changes steps this retry would keep (first). Retry from the start.",
    ]);
  },
);

/** What a failed step's error path is in the version of the retry decides if it is done. */
describe("a failed step whose failure was handled, by a step that failed too", () => {
  const load = ["start > load", "load > next"];
  const ran = flow({ load: WRONG, next: set("1"), tell: WRONG }, ...load, "load !> tell");

  test.each([
    {
      what: "is taken out: the step runs again, and what comes after it",
      fix: flow({ load: WRONG, next: set("1") }, ...load),
      kept: [],
      again: ["load", "next"],
      ends: { flow: "failed", steps: { load: "failed" } },
    },
    {
      what: "goes to a step with another name: that step runs",
      fix: flow({ load: WRONG, next: set("1"), say: set("1") }, ...load, "load !> say"),
      kept: ["load", "next"],
      again: ["say"],
      ends: { flow: "succeeded", steps: { load: "failed", next: "skipped", say: "succeeded" } },
    },
    {
      what: "goes to another step, and the first is still there: both run",
      fix: flow(
        { load: WRONG, next: set("1"), say: set("1"), tell: set("1") },
        ...load,
        "load !> say",
        "say > tell",
      ),
      kept: ["load", "next"],
      again: ["say", "tell"],
      ends: {
        flow: "succeeded",
        steps: { load: "failed", next: "skipped", say: "succeeded", tell: "succeeded" },
      },
    },
  ])("its error path $what", async ({ fix, kept, again, ends }) => {
    const p = await place(t, [ran]);
    const id = await p.start("it");
    expect((await ended(p, id)).status).toBe("failed");
    expect((await stepsOf(id)).status).toMatchObject({ load: "failed", next: "skipped" });
    await p.deploy([fix]);
    const plan = await planOf(p, id);
    expect({ ...plan, kept: [...plan.kept].sort(), again: [...plan.again].sort() }).toMatchObject({
      kept,
      again,
      changed: [],
    });
    const said = await retry(p, id);
    expect(said.status, JSON.stringify(said.body)).toBe(201);
    expect((await ended(p, said.body.id)).status).toBe(ends.flow);
    const did = await stepsOf(said.body.id);
    expect(did.kept).toEqual(kept);
    expect(did.status).toMatchObject(ends.steps);
  });
});

test("a test from a step does not pass over a step beside it whose own start was renamed", async () => {
  const p = await place(t, [
    flow(
      { count: WRONG, tell: set("1"), other: set("1") },
      "start > count",
      "count > tell",
      "start > other",
    ),
  ]);
  const id = await p.start("it");
  await ended(p, id);
  expect((await stepsOf(id)).status).toMatchObject({ tell: "skipped" });
  await p.deploy([
    flow(
      { count_rows: set("1"), tell: set("1"), other: set("1") },
      "start > count_rows",
      "count_rows > tell",
      "start > other",
    ),
  ]);
  const said = await t.admin.post(`${p.ws}/test-runs`, {
    flow: "it",
    testFrom: { flowRunId: id, node: "other" },
  });
  expect(said.status, JSON.stringify(said.body)).toBe(201);
  await ended(p, said.body.runId);
  expect((await stepsOf(said.body.runId)).status).toMatchObject({
    count_rows: "succeeded",
    tell: "succeeded",
  });
});

/** A start called `begin`, `count` after it, and a last step by the name that is given. */
const begun = (begin: string, key: string | undefined, value: FlowNode, last = "tell") =>
  manifest("flow", "it", {
    nodes: {
      [begin]: { ...manual, ...(key ? { key } : {}) } as FlowNode,
      count: value,
      [last]: set("1"),
    },
    edges: [
      { from: begin, to: "count" },
      { from: "count", to: last },
    ],
  });
const asked = async (
  first: ReturnType<typeof begun>,
  then: ReturnType<typeof begun>,
  from: string,
) => {
  const p = await place(t, [first]);
  const id = await p.start("it");
  await ended(p, id);
  await p.deploy([then]);
  const plan = await t.admin.get(`${p.ws}/flow-runs/${id}/retry-plan?bundle=active`);
  const said = await t.admin.post(`${p.ws}/flow-runs/${id}/retry`, { from, bundle: "active" });
  return { p, plan, said };
};

test.each(["failed", "start"])(
  "a retry from %s finds a start that was renamed by its key",
  async (from) => {
    // A step has the name that the start had: it is a step like any other.
    const { p, plan, said } = await asked(
      begun("start", "by_hand", set("trigger.nothing.here")),
      begun("begin", "by_hand", set("1"), "start"),
      from,
    );
    expect(plan.body).toMatchObject({ kept: [], changed: [] });
    expect(said.status, JSON.stringify(said.body)).toBe(201);
    expect(said.body.triggerNode).toBe("begin");
    expect((await ended(p, said.body.id)).status).toBe("succeeded");
    expect((await stepsOf(said.body.id)).status).toMatchObject({
      begin: "succeeded",
      count: "succeeded",
      start: "succeeded",
    });
  },
);

test("a kept step right after a start that was renamed is still the same step", async () => {
  const two = (begin: string, value: FlowNode) =>
    manifest("flow", "it", {
      nodes: { [begin]: { ...manual, key: "by_hand" } as FlowNode, first: set("1"), count: value },
      edges: [
        { from: begin, to: "first" },
        { from: "first", to: "count" },
      ],
    });
  const { p, plan, said } = await asked(two("start", WRONG), two("begin", set("1")), "failed");
  expect(plan.body).toMatchObject({ kept: ["first"], changed: [], again: ["count"] });
  expect(said.status, JSON.stringify(said.body)).toBe(201);
  expect((await ended(p, said.body.id)).status).toBe("succeeded");
  expect((await stepsOf(said.body.id)).kept).toEqual(["first"]);
});

test.each([
  { what: "was given a key", before: undefined, now: "by_hand" },
  { what: "lost its key", before: "by_hand", now: undefined },
])("a start that $what since is found by its name", async ({ before, now }) => {
  const { plan, said } = await asked(
    begun("start", before, set("trigger.nothing.here")),
    begun("start", now, set("1")),
    "failed",
  );
  expect(plan.status, JSON.stringify(plan.body)).toBe(200);
  expect(said.status, JSON.stringify(said.body)).toBe(201);
});

test("a start that is gone: the question and the retry say so, though another has its name", async () => {
  const { plan, said } = await asked(
    begun("start", "by_hand", set("trigger.nothing.here")),
    begun("start", "other", set("1")),
    "start",
  );
  const words = 'Version 2 does not have the start "start" of this run.';
  expect([plan.status, plan.body.detail]).toEqual([409, words]);
  expect([said.status, said.body.detail]).toEqual([409, words]);
});

test("a test from a step finds the start by its key, and says so when it is gone", async () => {
  const p = await place(t, [begun("start", "by_hand", set("1"))]);
  const id = await p.start("it");
  await ended(p, id);
  const again = async (now: ReturnType<typeof begun>) => {
    await p.deploy([now]);
    const testFrom = { flowRunId: id, node: "tell" };
    return t.admin.post(`${p.ws}/test-runs`, { flow: "it", testFrom });
  };
  const renamed = await again(begun("begin", "by_hand", set("1")));
  expect(renamed.status, JSON.stringify(renamed.body)).toBe(201);
  expect((await ended(p, renamed.body.runId)).status).toBe("succeeded");
  const { status, kept } = await stepsOf(renamed.body.runId);
  expect([Object.keys(status), kept]).toEqual([["begin", "count", "tell"], ["count"]]);
  // The step after the start is the same: only the start is gone.
  const gone = await again(begun("begin", "other", set("1")));
  expect([gone.status, gone.body.detail]).toEqual([
    409,
    'The flow does not have the start "start" of that run any more. Test the whole flow.',
  ]);
});
