import { randomUUID } from "node:crypto";
import { sql } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  claimRun,
  completeRun,
  endRunsWithoutJob,
  failRun,
  queueName,
  reapDeadRuns,
  requeueLostRuns,
} from "./kernel/execution/runs.js";
import { seeWorker } from "./kernel/execution/workers.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, manual, place, script, until } from "./testing-flows.js";

/**
 * A run ends once, in one transaction with its job, and only while it is running on the attempt
 * that is reported (#1034, #1039). A report that failed can be sent again.
 */
let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

/** Over what is kept in the run's row, so it goes to the object store. */
const LARGE = { text: "x".repeat(300 * 1024) };

/** Puts `instead` in place of one method while `during` runs. */
async function hooked<O extends object, K extends keyof O>(
  on: O,
  name: K,
  instead: (real: O[K]) => O[K],
  during: () => Promise<unknown>,
) {
  const real = on[name];
  on[name] = instead((real as (...args: unknown[]) => unknown).bind(on) as O[K]);
  try {
    await during();
  } finally {
    on[name] = real;
  }
}

async function going(more: Record<string, unknown> = {}) {
  // An event is kept only where something listens for it.
  const listener = { type: "event", event: "platform/run-finished", script: "heard" };
  const p = await place(t, [
    script("work", more),
    script("heard"),
    manifest("trigger", "ends", listener),
  ]);
  const started = await t.admin.post(`${p.ws}/runs`, { script: "work", input: {} });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const run = await p.claim();
  return { p, run, queue: queueName(run.workspace_id, run.pool), job: run.queue_job_id as string };
}

const finished = async (runId: string) =>
  (
    await t.db
      .selectFrom("event")
      .select("payload")
      .where("name", "=", "platform/run-finished")
      .where(sql<boolean>`payload->>'runId' = ${runId}`)
      .execute()
  ).map((row) => (row.payload as { status: string }).status);

const silentFor = (runId: string, time: string) =>
  sql`update run set last_heartbeat_at = now() - ${time}::interval where id = ${runId}`.execute(
    t.db,
  );

describe("a report that failed can be sent again", () => {
  test("after the object store refused the output once", async () => {
    const { p, run } = await going();
    let refused = 0;
    await hooked(
      t.kernel.storage,
      "put",
      (put) => async (key, body, type) => {
        if (key.startsWith(`runs/${run.id}/output`) && refused === 0) {
          refused += 1;
          throw new Error("the object store is away");
        }
        return put(key, body, type);
      },
      async () => {
        await expect(completeRun(t.kernel, p.scope, run.id, 1, LARGE)).rejects.toThrow(
          "the object store is away",
        );
        await completeRun(t.kernel, p.scope, run.id, 1, LARGE);
      },
    );
    expect((await p.run(run.id)).status).toBe("succeeded");
    const read = await t.admin.get(`${p.ws}/runs/${run.id}`);
    expect(read.body.output).toEqual(LARGE);
  });

  test("after a success or a last failure was cut off once the queue took it", async () => {
    const reports = {
      success: (g: Awaited<ReturnType<typeof going>>) =>
        completeRun(t.kernel, g.p.scope, g.run.id, 1, { ok: true }),
      "failure that is not tried again": (g: Awaited<ReturnType<typeof going>>) =>
        failRun(t.kernel, g.p.scope, g.run.id, 1, { message: "It broke." }, false),
      "failure with no retry left": (g: Awaited<ReturnType<typeof going>>) =>
        failRun(t.kernel, g.p.scope, g.run.id, 1, { message: "It broke." }),
    };
    const ends: Record<string, unknown> = {};
    for (const [name, report] of Object.entries(reports)) {
      const g = await going();
      let cut = 0;
      const cutOff = async (taken: Promise<boolean>) => {
        await taken;
        cut += 1;
        if (cut === 1) throw new Error("the database is away");
        return taken;
      };
      await hooked(
        t.kernel.queue,
        "complete",
        (complete) =>
          (...args) =>
            cutOff(complete(...args)),
        () =>
          hooked(
            t.kernel.queue,
            "fail",
            (fail) =>
              (...args) =>
                cutOff(fail(...args)),
            async () => {
              await expect(report(g), name).rejects.toThrow("the database is away");
              ends[name] = await report(g).then(
                () => "taken",
                (error: Error) => error.message,
              );
            },
          ),
      );
      const row = await g.p.run(g.run.id);
      ends[name] = [ends[name], row.status, (row.error as { message?: string } | null)?.message];
    }
    expect(ends).toEqual({
      success: ["taken", "succeeded", undefined],
      "failure that is not tried again": ["taken", "failed", "It broke."],
      "failure with no retry left": ["taken", "failed", "It broke."],
    });
  });
});

describe("a run ends once", () => {
  test("when it is canceled just after the queue took its report", async () => {
    const { p, run } = await going();
    let cancel: Promise<{ status: number }> | undefined;
    await hooked(
      t.kernel.queue,
      "complete",
      (complete) =>
        async (...args) => {
          const taken = await complete(...args);
          let answered = false;
          cancel = t.admin.post(`${p.ws}/runs/${run.id}/cancel`).then((answer) => {
            answered = true;
            return answer;
          });
          // The cancel has answered, or it waits for the report to commit.
          await until(async () => {
            if (answered) return true;
            const waits = await sql`select 1 from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`.execute(t.db);
            return waits.rows.length > 0;
          });
          return taken;
        },
      () => completeRun(t.kernel, p.scope, run.id, 1, { ok: true }).catch(() => undefined),
    );
    const { status } = (await cancel) as { status: number };
    expect(`${status} ${(await p.run(run.id)).status}`).toBe("409 succeeded");
    expect(await finished(run.id)).toEqual(["succeeded"]);
  });

  test("when it is canceled while its output is being stored", async () => {
    const { p, run } = await going();
    const kept: string[] = [];
    let status = 0;
    await hooked(
      t.kernel.storage,
      "put",
      (put) => async (key, body, type) => {
        await put(key, body, type);
        kept.push(key);
        status = (await t.admin.post(`${p.ws}/runs/${run.id}/cancel`)).status;
      },
      () => completeRun(t.kernel, p.scope, run.id, 1, LARGE).catch(() => undefined),
    );
    expect(`${status} ${(await p.run(run.id)).status}`).toMatch(/^(409 succeeded|200 cancelled)$/);
    expect(await finished(run.id)).toHaveLength(1);
    // What was stored for a report that was refused is not left behind.
    expect(kept).toHaveLength(1);
    await expect(t.kernel.storage.get(kept[0] as string)).rejects.toThrow();
  });

  test("a report of an attempt that was given up on leaves the next attempt alone", async () => {
    const { p, run, queue, job } = await going({
      retries: { limit: 1, delaySeconds: 0, backoff: false },
    });
    const other = randomUUID();
    await seeWorker(t.kernel, p.scope, other, "test");
    const second = { text: "y".repeat(300 * 1024) };
    let late: unknown;
    let once = false;
    await hooked(
      t.kernel.storage,
      "put",
      (put) => async (key, body, type) => {
        if (!once) {
          once = true;
          // The queue gives up on the first attempt, and the second one starts and ends.
          await t.kernel.queue.fail(queue, job, { message: "silent" });
          await sql`update run set status = 'queued' where id = ${run.id}`.execute(t.db);
          expect((await claimRun(t.kernel, p.scope, other))?.run.attempt).toBe(2);
          await completeRun(t.kernel, p.scope, run.id, 2, second);
        }
        return put(key, body, type);
      },
      async () => {
        late = await completeRun(t.kernel, p.scope, run.id, 1, LARGE).catch((error) => error);
      },
    );
    expect((late as Error).message).toContain("no longer in progress");
    expect((await t.admin.get(`${p.ws}/runs/${run.id}`)).body.output).toEqual(second);
  });
});

describe("a run left running by a job that has ended", () => {
  const sweep = async () => {
    await requeueLostRuns(t.kernel);
    await reapDeadRuns(t.kernel);
    await endRunsWithoutJob(t.kernel);
  };

  test("is failed, whether its job is completed or gone", async () => {
    const completed = await going();
    await t.kernel.queue.complete(completed.queue, completed.job);
    const gone = await going();
    await sql`delete from pgboss.job where id = ${gone.job}`.execute(t.db);
    for (const { run } of [completed, gone]) await silentFor(run.id, "1 hour");
    await sweep();
    await sweep();
    for (const { p, run } of [completed, gone]) {
      const row = await p.run(run.id);
      expect(row.status).toBe("failed");
      expect((row.error as { message: string }).message).toContain("did not save how it ended");
      expect(row.finished_at).not.toBeNull();
      expect(await finished(run.id)).toEqual(["failed"]);
    }
  });

  test("lets the flow that waits for it end", async () => {
    const p = await place(t, [
      script("work"),
      manifest("flow", "waits", {
        nodes: { start: manual, step: { type: "script", script: "work" } },
        edges: [{ from: "start", to: "step" }],
      }),
    ]);
    const flowRun = await p.start("waits");
    await until(async () => (await t.admin.get(`${p.ws}/runs`)).body.items.length > 0);
    const run = await p.claim();
    await t.kernel.queue.complete(
      queueName(run.workspace_id, run.pool),
      run.queue_job_id as string,
    );
    await silentFor(run.id, "1 hour");
    await sweep();
    await until(async () => (await p.flowRun(flowRun)).status === "failed");
  });

  test("is left alone while its job goes on, or its worker was heard from lately", async () => {
    const active = await going();
    await silentFor(active.run.id, "1 hour");
    const heard = await going();
    await t.kernel.queue.complete(heard.queue, heard.job);
    await silentFor(heard.run.id, "2 minutes");
    await sweep();
    expect((await active.p.run(active.run.id)).status).toBe("running");
    expect((await heard.p.run(heard.run.id)).status).toBe("running");
    await completeRun(t.kernel, active.p.scope, active.run.id, 1, { ok: true });
    expect((await active.p.run(active.run.id)).status).toBe("succeeded");
  });
});
