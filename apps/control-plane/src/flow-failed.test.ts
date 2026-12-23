/**
 * How a flow that fails ends what it has going: when a step of it failed, and when the sweep gave
 * up on it (#1037, #1042).
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import { completeRun, failRun } from "./kernel/execution/runs.js";
import { advanceDueFlows } from "./kernel/flows/engine.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, manual, place, script, until } from "./testing-flows.js";

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

/** While `work` goes on, the expression that holds `marker` throws, as when nothing can be read. */
async function broken(marker: string, reason: string, work: () => Promise<void>) {
  const expressions = t.kernel.expressions;
  const evaluate = expressions.evaluate.bind(expressions);
  expressions.evaluate = async (...args: Parameters<typeof evaluate>) => {
    if (String(args[0]).includes(marker)) throw new Error(reason);
    return evaluate(...args);
  };
  try {
    await work();
  } finally {
    expressions.evaluate = evaluate;
  }
}

test("a flow run the sweep gives up on stops its scripts, says it failed and is alerted", async () => {
  const p = await place(t, [
    script("work"),
    script("handler"),
    manifest("event", "unused", { payload: { type: "object" } }),
    manifest("trigger", "hears", {
      type: "event",
      script: "handler",
      event: "platform/flow-run-finished",
    }),
    manifest("flow", "two", {
      nodes: {
        start: manual,
        slow: { type: "script", script: "work" },
        pause: { type: "delay", seconds: 1 },
        after: { type: "set", values: { a: "'marker_c'" } },
      },
      edges: [
        { from: "start", to: "slow" },
        { from: "start", to: "pause" },
        { from: "pause", to: "after" },
      ],
    }),
  ]);
  const set = await t.admin.patch(p.ws, { failureAlert: { script: "handler" } });
  expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
  const id = await p.start("two");
  await until(() =>
    t.db.selectFrom("run").select("id").where("flow_run_id", "=", id).executeTakeFirst(),
  );
  await new Promise((resolve) => setTimeout(resolve, 1100));

  // Three passes in a row throw, as when the bundle or the object store cannot be read.
  await broken("marker_c", "the store is away", async () => {
    for (let i = 0; i < 3; i += 1) await advanceDueFlows(t.kernel);
  });
  const flow = await p.flowRun(id);
  expect(flow.status).toBe("failed");
  await new Promise((resolve) => setTimeout(resolve, 500));
  const step = await t.db
    .selectFrom("run")
    .select("status")
    .where("flow_run_id", "=", id)
    .executeTakeFirstOrThrow();
  const event = await t.db
    .selectFrom("event")
    .select("name")
    .where("workspace_id", "=", p.workspace)
    .execute();
  expect({
    script: step.status,
    events: event.map((one) => one.name),
    alerted: (await p.flowRun(id)).alert !== null,
  }).toEqual({
    script: "cancelled",
    events: ["platform/flow-run-finished"],
    alerted: true,
  });
});

test("control: a flow run that fails in the usual way stops its scripts, says so and is alerted", async () => {
  const p = await place(t, [
    script("work"),
    script("handler"),
    manifest("trigger", "hears", {
      type: "event",
      script: "handler",
      event: "platform/flow-run-finished",
    }),
    manifest("flow", "two", {
      nodes: {
        start: manual,
        slow: { type: "script", script: "work" },
        stop: { type: "fail", message: "'Broke'" },
      },
      edges: [
        { from: "start", to: "slow" },
        { from: "start", to: "stop" },
      ],
    }),
  ]);
  await t.admin.patch(p.ws, { failureAlert: { script: "handler" } });
  const id = await p.start("two");
  await until(async () => (await p.flowRun(id)).alert !== null);
  const step = await t.db
    .selectFrom("run")
    .select("status")
    .where("flow_run_id", "=", id)
    .executeTakeFirstOrThrow();
  const event = await t.db
    .selectFrom("event")
    .select("name")
    .where("workspace_id", "=", p.workspace)
    .execute();
  expect({ script: step.status, events: event.map((one) => one.name) }).toEqual({
    script: "cancelled",
    events: ["platform/flow-run-finished"],
  });
});

test("a flow run the sweep gives up on stops its sub-flows, and keeps the step that was done", async () => {
  const p = await place(t, [
    script("work"),
    manifest("flow", "child", {
      nodes: { start: manual, inside: { type: "script", script: "work" } },
      edges: [{ from: "start", to: "inside" }],
    }),
    manifest("flow", "two", {
      nodes: {
        start: manual,
        sub: { type: "subflow", flow: "child" },
        charge: { type: "script", script: "work" },
        after: { type: "set", values: { a: "'marker_d'" } },
      },
      edges: [
        { from: "start", to: "sub" },
        { from: "start", to: "charge" },
        { from: "charge", to: "after" },
      ],
    }),
  ]);
  const id = await p.start("two");
  const runs = () =>
    t.db.selectFrom("run").selectAll().where("workspace_id", "=", p.workspace).execute();
  await until(async () => (await runs()).length === 2);
  const claimed = [await p.claim(), await p.claim()];
  const charge = claimed.find((run) => run.step_node === "charge") as (typeof claimed)[0];

  await broken("marker_d", "the store is away", async () => {
    await completeRun(t.kernel, p.scope, charge.id, 1, { charged: true });
    await until(async () => {
      await advanceDueFlows(t.kernel);
      return (await p.flowRun(id)).status !== "running";
    });
  });
  expect((await p.flowRun(id)).error?.message).toBe("The flow could not go on: the store is away");
  const steps = await t.db
    .selectFrom("step_run")
    .select(["node_id", "status"])
    .where("flow_run_id", "=", id)
    .orderBy("node_id")
    .execute();
  expect(steps).toEqual([
    { node_id: "charge", status: "succeeded" },
    { node_id: "start", status: "succeeded" },
    { node_id: "sub", status: "cancelled" },
  ]);
  const child = await t.db
    .selectFrom("flow_run")
    .select("status")
    .where("parent_flow_run_id", "=", id)
    .executeTakeFirstOrThrow();
  expect(child.status).toBe("cancelled");
  expect((await runs()).map((run) => run.status).sort()).toEqual(["cancelled", "succeeded"]);
});

test("the items a For each stops because another failed are canceled, not failed", async () => {
  const p = await place(t, [
    script("work"),
    manifest("flow", "each", {
      nodes: {
        start: manual,
        each_one: {
          type: "foreach",
          items: "[{'n': 1}, {'n': 2}, {'n': 3}]",
          script: "work",
          concurrency: 3,
        },
      },
      edges: [{ from: "start", to: "each_one" }],
    }),
  ]);
  const id = await p.start("each");
  await until(
    async () =>
      (await t.db.selectFrom("run").select("id").where("flow_run_id", "=", id).execute()).length ===
      3,
  );
  const run = await p.claim();
  await failRun(t.kernel, p.scope, run.id, 1, { message: "Broke" });
  await until(async () => (await p.flowRun(id)).status === "failed");
  const items = await t.db
    .selectFrom("step_run")
    .select(["item_key", "status"])
    .where("flow_run_id", "=", id)
    .where("item_key", "<>", "")
    .orderBy("item_key")
    .execute();
  expect(items.map((one) => one.status).sort()).toEqual(["cancelled", "cancelled", "failed"]);
});

test("the reason of a flow run the sweep gives up on is cleaned and cut by the shared function", async () => {
  const p = await place(t, [
    script("work"),
    manifest("flow", "one", {
      nodes: {
        start: manual,
        first: { type: "script", script: "work" },
        after: { type: "set", values: { a: "'marker_e'" } },
      },
      edges: [
        { from: "start", to: "first" },
        { from: "first", to: "after" },
      ],
    }),
  ]);
  const held = "kept-words-of-the-workspace";
  expect((await t.admin.put(`${p.ws}/secrets/WORDS`, { value: held })).status).toBe(204);
  const id = await p.start("one");
  await until(() =>
    t.db.selectFrom("run").select("id").where("flow_run_id", "=", id).executeTakeFirst(),
  );
  const run = await p.claim();
  const odd = `${held.slice(0, 9)}\u0000${held.slice(9)}`;
  await broken("marker_e", `it read ${odd} and ${held}, ${"x".repeat(600)}`, async () => {
    await completeRun(t.kernel, p.scope, run.id, 1, {});
    await until(async () => {
      await advanceDueFlows(t.kernel);
      return (await p.flowRun(id)).status !== "running";
    });
  });
  const message = (await p.flowRun(id)).error?.message as string;
  expect(message).toMatch(/^The flow could not go on: it read (\S+) and \1, x+$/);
  expect(message).not.toContain(held);
  expect(message).toHaveLength(500);
});
