/**
 * A large value whose file is not in the file storage any more (#1308): its page says so, and
 * nothing starts again with an empty value in its place.
 */
import { randomUUID } from "node:crypto";
import { sql } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { completeRun, failRun, queueName } from "./kernel/execution/runs.js";
import { createWorkerCredential } from "./kernel/execution/workers.js";
import type { MemoryObjectStore, ObjectStore } from "./storage.js";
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
  await t.kernel.storage.remove(ref as string);
  expect((await flowPage(child)).output).toEqual({ stored: ref, missing: true });

  const said =
    "The retry cannot keep the step sub: its output is not in the file storage any more. Retry from the start.";
  const kept = () => [...(t.kernel.storage as MemoryObjectStore).objects.keys()];
  const before = kept();
  const refused = await retry(id, { from: "failed" });
  expect([refused.status, refused.body.detail]).toEqual([409, said]);
  expect(kept()).toEqual(before);
  const fromStep = await t.admin.post(`${p.ws}/test-runs`, {
    flow: "parent",
    testFrom: { flowRunId: id, node: "stop" },
  });
  expect([fromStep.status, fromStep.body.detail]).toEqual([409, said]);
  expect((await retry(id, { from: "start" })).status).toBe(201);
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
  const working = async (told = false, limit = 2) => {
    const retries = { limit, delaySeconds: 0, backoff: false };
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
    const { token, row } = await createWorkerCredential(t.db, {
      tenantId: at.tenant,
      name: "claims",
    });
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
    return { ...at, scope: { ...at.scope, credentialId: row.id }, claim, started, lost };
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

  /** The run's files are asked of `find` while `work` runs, and of the real storage after it. */
  const withStorage = async (find: ObjectStore["find"], work: () => Promise<void>) => {
    const { storage } = t.kernel;
    const other: ObjectStore = Object.create(storage, { find: { value: find } });
    Object.assign(t.kernel, { storage: other });
    try {
      await work();
    } finally {
      Object.assign(t.kernel, { storage });
    }
  };
  const silent = async () => {
    throw new Error("no answer");
  };
  const waits = {
    status: "queued",
    worker_id: null,
    error: { message: "The file storage did not answer. The run waits and is tried again." },
  };
  /** What was put back is due now, and not in 30 seconds. */
  const dueNow = (at: { workspace: string }) =>
    sql`update pgboss.job set start_after = now()
      where name = ${queueName(at.workspace, null)} and state < 'active'`.execute(t.db);

  test("asks a storage that does not answer again", async () => {
    const at = await working();
    const id = await at.started(large);
    const { storage } = t.kernel;
    let failures = 2;
    await withStorage(
      async (key) => (failures-- > 0 ? silent() : storage.find(key)),
      async () => {
        expect(await at.claim()).toMatchObject({ status: 200, job: { runId: id, input: large } });
      },
    );
  });

  test("puts a run back in line while the storage does not answer, and hands out the next one", async () => {
    const at = await working(false, 0);
    const id = await at.started(large);
    const second = await at.started(large);
    const small = await at.started({ n: 1 });
    const asked: string[] = [];
    await withStorage(
      async (key) => {
        asked.push(key);
        return silent();
      },
      async () => {
        // The small one needs nothing from the storage.
        expect(await at.claim()).toMatchObject({ status: 200, job: { runId: small } });
        // What was put back is not due at once.
        expect(await at.claim()).toMatchObject({ status: 200, job: null });
        // While the storage is left alone, a run that does not need it still starts.
        const next = await at.started({ n: 2 });
        expect(await at.claim()).toMatchObject({ status: 200, job: { runId: next } });
      },
    );
    for (const one of [id, second]) {
      expect(await at.run(one)).toMatchObject({ ...waits, attempt: 0, started_at: null });
    }
    // The second did not wait for the storage again.
    expect(new Set(asked)).toEqual(new Set([(await at.run(id)).input_ref]));
    // Only the runs that a worker was given count as started.
    await t.kernel.figures.flush();
    const { value } = await t.db
      .selectFrom("figure")
      .select((eb) => eb.fn.sum<string>("value").as("value"))
      .where("workspace_id", "=", at.workspace)
      .where("name", "=", "runs.started")
      .executeTakeFirstOrThrow();
    expect(Number(value)).toBe(2);

    // It has no retries, and the claim that gave it to nobody did not use its attempt.
    await dueNow(at);
    expect(await at.claim()).toMatchObject({ job: { runId: id, attempt: 1, input: large } });
    await completeRun(t.kernel, at.scope, id, 1, {});
    expect(await at.run(id)).toMatchObject({ status: "succeeded", error: null });
  });

  test("puts a run back as the attempt it was", async () => {
    const at = await working();
    const id = await at.started(large);
    expect((await at.claim()).job.attempt).toBe(1);
    await failRun(t.kernel, at.scope, id, 1, { message: "Broke" });
    await withStorage(silent, async () => {
      expect(await at.claim()).toMatchObject({ status: 200, job: null });
      expect(await at.run(id)).toMatchObject({ ...waits, attempt: 1 });
    });
    await dueNow(at);
    expect((await at.claim()).job).toMatchObject({ runId: id, attempt: 2 });
  });

  test("answers before the queue misses the worker, and starts the run once a slow file has come", async () => {
    const at = await working(false, 0);
    const id = await at.started(large);
    const second = await at.started(large);
    const { storage } = t.kernel;
    const asked: string[] = [];
    const file = Promise.withResolvers<void>();
    await withStorage(
      async (key) => {
        asked.push(key);
        if (asked.length === 1) await file.promise;
        return storage.find(key);
      },
      async () => {
        const began = Date.now();
        expect(await at.claim()).toMatchObject({ status: 200, job: null });
        expect(Date.now() - began).toBeLessThan(15_000);
        expect(await at.run(id)).toMatchObject({ ...waits, attempt: 0 });
        expect(asked).toHaveLength(1);
        // The file comes after the claim has ended. The next claim has it, and does not ask again.
        file.resolve();
        await dueNow(at);
        expect(await at.claim()).toMatchObject({ job: { runId: id, attempt: 1, input: large } });
        expect(asked).toHaveLength(1);
        // The storage answered, so it is asked at once for the next run too.
        expect(await at.claim()).toMatchObject({ job: { runId: second, input: large } });
      },
    );
  });

  test("puts a run back when the storage does not answer for its script", async () => {
    const at = await working(false, 0);
    const id = await at.started({ n: 1 });
    // A bundle that this replica has not read yet, as after a restart.
    const unread = randomUUID();
    await sql`insert into bundle select (jsonb_populate_record(b, jsonb_build_object(
        'id', ${unread}::text, 'version', b.version + 1, 'digest', 'sha256:' || ${unread}::text))).*
      from bundle b where b.workspace_id = ${at.workspace}`.execute(t.db);
    await t.db.updateTable("run").set({ bundle_id: unread }).where("id", "=", id).execute();
    await withStorage(silent, async () => {
      expect(await at.claim()).toMatchObject({ status: 200, job: null });
    });
    expect(await at.run(id)).toMatchObject({ ...waits, attempt: 0 });
    await dueNow(at);
    expect((await at.claim()).job).toMatchObject({ runId: id, attempt: 1 });
  });

  /** Claims a run while `meanwhile` happens to it, and then the storage does not answer. */
  const claimWhile = async (meanwhile: (id: string) => Promise<unknown>) => {
    const at = await working();
    const id = await at.started(large);
    let first = true;
    await withStorage(
      async () => {
        if (first) {
          first = false;
          await meanwhile(id);
        }
        return silent();
      },
      async () => {
        expect(await at.claim()).toMatchObject({ status: 200, job: null });
      },
    );
    return { at, id };
  };
  const cancel = async (id: string) => {
    const { workspace_id: w, tenant_id: tenant } = await p.run(id);
    const answer = await t.admin.post(`/tenants/${tenant}/workspaces/${w}/runs/${id}/cancel`, {});
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
  };

  test("leaves a run that was canceled while the storage was asked", async () => {
    const { at, id } = await claimWhile(cancel);
    expect(await at.run(id)).toMatchObject({ status: "cancelled", error: null });
    await dueNow(at);
    expect(await at.claim()).toMatchObject({ status: 200, job: null });
  });

  test("leaves a run that another worker took while the storage was asked", async () => {
    // The queue took it back, and it was claimed again as its second attempt.
    const other = randomUUID();
    const { at, id } = await claimWhile(async (run) => {
      await sql`update pgboss.job set retry_count = 1
        where id = (select queue_job_id from run where id = ${run})`.execute(t.db);
      await t.db
        .updateTable("run")
        .set({ attempt: 2, worker_id: other })
        .where("id", "=", run)
        .execute();
    });
    const run = await at.run(id);
    expect(run).toMatchObject({ status: "running", attempt: 2, worker_id: other, error: null });
    const queue = queueName(at.workspace, null);
    expect(await t.kernel.queue.state(queue, run.queue_job_id as string)).toBe("active");
  });

  test("a run that waits for the storage is canceled at once", async () => {
    const { at, id } = await claimWhile(async () => {});
    expect(await at.run(id)).toMatchObject(waits);
    await cancel(id);
    expect((await at.run(id)).status).toBe("cancelled");
    await dueNow(at);
    expect(await at.claim()).toMatchObject({ status: 200, job: null });
  });
});
