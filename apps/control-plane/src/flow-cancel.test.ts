/**
 * Canceling a flow, and stopping what a failed flow has going: a stopped flow starts nothing new,
 * every run and step ends once, and a step says what its run really came to (#1035, #1036).
 */
import { sql } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { completeRun, failRun } from "./kernel/execution/runs.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, manual, place, script, until } from "./testing-flows.js";

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

type Place = Awaited<ReturnType<typeof place>>;

/** Whether something in this file's database waits for a flow run's lock. */
const lockWaited = async () =>
  (
    await sql`
      select 1 from pg_locks where locktype = 'advisory' and not granted
        and database = (select oid from pg_database where datname = current_database())
    `.execute(t.db)
  ).rows.length > 0;

/** Runs `during` once, in the pass that works out an expression with `marker` in it. */
function whileWorkingOut(marker: string, during: () => Promise<void>) {
  const expressions = t.kernel.expressions;
  const evaluate = expressions.evaluate.bind(expressions);
  let resolve: () => void;
  let reject: (error: unknown) => void;
  const done = new Promise<void>((ok, not) => {
    resolve = ok;
    reject = not;
  });
  expressions.evaluate = async (...args: Parameters<typeof evaluate>) => {
    if (String(args[0]).includes(marker)) {
      expressions.evaluate = evaluate;
      await during().then(resolve, reject);
    }
    return evaluate(...args);
  };
  return done;
}

/** Runs `first` between a cancel's first look at a run and its stop of the run's job. */
function beforeJobStops(first: () => Promise<unknown>) {
  const queue = t.kernel.queue;
  const cancel = queue.cancel.bind(queue);
  queue.cancel = async (...args: Parameters<typeof cancel>) => {
    queue.cancel = cancel;
    await first();
    return cancel(...args);
  };
  return () => {
    queue.cancel = cancel;
  };
}

const runsOf = (flowRunId: string) =>
  t.db.selectFrom("run").selectAll().where("flow_run_id", "=", flowRunId).execute();
const stepsOf = (flowRunId: string) =>
  t.db.selectFrom("step_run").selectAll().where("flow_run_id", "=", flowRunId).execute();
const stepOf = async (flowRunId: string, node: string, item = "") => {
  const step = (await stepsOf(flowRunId)).find(
    (one) => one.node_id === node && one.item_key === item,
  );
  if (!step) throw new Error(`no step ${node} ${item}`);
  return step;
};
const childOf = (flowRunId: string) =>
  t.db
    .selectFrom("flow_run")
    .selectAll()
    .where("parent_flow_run_id", "=", flowRunId)
    .executeTakeFirst();
const goingIn = async (flowRunId: string) =>
  [...(await runsOf(flowRunId)), ...(await stepsOf(flowRunId))].filter((one) =>
    ["queued", "running", "waiting"].includes(one.status),
  );
/** Claims runs until the one of this step comes. */
async function claimStep(p: Place, node: string) {
  for (;;) {
    const run = await p.claim();
    if (run.step_node === node) return run;
  }
}

const child = (last: Record<string, unknown>) =>
  manifest("flow", "child", {
    nodes: { start: manual, last },
    edges: [{ from: "start", to: "last" }],
  });

describe("a sub-flow that is moving when its parent is stopped", () => {
  const startsScript = (marker: string) => ({
    type: "script",
    script: "work",
    input: `{'${marker}': 1}`,
  });
  const works = (marker: string) => ({ type: "set", values: { a: `'${marker}'` } });

  /** Cancels the parent while the sub-flow's pass is under way. Gives both flow runs, ended. */
  async function cancelParent(last: Record<string, unknown>, marker: string) {
    const p = await place(t, [
      script("work"),
      child(last),
      manifest("flow", "parent", {
        nodes: { start: manual, sub: { type: "subflow", flow: "child" } },
        edges: [{ from: "start", to: "sub" }],
      }),
    ]);
    let id = "";
    let canceled: Promise<{ status: number }> | undefined;
    const reached = whileWorkingOut(marker, async () => {
      await until(async () => id !== "");
      let answered = false;
      canceled = t.admin.post(`${p.ws}/flow-runs/${id}/cancel`).finally(() => {
        answered = true;
      });
      // The pass goes on once the cancel is done, or waits for this pass.
      await until(async () => answered || (await lockWaited()));
    });
    id = await p.start("parent");
    await reached;
    expect((await canceled)?.status).toBe(200);
    const sub = (await childOf(id)) as { id: string };
    // Let the sub-flow's pass commit: it holds the sub-flow's lock until then.
    await t.db
      .transaction()
      .execute((trx) =>
        sql`select pg_advisory_xact_lock(hashtextextended(${sub.id}, 1))`.execute(trx),
      );
    return { p, id, sub: sub.id };
  }

  test("starts no script after the cancel", async () => {
    const { p, id, sub } = await cancelParent(startsScript("marker_a"), "marker_a");
    expect((await p.flowRun(id)).status).toBe("cancelled");
    expect({ sub: (await p.flowRun(sub)).status, going: await goingIn(sub) }).toEqual({
      sub: "cancelled",
      going: [],
    });
    expect((await stepOf(id, "sub")).status).toBe("cancelled");
  });

  test("ends once, and its step says what it came to", async () => {
    const { p, id, sub } = await cancelParent(works("marker_b"), "marker_b");
    expect((await p.flowRun(id)).status).toBe("cancelled");
    // The pass that was under way took the sub-flow to its end before the cancel could reach it.
    expect({ sub: (await p.flowRun(sub)).status, step: (await stepOf(id, "sub")).status }).toEqual({
      sub: "succeeded",
      step: "succeeded",
    });
  });

  test("starts no script after its parent has failed", async () => {
    const p = await place(t, [
      script("work"),
      script("breaks"),
      child(startsScript("marker_c")),
      manifest("flow", "parent", {
        nodes: {
          start: manual,
          sub: { type: "subflow", flow: "child" },
          breaks: { type: "script", script: "breaks" },
        },
        edges: [
          { from: "start", to: "breaks" },
          { from: "start", to: "sub" },
        ],
      }),
    ]);
    let id = "";
    const reached = whileWorkingOut("marker_c", async () => {
      await until(async () => id !== "");
      const run = await claimStep(p, "breaks");
      await failRun(t.kernel, p.scope, run.id, 1, { message: "Broke" });
      await until(async () => (await p.flowRun(id)).status !== "running" || (await lockWaited()));
    });
    id = await p.start("parent");
    await reached;
    await until(async () => (await p.flowRun(id)).status === "failed");
    const sub = (await childOf(id)) as { id: string };
    await t.db
      .transaction()
      .execute((trx) =>
        sql`select pg_advisory_xact_lock(hashtextextended(${sub.id}, 1))`.execute(trx),
      );
    expect({ sub: (await p.flowRun(sub.id)).status, going: await goingIn(sub.id) }).toEqual({
      sub: "cancelled",
      going: [],
    });
  });
});

describe("a script that ends as its flow is stopped", () => {
  test("is kept by a retry after a cancel, and does not run again", async () => {
    const p = await place(t, [
      script("work"),
      manifest("flow", "f", {
        nodes: { start: manual, charge: { type: "script", script: "work" } },
        edges: [{ from: "start", to: "charge" }],
      }),
    ]);
    const id = await p.start("f");
    await until(async () => (await runsOf(id)).length === 1);
    const run = await p.claim();
    const restore = beforeJobStops(() =>
      completeRun(t.kernel, p.scope, run.id, 1, { charged: true }),
    );
    const canceled = await t.admin.post(`${p.ws}/flow-runs/${id}/cancel`).finally(restore);
    expect(canceled.status).toBe(200);
    expect((await p.flowRun(id)).status).toBe("cancelled");
    expect((await p.run(run.id)).status).toBe("succeeded");
    expect((await stepOf(id, "charge")).status).toBe("succeeded");

    const retry = await t.admin.post(`${p.ws}/flow-runs/${id}/retry`, { from: "failed" });
    expect(retry.status, JSON.stringify(retry.body)).toBe(201);
    await until(async () => (await p.flowRun(retry.body.id)).status !== "running");
    expect((await p.flowRun(retry.body.id)).output).toEqual({ charge: { charged: true } });
    expect(await runsOf(retry.body.id)).toEqual([]);
  });

  test("fails its step with its own reason when it failed", async () => {
    const p = await place(t, [
      script("work"),
      manifest("flow", "f", {
        nodes: { start: manual, charge: { type: "script", script: "work" } },
        edges: [{ from: "start", to: "charge" }],
      }),
    ]);
    const id = await p.start("f");
    await until(async () => (await runsOf(id)).length === 1);
    const run = await p.claim();
    const restore = beforeJobStops(() =>
      failRun(t.kernel, p.scope, run.id, 1, { message: "Card refused" }),
    );
    await t.admin.post(`${p.ws}/flow-runs/${id}/cancel`).finally(restore);
    const step = await stepOf(id, "charge");
    expect({ status: step.status, error: step.error }).toEqual({
      status: "failed",
      error: { message: "Card refused" },
    });
    expect((await p.flowRun(id)).status).toBe("cancelled");
  });

  test("is kept by a retry after another step failed", async () => {
    const p = await place(t, [
      script("work"),
      script("breaks"),
      manifest("flow", "f", {
        nodes: {
          start: manual,
          charge: { type: "script", script: "work" },
          breaks: { type: "script", script: "breaks" },
        },
        edges: [
          { from: "start", to: "charge" },
          { from: "start", to: "breaks" },
        ],
      }),
    ]);
    const id = await p.start("f");
    await until(async () => (await runsOf(id)).length === 2);
    const claimed = [await p.claim(), await p.claim()];
    const charge = claimed.find((one) => one.step_node === "charge") as (typeof claimed)[0];
    const breaks = claimed.find((one) => one.step_node === "breaks") as (typeof claimed)[0];
    const restore = beforeJobStops(() =>
      completeRun(t.kernel, p.scope, charge.id, 1, { charged: true }),
    );
    await failRun(t.kernel, p.scope, breaks.id, 1, { message: "Broke" });
    await until(async () => (await p.flowRun(id)).status === "failed").finally(restore);
    expect((await p.run(charge.id)).status).toBe("succeeded");
    expect((await stepOf(id, "charge")).status).toBe("succeeded");
    const retry = await t.admin.post(`${p.ws}/flow-runs/${id}/retry`, { from: "failed" });
    await until(async () => (await runsOf(retry.body.id)).length > 0);
    expect((await runsOf(retry.body.id)).map((one) => one.step_node)).toEqual(["breaks"]);
  });
});

test("a step whose run was canceled on its own just before is canceled, not failed", async () => {
  const p = await place(t, [
    script("work"),
    manifest("flow", "f", {
      nodes: { start: manual, charge: { type: "script", script: "work" } },
      edges: [{ from: "start", to: "charge" }],
    }),
  ]);
  const id = await p.start("f");
  await until(async () => (await runsOf(id)).length === 1);
  const [run] = await runsOf(id);
  // Not moved on by a sweep between the two: the test app runs none.
  await t.admin.post(`${p.ws}/runs/${run?.id}/cancel`);
  await t.admin.post(`${p.ws}/flow-runs/${id}/cancel`);
  expect({ flow: (await p.flowRun(id)).status, step: (await stepOf(id, "charge")).status }).toEqual(
    { flow: "cancelled", step: "cancelled" },
  );
});
