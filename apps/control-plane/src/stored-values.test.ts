/**
 * A large value whose file is not in the file storage any more (#1308): its page says so, and
 * nothing starts again with an empty value in its place.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { completeRun } from "./kernel/execution/runs.js";
import { createWorkerCredential } from "./kernel/execution/workers.js";
import type { MemoryObjectStore } from "./storage.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, manual, place, script, until } from "./testing-flows.js";

// biome-ignore lint/suspicious/noExplicitAny: answers are free-form JSON here
type Any = any;

let t: TestApp;
let p: Awaited<ReturnType<typeof place>>;
beforeAll(async () => {
  t = await startTestApp();
  const half = { type: "set", values: { copy: "trigger.items" } };
  p = await place(
    t,
    [
      script("work"),
      // Two of 164 KB: the answer is kept in the store, and the input of the flow run is not.
      manifest("flow", "child", {
        nodes: { start: manual, one: half, two: half },
        edges: ["one", "two"].map((to) => ({ from: "start", to })),
      }),
      manifest("flow", "scripted", {
        nodes: {
          start: manual,
          work: { type: "script", script: "work" },
          stop: { type: "fail", message: "'Broke'" },
        },
        edges: [
          { from: "start", to: "work" },
          { from: "work", to: "stop" },
        ],
      }),
      manifest("flow", "parent", {
        nodes: {
          start: manual,
          // Large as well, and there: a retry copies it.
          copy: { type: "set", values: { copy: "trigger.items.map(i, i + i)" } },
          sub: { type: "subflow", flow: "child", input: "trigger" },
          stop: { type: "fail", message: "'Broke'" },
        },
        edges: [
          { from: "start", to: "copy" },
          { from: "copy", to: "sub" },
          { from: "sub", to: "stop" },
        ],
      }),
    ],
    // Where a test run is allowed.
    "dev",
  );
});
afterAll(async () => {
  await t?.stop();
});

const items = Array.from({ length: 2000 }, () => "y".repeat(80));
const large = { items: [...items, ...items] };
const ended = (id: string) => until(async () => (await p.flowRun(id)).status !== "running");
const flowPage = async (id: string) => (await t.admin.get(`${p.ws}/flow-runs/${id}`)).body;
const planOf = async (id: string) => (await t.admin.get(`${p.ws}/flow-runs/${id}/retry-plan`)).body;
const retry = (id: string, body: object) => t.admin.post(`${p.ws}/flow-runs/${id}/retry`, body);

test("a retry, and a test from a step, are refused when they would keep a step without its answer", async () => {
  const id = await p.start("parent", { items });
  await ended(id);
  const step = await t.db
    .selectFrom("step_run")
    .select("child_flow_run_id")
    .where("flow_run_id", "=", id)
    .where("node_id", "=", "sub")
    .executeTakeFirstOrThrow();
  const child = step.child_flow_run_id as string;
  const { output_ref: ref } = await p.flowRun(child);
  expect((await flowPage(child)).output).toEqual({ stored: ref });
  expect(await planOf(id)).toMatchObject({ kept: ["copy", "sub"], missing: [] });
  await t.kernel.storage.remove(ref as string);
  expect((await flowPage(child)).output).toEqual({ stored: ref, missing: true });

  const said =
    "The retry cannot keep the step sub: its output is not in the file storage any more. Retry from the start.";
  const kept = () => [...(t.kernel.storage as MemoryObjectStore).objects.keys()];
  const before = kept();
  const refused = await retry(id, { from: "failed" });
  expect([refused.status, refused.body.detail]).toEqual([409, said]);
  expect(kept()).toEqual(before);
  // The plan says it before anybody tries.
  expect(await planOf(id)).toMatchObject({ kept: ["copy", "sub"], missing: ["sub"] });
  const fromStep = await t.admin.post(`${p.ws}/test-runs`, {
    flow: "parent",
    testFrom: { flowRunId: id, node: "stop" },
  });
  expect([fromStep.status, fromStep.body.detail]).toEqual([409, said]);
  expect((await retry(id, { from: "start" })).status).toBe(201);
});

test("the plan of a retry names a kept step whose own answer or large input is gone", async () => {
  const id = await p.start("parent", { items });
  await ended(id);
  const copy = await t.db
    .selectFrom("step_run")
    .select("output_ref")
    .where("flow_run_id", "=", id)
    .where("node_id", "=", "copy")
    .executeTakeFirstOrThrow();
  expect((await planOf(id)).missing).toEqual([]);
  await t.kernel.storage.remove(copy.output_ref as string);
  expect((await planOf(id)).missing).toEqual(["copy"]);
  // An input that was kept with its step, and whose file is not there.
  await t.db
    .updateTable("step_run")
    .set({ input_ref: `flow-runs/${id}/gone.json` })
    .where("flow_run_id", "=", id)
    .where("node_id", "=", "sub")
    .execute();
  expect((await planOf(id)).missing).toEqual(["copy", "sub"]);
  // A storage that does not answer is not said to have lost anything.
  const asked = vi.spyOn(t.kernel.storage, "has").mockRejectedValue(new Error("No answer."));
  expect((await planOf(id)).missing).toEqual([]);
  asked.mockRestore();
});

test("the plan of a retry names a kept script step whose large answer is gone", async () => {
  const id = await p.start("scripted");
  const claimed = await until(() => p.claim().catch(() => undefined));
  await completeRun(t.kernel, p.scope, claimed.id, claimed.attempt, large);
  await ended(id);
  expect(await planOf(id)).toMatchObject({ kept: ["work"], missing: [] });
  await t.kernel.storage.remove((await p.run(claimed.id)).output_ref as string);
  expect(await planOf(id)).toMatchObject({ kept: ["work"], missing: ["work"] });
});

test("a flow run whose input is gone says so, and runs again with a new one only", async () => {
  const id = await p.start("child", large);
  await ended(id);
  const { input_ref: ref } = await p.flowRun(id);
  await t.kernel.storage.remove(ref as string);
  expect((await flowPage(id)).input).toEqual({ stored: ref, missing: true });
  const refused = await retry(id, { from: "start" });
  expect([refused.status, refused.body.detail]).toEqual([
    409,
    "The input of this run is not in the file storage any more. Run it again with a new input.",
  ]);
  expect((await retry(id, { from: "start", input: { items: [] } })).status).toBe(201);
});

test("a script's run whose values are gone is shown, and runs again with a new input only", async () => {
  const started = await t.admin.post(`${p.ws}/runs`, { script: "work", input: large });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const claimed = await p.claim();
  await completeRun(t.kernel, p.scope, claimed.id, claimed.attempt, large);
  const { id, input_ref: input, output_ref: output } = await p.run(claimed.id);
  for (const ref of [input, output]) await t.kernel.storage.remove(ref as string);
  const page = await t.admin.get(`${p.ws}/runs/${id}`);
  expect(page.status, JSON.stringify(page.body)).toBe(200);
  expect(page.body).toMatchObject({
    input: { stored: input, missing: true },
    output: { stored: output, missing: true },
  });
  const again = (body: object) => t.admin.post(`${p.ws}/runs/${id}/rerun`, body);
  const refused = await again({});
  expect([refused.status, refused.body.detail]).toEqual([
    409,
    "The input of this run is not in the file storage any more. Run it again with a new input.",
  ]);
  expect((await again({ input: {} })).status).toBe(201);
});

test("a storage that does not answer does not keep a page from being shown", async () => {
  const id = await p.start("child", { items });
  await ended(id);
  const { has } = t.kernel.storage;
  t.kernel.storage.has = async () => {
    throw new Error("no answer");
  };
  try {
    const { output } = await flowPage(id);
    expect(output).toEqual({ stored: (await p.flowRun(id)).output_ref });
  } finally {
    t.kernel.storage.has = has;
  }
});

describe("a worker's claim", () => {
  const gone =
    "The script did not run: the input of this run is not in the file storage any more. Run it again with a new input.";
  /** A workspace of its own, and what a worker does there over HTTP. */
  const working = async (told = false) => {
    const retries = { limit: 2, delaySeconds: 0, backoff: false };
    const at = await place(t, [
      script("work", { retries, ...(told ? { onFailure: { script: "alarm" } } : {}) }),
      ...(told
        ? [
            script("alarm"),
            script("heard"),
            manifest("trigger", "ends", {
              type: "event",
              event: "platform/run-finished",
              script: "heard",
            }),
          ]
        : []),
    ]);
    const { token } = await createWorkerCredential(t.db, { tenantId: at.tenant, name: "claims" });
    const workerId = randomUUID();
    const claim = async (): Promise<Any> => {
      const answer = await t.app.inject({
        method: "POST",
        url: "/api/v1/worker/claim",
        headers: { authorization: `Bearer ${token}` },
        payload: { workerId, version: "test", waitSeconds: 0 },
      });
      return { status: answer.statusCode, job: answer.json().job };
    };
    const started = async (input: object) => {
      const made = await t.admin.post(`${at.ws}/runs`, { script: "work", input });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return made.body.id as string;
    };
    const lost = async () => {
      const id = await started(large);
      await t.kernel.storage.remove((await at.run(id)).input_ref as string);
      return id;
    };
    return { ...at, claim, started, lost };
  };

  test("ends a run whose input is gone as any failed run, and hands out the next one", async () => {
    const at = await working(true);
    const lost = await at.lost();
    const healthy = await at.started({ n: 1 });
    expect(await at.claim()).toMatchObject({
      status: 200,
      job: { runId: healthy, input: { n: 1 } },
    });
    // Not tried again, though the script has retries: no attempt can run it.
    expect(await at.run(lost)).toMatchObject({
      status: "failed",
      attempt: 1,
      error: { message: gone },
    });
    // Its failure alert is sent, and what listens for the end of a run hears of it.
    const told = new Map<string, Any>();
    await until(async () => {
      const { job } = await at.claim();
      if (job) told.set(job.script.path, job.input);
      return told.has("alarm") && told.has("heard");
    });
    expect(told.get("alarm")).toMatchObject({ run: { id: lost, error: gone } });
    expect(told.get("heard")).toMatchObject({ runId: lost, status: "failed" });
  });

  test("ends a few of them at most before it answers", async () => {
    const at = await working();
    for (let i = 0; i < 12; i += 1) await at.lost();
    const failed = async () =>
      (
        await t.db
          .selectFrom("run")
          .select("id")
          .where("workspace_id", "=", at.workspace)
          .where("script_path", "=", "work")
          .where("status", "=", "failed")
          .execute()
      ).length;
    expect(await at.claim()).toMatchObject({ status: 200, job: null });
    expect(await failed()).toBe(10);
    expect(await at.claim()).toMatchObject({ status: 200, job: null });
    expect(await failed()).toBe(12);
  });

  test("asks a storage that does not answer again, and does not end the run", async () => {
    const at = await working();
    const id = await at.started(large);
    const { find } = t.kernel.storage;
    let failures = 2;
    t.kernel.storage.find = async (key) => {
      if (failures-- > 0) throw new Error("no answer");
      return find.call(t.kernel.storage, key);
    };
    try {
      expect(await at.claim()).toMatchObject({ status: 200, job: { runId: id, input: large } });
      const other = await at.started(large);
      failures = 3;
      expect((await at.claim()).status).toBe(500);
      expect((await at.run(other)).status).toBe("running");
    } finally {
      t.kernel.storage.find = find;
    }
  });
});
