import { gzipSync } from "node:zlib";
import { sql } from "@volvel/db";
import { isCommit, loseAnswers } from "@volvel/db/testing";
import { fc, PROPERTY_TIMEOUT, runs } from "@volvel/manifest/testing";
import { csvField, csvHeader, landRows } from "@volvel/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { queueName, requeueLostRuns } from "./kernel/execution/runs.js";
import { settleModelJobs } from "./kernel/pipelines.js";
import { startTestApp, type TestApp } from "./testing.js";
import {
  after,
  codeModel,
  LANDED_MODES,
  type LandedMode,
  placeWithWorker,
  type Row,
  type Taken,
} from "./testing-landing.js";

/**
 * Rows a worker lands are taken once (#659, decision 0016 §4), however often a call is sent: for
 * generated rows, chunks and orders, with copies that arrive at the same moment, through the
 * worker's own `landRows` over a network that drops, repeats, delays and loses answers, and when
 * a worker is lost and the next attempt lands.
 */
let t: TestApp;
let p: Awaited<ReturnType<typeof placeWithWorker>>;

const pathOf = (mode: LandedMode) => `landed/${mode}`;

beforeAll(async () => {
  t = await startTestApp({ maxConnections: 12 });
  p = await placeWithWorker(t, [
    ...LANDED_MODES.map((mode) => codeModel(pathOf(mode), mode)),
    ...["lost", "copies", "again"].map((path) => codeModel(path, "append")),
  ]);
}, 60_000);
afterAll(async () => {
  if (t) await settleModelJobs(t.kernel);
  await t?.stop();
});

/** A run under way, whose code is ended whatever the case comes to: the next one needs its place. */
async function withRun<T>(
  path: string,
  act: (run: { job: Taken; modelRunId: string }) => Promise<T>,
): Promise<T> {
  const run = await p.underWay(path);
  try {
    return await act(run);
  } finally {
    const now = await p.run(run.job.runId);
    if (!now.finished_at) {
      const error = { message: "The case is over." };
      await p.asWorker(`/runs/${run.job.runId}/fail`, {
        attempt: now.attempt,
        error,
        retry: false,
      });
    }
    await p.written(run.modelRunId);
  }
}

const mode = fc.constantFrom(...LANDED_MODES);
const someRows = fc
  .tuple(fc.integer({ min: 0, max: 9 }), fc.array(fc.nat(99), { maxLength: 9 }))
  .map(([from, amounts]) => amounts.map((amount, at) => ({ region: `r${from + at}`, amount })));

/**
 * What becomes of one request: it never comes, its answer is lost, it comes three times, it comes
 * late, or the control plane's own connection ends as it commits, and it answers with an error.
 */
const FAULTS = ["ok", "drop", "lose", "copies", "late", "cut"] as const;
type Fault = (typeof FAULTS)[number];
/** What happens to the first tries of each call, by the call's place: fewer than the worker makes. */
const network = fc.array(fc.array(fc.constantFrom(...FAULTS), { maxLength: 4 }), {
  minLength: 1,
  maxLength: 5,
});

/** #1241: a worker does not try the opening of a landing again, so its answer is not lost here. */
const spared = (path: string) => path.endsWith("/landing");

/** Whether the answer to the next commit is lost: see `cut`. */
let cutNext = false;
const cutting = () =>
  loseAnswers((one) => {
    if (!cutNext || !isCommit(one)) return false;
    cutNext = false;
    return true;
  });

function faulty(plan: Fault[][]): typeof fetch {
  const calls = new Map<string, Fault[]>();
  return async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (!calls.has(path)) calls.set(path, [...(plan[calls.size % plan.length] ?? [])]);
    const now = spared(path) ? "ok" : (calls.get(path)?.shift() ?? "ok");
    if (now === "drop") throw new Error("connection refused");
    if (now === "late") await new Promise((resolve) => setTimeout(resolve, 15));
    if (now === "cut") cutNext = true;
    const copies = Array.from({ length: now === "copies" ? 3 : 1 }, () => p.inProcess(input, init));
    const answers = await Promise.all(copies);
    if (now === "cut") cutNext = false;
    if (now === "lose") throw new Error("socket hang up");
    // Of copies, the worker gets the answer of the one that was taken.
    return answers.find((one) => one.ok) ?? (answers[0] as Response);
  };
}

describe("over a network that drops, repeats and delays requests, and loses answers", () => {
  test(
    "a worker's rows are written once",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          mode,
          someRows,
          fc.integer({ min: 1, max: 4 }),
          network,
          async (how, rows, chunkRows, plan) => {
            const before = await p.rowsOf(pathOf(how));
            await withRun(pathOf(how), async ({ job, modelRunId }) => {
              const options = { chunkRows, backoffMs: 1 };
              const restore = cutting();
              const said = await landRows(p.landing(job, faulty(plan)), rows, options).finally(
                restore,
              );
              expect(said).toEqual({
                chunks: Math.ceil(rows.length / chunkRows),
                rows: rows.length,
              });
              await p.asWorker(`/runs/${job.runId}/complete`, {
                attempt: job.attempt,
                output: said,
              });
              const run = await p.written(modelRunId);
              expect(run, JSON.stringify(run.error)).toMatchObject({
                status: "succeeded",
                rows_given: String(rows.length),
              });
            });
            expect(await p.rowsOf(pathOf(how))).toEqual(after(how, before, rows));
          },
        ),
        runs(11),
      );
    },
    PROPERTY_TIMEOUT,
  );

  test.skip("the opening too is tried again when its answer is lost (#1241)", async () => {
    await withRun("lost", async ({ job }) => {
      let sent = 0;
      const once: typeof fetch = async (input, init) => {
        const answer = await p.inProcess(input, init);
        sent += 1;
        if (sent === 1) throw new Error("socket hang up");
        return answer;
      };
      const rows = [{ region: "a", amount: 1 }];
      const said = await landRows(p.landing(job, once), rows, { backoffMs: 1 });
      expect(said).toEqual({ chunks: 1, rows: 1 });
    });
  });
});

test(
  "a chunk is taken once, in any order and with copies at the same moment, and so is a commit",
  async () => {
    await fc.assert(
      fc.asyncProperty(
        mode,
        fc.array(someRows, { minLength: 1, maxLength: 4 }),
        // How many copies of each chunk come, 3 at the least, and in which order all of them do.
        fc.infiniteStream(fc.nat(2 ** 20)),
        fc.integer({ min: 1, max: 4 }),
        async (how, given, dice, commits) => {
          // Each chunk's rows have regions of their own, so that no two share a merge's key.
          const chunks = given.map((rows, chunk) =>
            rows.map((row) => ({ ...row, region: `c${chunk}${row.region}` })),
          );
          const rows = chunks.flat();
          const roll = () => dice.next().value as number;
          const sends = chunks
            .flatMap((_, at) =>
              Array.from({ length: 3 + (roll() % 2) }, () => ({ at, by: roll() })),
            )
            .sort((a, b) => a.by - b.by);
          const before = await p.rowsOf(pathOf(how));
          await withRun(pathOf(how), async ({ job, modelRunId }) => {
            const transport = p.landing(job);
            const { session, columns } = await transport.open();
            const taken = chunks.map(() => 0);
            const send = async (at: number): Promise<void> => {
              const lines = (chunks[at] as Row[]).map(
                (row) => `${csvField(row.region, "text")},${csvField(row.amount, "bigint")}\n`,
              );
              const csv = gzipSync(`${csvHeader(columns)}${lines.join("")}`);
              const said = await transport.chunk(session, at + 1, csv, 1).catch((error) => {
                // Every connection for landing is copying: a worker waits, and sends again.
                if (error.status !== 429) throw error;
              });
              if (said) taken[at] = (taken[at] as number) + Number(said.taken);
              else return send(at);
            };
            // All at once, or a few at a time.
            const width = 1 + (roll() % sends.length);
            while (sends.length > 0) {
              await Promise.all(sends.splice(0, width).map(({ at }) => send(at)));
            }
            expect(taken).toEqual(chunks.map(() => 1));
            const totals = { chunks: chunks.length, rows: rows.length };
            const said = await Promise.allSettled(
              Array.from({ length: commits }, () => transport.commit(session, totals)),
            );
            expect(said.filter((one) => one.status === "fulfilled")).toHaveLength(1);
            await p.asWorker(`/runs/${job.runId}/complete`, { attempt: job.attempt, output: {} });
            const run = await p.written(modelRunId);
            expect(run, JSON.stringify(run.error)).toMatchObject({
              status: "succeeded",
              rows_given: String(rows.length),
            });
          });
          expect(await p.rowsOf(pathOf(how))).toEqual(after(how, before, rows));
        },
      ),
      runs(11),
    );
  },
  PROPERTY_TIMEOUT,
);

test.skip("copies of an opening at the same moment get one session that takes rows (#1240)", async () => {
  for (let round = 0; round < 10; round += 1) {
    await withRun("copies", async ({ job }) => {
      // Connections that are open already: as on an instance in use.
      await Promise.all(Array.from({ length: 12 }, () => sql`select pg_sleep(0.02)`.execute(t.db)));
      const transport = p.landing(job);
      const opened = await Promise.all([transport.open(), transport.open(), transport.open()]);
      const sessions = new Set(opened.map((one) => one.session));
      expect(sessions.size).toBe(1);
      const [session] = sessions as unknown as [string];
      await transport.commit(session, { chunks: 0, rows: 0 });
    });
  }
});

/** The worker of an attempt dies: it says nothing more, and its run goes to the next one. */
async function dies(job: Taken): Promise<Taken> {
  const run = await p.run(job.runId);
  await t.kernel.queue.fail(queueName(run.workspace_id), run.queue_job_id as string, {});
  await sql`update run set last_heartbeat_at = now() - interval '1 hour' where id = ${job.runId}`.execute(
    t.db,
  );
  await requeueLostRuns(t.kernel);
  const next = await p.claim();
  expect(next).toMatchObject({ runId: job.runId, attempt: job.attempt + 1 });
  return next as Taken;
}

test(
  "of a run whose worker died while it landed, only the next attempt's rows are written",
  async () => {
    await fc.assert(
      fc.asyncProperty(mode, someRows, someRows, fc.nat(4), async (how, first, second, sent) => {
        const before = await p.rowsOf(pathOf(how));
        await withRun(pathOf(how), async ({ job, modelRunId }) => {
          const lost = p.landing(job);
          const { session, columns } = await lost.open();
          const line = (row: Row) => `"${row.region}",${row.amount}\n`;
          for (const [at, row] of first.slice(0, sent).entries()) {
            const csv = gzipSync(`${csvHeader(columns)}${line(row)}`);
            await lost.chunk(session, at + 1, csv, at + 1);
          }
          const next = await dies(job);
          const said = await landRows(p.landing(next), second, { chunkRows: 3, backoffMs: 1 });
          // The first one was only slow: what it still sends is refused.
          const totals = {
            chunks: Math.min(sent, first.length),
            rows: Math.min(sent, first.length),
          };
          await expect(lost.commit(session, totals)).rejects.toThrow();
          await p.asWorker(`/runs/${next.runId}/complete`, { attempt: next.attempt, output: said });
          const run = await p.written(modelRunId);
          expect(run, JSON.stringify(run.error)).toMatchObject({ status: "succeeded" });
        });
        expect(await p.rowsOf(pathOf(how))).toEqual(after(how, before, second));
      }),
      runs(11),
    );
  },
  PROPERTY_TIMEOUT,
);

test.skip("a worker that dies after its commit has landed the run's rows: the next attempt adds none, and the run succeeds (#1238)", async () => {
  for (let round = 0; round < 8; round += 1) {
    const before = await p.rowsOf("again");
    await withRun("again", async ({ job, modelRunId }) => {
      await landRows(p.landing(job), [{ region: "first", amount: round }]);
      const next = await dies(job);
      await landRows(p.landing(next), [{ region: "second", amount: round }]).catch(() => undefined);
      await p.asWorker(`/runs/${next.runId}/complete`, { attempt: next.attempt, output: {} });
      const run = await p.written(modelRunId);
      expect(run, JSON.stringify(run.error)).toMatchObject({ status: "succeeded" });
    });
    expect(await p.rowsOf("again")).toHaveLength(before.length + 1);
  }
});
