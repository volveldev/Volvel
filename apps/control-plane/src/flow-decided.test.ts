import { afterAll, beforeAll, expect, test } from "vitest";
import { advance, advanceDueFlows, decideApproval } from "./kernel/flows/engine.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, manual, place, script, until } from "./testing-flows.js";

/**
 * A decision ends its step and commits, and the flow is moved on after that, by the process that
 * took the decision. When that process stops in between, the sweep has to find the flow, also
 * while another of its steps is still going.
 */
let t: TestApp;
let p: Awaited<ReturnType<typeof place>>;

beforeAll(async () => {
  t = await startTestApp();
  p = await place(t, [
    script("work"),
    manifest("flow", "decided", {
      nodes: {
        start: manual,
        work: { type: "script", script: "work" },
        ask: { type: "approval", title: "Go on?" },
        next: { type: "set", values: { one: "1" } },
      },
      edges: [
        { from: "start", to: "work" },
        { from: "start", to: "ask" },
        { from: "ask", to: "next", output: "approved" },
      ],
    }),
  ]);
}, 60_000);
afterAll(async () => {
  await t?.stop();
});

const steps = async (id: string) =>
  Object.fromEntries(
    (
      await t.db
        .selectFrom("step_run")
        .select(["node_id", "status", "handled"])
        .where("flow_run_id", "=", id)
        .execute()
    ).map((step) => [step.node_id, step]),
  );

/** A run whose approval was decided, and whose control plane then stopped: nothing moved it on. */
async function decided(approve: boolean) {
  const id = await p.start("decided");
  await until(async () => (await steps(id)).ask?.status === "waiting");
  await t.db.transaction().execute((trx) =>
    decideApproval(trx, {
      workspaceId: p.workspace,
      flowRunId: id,
      node: "ask",
      approve,
      comment: "Because.",
      decidedBy: null,
      via: "console",
    }),
  );
  expect((await steps(id)).next).toBeUndefined();
  return id;
}

test("what an approval leads to starts after a stop, while another step still goes", async () => {
  const id = await decided(true);
  await advanceDueFlows(t.kernel);
  expect(await steps(id)).toMatchObject({
    next: { status: "succeeded" },
    work: { status: "running" },
  });
  expect((await p.flowRun(id)).status).toBe("running");
  // It is found once, and not in every sweep as long as the other step goes.
  expect(await advanceDueFlows(t.kernel)).toBe(0);
  // The flag of the row is not the one the API shows, which is of a failure.
  const shown = (await t.admin.get(`${p.ws}/flow-runs/${id}`)).body;
  expect(shown.steps.find((step: { node: string }) => step.node === "ask")).toMatchObject({
    status: "succeeded",
    handled: false,
  });
});

test("a rejection with no way on ends the flow after a stop, and the step that still goes", async () => {
  const id = await decided(false);
  await advanceDueFlows(t.kernel);
  expect((await p.flowRun(id)).status).toBe("failed");
  expect(await steps(id)).toMatchObject({
    ask: { status: "failed" },
    work: { status: "cancelled" },
  });
});

test("a decision the flow was moved on after is not looked at again", async () => {
  const id = await decided(true);
  await advance(t.kernel, id);
  expect((await steps(id)).next?.status).toBe("succeeded");
  expect(await advanceDueFlows(t.kernel)).toBe(0);
});
