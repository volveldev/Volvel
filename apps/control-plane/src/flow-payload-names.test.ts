/**
 * Where a flow run keeps what is too large for its row: the flow run's own input and answer, and
 * each step's input and output, never under one name (#1041).
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import { completeRun } from "./kernel/execution/runs.js";
import { advance } from "./kernel/flows/engine.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, manual, place, script, until } from "./testing-flows.js";

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

const read = async (ref: string | null) =>
  JSON.parse((await t.kernel.storage.get(ref as string)).toString("utf8"));
const stepOf = (id: string, node: string) =>
  t.db
    .selectFrom("step_run")
    .selectAll()
    .where("flow_run_id", "=", id)
    .where("node_id", "=", node)
    .executeTakeFirstOrThrow();
/** 2000 texts of 80 characters: 164 KB, so that two copies are kept in the store and one is not. */
const items = Array.from({ length: 2000 }, () => "y".repeat(80));
const copies = (suffix: string) => ({
  type: "set",
  values: { copy: `trigger.items.map(i, i${suffix})` },
});

test("a step called output keeps its large output, and the flow run its own answer", async () => {
  const p = await place(t, [
    manifest("flow", "f", {
      nodes: { start: manual, output: copies(" + i"), one: copies(""), two: copies("") },
      edges: ["output", "one", "two"].map((to) => ({ from: "start", to })),
    }),
  ]);
  const id = await p.start("f", { items });
  await until(async () => (await p.flowRun(id)).status !== "running");
  const flow = await p.flowRun(id);
  expect(flow.status).toBe("succeeded");
  expect(Object.keys(await read((await stepOf(id, "output")).output_ref))).toEqual(["copy"]);
  expect(Object.keys(await read(flow.output_ref)).sort()).toEqual(["one", "output", "two"]);
});

test("a retry keeps the flow run's large input when a kept step is called input", async () => {
  const p = await place(t, [
    script("work"),
    manifest("flow", "f", {
      nodes: {
        start: manual,
        input: { type: "script", script: "work" },
        stop: { type: "fail", message: "'Broke'" },
      },
      edges: [
        { from: "start", to: "input" },
        { from: "input", to: "stop" },
      ],
    }),
  ]);
  const id = await p.start("f", { text: "g".repeat(300 * 1024) });
  await until(() =>
    t.db.selectFrom("run").select("id").where("flow_run_id", "=", id).executeTakeFirst(),
  );
  const run = await p.claim();
  await completeRun(t.kernel, p.scope, run.id, 1, { rows: "r".repeat(300 * 1024) });
  await until(async () => (await p.flowRun(id)).status === "failed");
  const again = async (of: string, from: string) =>
    (await t.admin.post(`${p.ws}/flow-runs/${of}/retry`, { from })).body.id as string;
  const retry = await again(id, "failed");
  await until(async () => (await p.flowRun(retry)).status === "failed");
  expect(Object.keys(await read((await p.flowRun(retry)).input_ref))).toEqual(["text"]);
  expect(Object.keys(await read((await stepOf(retry, "input")).output_ref))).toEqual(["rows"]);
  // Run again from the start, "with the same input": the input of the run people see.
  const second = await again(retry, "start");
  expect(Object.keys(await read((await p.flowRun(second)).input_ref))).toEqual(["text"]);
});

test("a flow run that was going at the upgrade ends without writing over what its steps stored", async () => {
  const p = await place(t, [
    manifest("flow", "f", {
      nodes: {
        start: manual,
        output: copies(" + i"),
        hold: { type: "approval", title: "Go on?" },
        one: copies(""),
        two: copies(""),
      },
      edges: [
        { from: "start", to: "output" },
        { from: "start", to: "hold" },
        { from: "hold", to: "one", output: "approved" },
        { from: "hold", to: "two", output: "approved" },
      ],
    }),
  ]);
  const id = await p.start("f", { items });
  await until(async () => (await stepOf(id, "hold").catch(() => undefined))?.status === "waiting");
  // As the version before kept them: every payload in the flow run's own folder.
  const old = async (from: string | null, name: string) => {
    const key = `flow-runs/${id}/${name}.json`;
    await t.kernel.storage.put(key, await t.kernel.storage.get(from as string), "application/json");
    if (from !== key) await t.kernel.storage.remove(from as string);
    return key;
  };
  const input = (await p.flowRun(id)).input_ref;
  const step = await stepOf(id, "output");
  const inputKey = input ? await old(input, "input") : null;
  const outputKey = await old(step.output_ref, "output");
  const stepInputKey = await old(step.input_ref, "output-input");
  await t.db.updateTable("flow_run").set({ input_ref: inputKey }).where("id", "=", id).execute();
  await t.db
    .updateTable("step_run")
    .set({ output_ref: outputKey, input_ref: stepInputKey })
    .where("flow_run_id", "=", id)
    .where("node_id", "=", "output")
    .execute();

  const approved = await t.admin.post(`${p.ws}/flow-runs/${id}/approvals/hold`, {
    decision: "approve",
  });
  expect(approved.status, JSON.stringify(approved.body)).toBeLessThan(300);
  await advance(t.kernel, id);
  const flow = await p.flowRun(id);
  expect(flow.status).toBe("succeeded");
  expect(Object.keys(await read((await stepOf(id, "output")).output_ref))).toEqual(["copy"]);
  expect(Object.keys(await read(flow.output_ref)).sort()).toEqual(["one", "output", "two"]);
  // A run of an earlier version is read by the page, and retried, by the keys in its rows.
  const seen = await t.admin.get(`${p.ws}/flow-runs/${id}`);
  expect(JSON.stringify(seen.body)).toContain(outputKey);
  const from = await t.admin.post(`${p.ws}/flow-runs/${id}/retry`, { from: "start" });
  expect(from.status, JSON.stringify(from.body)).toBe(201);
});
