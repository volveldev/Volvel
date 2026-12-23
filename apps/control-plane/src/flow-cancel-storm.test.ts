/**
 * Flows canceled, sub-flows canceled, runs reported and canceled, and flows swept, all at once and
 * over many connections: no lock is waited for in a ring, and nothing is left going (#1035).
 *
 * It lasts a few seconds, and longer when a slow machine has not come to every kind of work by then.
 * `FLOW_STORM_SECONDS=60` makes it last longer.
 */
import { sql } from "@volvel/db";
import { afterAll, beforeAll, expect, test } from "vitest";
import { HttpError } from "./kernel/errors.js";
import { completeRun, failRun } from "./kernel/execution/runs.js";
import { advanceDueFlows } from "./kernel/flows/engine.js";
import { startTestApp, type TestApp } from "./testing.js";
import { manifest, manual, place, script, until } from "./testing-flows.js";

const SECONDS = Number(process.env.FLOW_STORM_SECONDS ?? 4);
/** How much longer it goes on, at most, for the kinds of work that have not happened yet. */
const MORE_SECONDS = 60;

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

const pick = <T>(from: T[]): T | undefined => from[Math.floor(Math.random() * from.length)];

test(
  "many cancels, reports and sweeps at once end every flow, and none waits for another for ever",
  async () => {
    const p = await place(t, [
      script("work"),
      manifest("flow", "leaf", {
        nodes: {
          start: manual,
          one: { type: "script", script: "work" },
          two: { type: "script", script: "work" },
          last: { type: "script", script: "work" },
        },
        edges: [
          { from: "start", to: "one" },
          { from: "start", to: "two" },
          { from: "one", to: "last" },
        ],
      }),
      manifest("flow", "middle", {
        nodes: {
          start: manual,
          side: { type: "script", script: "work" },
          leaf: { type: "subflow", flow: "leaf" },
        },
        edges: [
          { from: "start", to: "side" },
          { from: "start", to: "leaf" },
        ],
      }),
      manifest("flow", "top", {
        nodes: {
          start: manual,
          side: { type: "script", script: "work" },
          each: {
            type: "foreach",
            items: "[1, 2, 3, 4]",
            flow: "middle",
            input: "{'n': item}",
            concurrency: 3,
          },
          sub: { type: "subflow", flow: "middle" },
        },
        edges: [
          { from: "start", to: "side" },
          { from: "start", to: "each" },
          { from: "start", to: "sub" },
        ],
      }),
    ]);
    const wrong: string[] = [];
    const note = (error: unknown) => {
      const { code, message } = error as { code?: string; message?: string };
      wrong.push(`${code ?? ""} ${message ?? String(error)}`);
    };
    // What a pass that nobody waits for could not do is only logged.
    const log = t.kernel.log.error.bind(t.kernel.log);
    t.kernel.log.error = ((about: { err?: unknown }, ...rest: unknown[]) => {
      if (about?.err) note(about.err);
      return (log as (...args: unknown[]) => void)(about, ...rest);
    }) as typeof t.kernel.log.error;

    const did = {
      started: 0,
      canceled: 0,
      subCanceled: 0,
      runCanceled: 0,
      bulk: 0,
      reported: 0,
      swept: 0,
    };
    const ends = Date.now() + SECONDS * 1000;
    const missing = () => Object.entries(did).flatMap(([kind, count]) => (count > 0 ? [] : [kind]));
    const goesOn = () =>
      Date.now() < ends || (missing().length > 0 && Date.now() < ends + MORE_SECONDS * 1000);
    const going = (sub: boolean) =>
      t.db
        .selectFrom("flow_run")
        .select("id")
        .where("status", "=", "running")
        .where("parent_flow_run_id", sub ? "is not" : "is", null)
        .limit(50)
        .execute();
    /** A cancel is taken, or refused because the thing had ended. Nothing else. */
    const post = async (url: string, body?: unknown) => {
      const answer = await t.admin.post(`${p.ws}${url}`, body);
      if (![200, 409].includes(answer.status)) {
        wrong.push(`${url} ${answer.status} ${JSON.stringify(answer.body)}`);
      }
      return answer.status === 200;
    };
    const loop = async (act: () => Promise<unknown>, pause: number) => {
      while (goesOn()) {
        await act().catch(note);
        await new Promise((resolve) => setTimeout(resolve, Math.random() * pause));
      }
    };
    const start = async () => {
      if ((await going(false)).length >= 12) return;
      await p.start("top");
      did.started += 1;
    };
    const cancelFlow = async () => {
      const one = pick(await going(false));
      if (one && (await post(`/flow-runs/${one.id}/cancel`))) did.canceled += 1;
    };
    const cancelSub = async () => {
      const one = pick(await going(true));
      if (one && (await post(`/flow-runs/${one.id}/cancel`))) did.subCanceled += 1;
    };
    const cancelRun = async () => {
      const one = pick(
        await t.db
          .selectFrom("run")
          .select("id")
          .where("status", "in", ["queued", "running"])
          .limit(50)
          .execute(),
      );
      if (one && (await post(`/runs/${one.id}/cancel`))) did.runCanceled += 1;
    };
    const cancelAll = async () => {
      if (await post("/runs/cancel", { include: "all" })) did.bulk += 1;
      if (await post("/flow-runs/cancel", {})) did.bulk += 1;
    };
    const work = async () => {
      const run = await p.claim().catch(() => undefined);
      if (!run) return;
      const report =
        Math.random() < 0.1
          ? failRun(t.kernel, p.scope, run.id, run.attempt, { message: "Broke" })
          : completeRun(t.kernel, p.scope, run.id, run.attempt, { ok: true });
      await report.then(
        () => {
          did.reported += 1;
        },
        // Refused: the run was canceled while it ran.
        (error: unknown) => {
          if (!(error instanceof HttpError)) throw error;
        },
      );
    };
    const sweep = async () => {
      await advanceDueFlows(t.kernel);
      did.swept += 1;
    };
    await Promise.all([
      ...Array.from({ length: 3 }, () => loop(start, 10)),
      ...Array.from({ length: 3 }, () => loop(cancelFlow, 60)),
      ...Array.from({ length: 3 }, () => loop(cancelSub, 60)),
      ...Array.from({ length: 2 }, () => loop(cancelRun, 60)),
      ...Array.from({ length: 6 }, () => loop(work, 5)),
      ...Array.from({ length: 2 }, () => loop(sweep, 50)),
      loop(cancelAll, 1500),
    ]);

    // The storm is over. Whatever still goes is canceled, and nothing is left behind.
    await until(async () => {
      await advanceDueFlows(t.kernel);
      for (const { id } of await going(false)) await post(`/flow-runs/${id}/cancel`);
      return (await going(false)).length === 0;
    }, 20_000);
    const left = await sql<{ what: string; n: string }>`
      select 'flow run' as what, count(*) as n from flow_run where status = 'running'
      union all select 'step', count(*) from step_run where status in ('running', 'waiting')
      union all select 'run', count(*) from run where status in ('queued', 'running')
      union all select 'job', count(*) from run r join pgboss.job j on j.id = r.queue_job_id
        where j.state in ('created', 'retry', 'active')
    `.execute(t.db);
    const deadlocks = await sql<{ n: string }>`
      select deadlocks as n from pg_stat_database where datname = current_database()
    `.execute(t.db);
    // What a step says, beside what its run or sub-flow came to.
    const apart = await sql<{ step: string; work: string; n: string }>`
      select s.status as step, coalesce(r.status, c.status) as work, count(*) as n
      from step_run s left join run r on r.id = s.run_id left join flow_run c on c.id = s.child_flow_run_id
      where coalesce(r.status, c.status) <> s.status
        -- A run canceled on its own fails its step.
        and not (s.status = 'failed' and coalesce(r.status, c.status) = 'cancelled')
      group by 1, 2
    `.execute(t.db);
    if (process.env.FLOW_STORM_SECONDS) console.log(did, deadlocks.rows, apart.rows);
    expect(wrong).toEqual([]);
    expect(Object.fromEntries(left.rows.map((row) => [row.what, Number(row.n)]))).toEqual({
      "flow run": 0,
      step: 0,
      run: 0,
      job: 0,
    });
    expect(Number(deadlocks.rows[0]?.n)).toBe(0);
    // Every kind took part.
    expect(missing()).toEqual([]);
  },
  (SECONDS + MORE_SECONDS + 60) * 1000,
);
