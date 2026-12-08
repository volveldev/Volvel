/**
 * A `read-source` task (decision 0024 §3): a read of a data source only workers reach, for a person
 * waiting on the control plane. Its `op` says which: `check` asks the source the smallest question
 * there is, for Test and the health check. `select` runs one statement the control plane compiled
 * in the source's dialect (a page, one row, a count), read-only, and answers its rows as text: a
 * script's `uses.sources` read (#595) and a person's (#594). The worker never compiles a filter.
 *
 * Loaded only by a task of this kind, as the reader is: it imports nothing of `@volvel/manifest`
 * (#611, `load.test.ts`).
 */
import type { SelectAnswer, ServedSource, SourceAllowance } from "./source.js";

/** What a check found: reached, with how long it took, or the source's own words. */
export interface SourceCheck {
  ok: boolean;
  problem?: string;
  latencyMs: number;
}

/** The ops this worker does. A control plane newer than it may ask for one it does not know. */
export const READ_OPS = ["check", "select"] as const;

/**
 * The most one answer holds, whatever is asked (decision 0024 §3): 200 rows, and the one past them
 * that says there are more; and its bytes as JSON, under a task result's 256 KB.
 */
export const SELECT_ROWS_MOST = 201;
export const SELECT_BYTES_MOST = 240 * 1024;
/** The longest value an answer gives whole: past it, it is cut, and the cut said (#594). */
export const SELECT_VALUE_MOST = 16 * 1024;

/** A number asked for, within 1 and `most`. */
const within = (asked: unknown, most: number) => {
  const value = Number(asked);
  return Number.isFinite(value) ? Math.min(Math.max(Math.floor(value), 1), most) : most;
};

/** Reads the source as the task's `op` says. */
export async function readSource(
  request: Record<string, unknown>,
  source: ServedSource,
  options: { allowance?: SourceAllowance | undefined },
): Promise<SourceCheck | SelectAnswer> {
  const path = request.source;
  if (typeof path !== "string") throw new Error("The task names no data source.");
  const op = request.op;
  if (op === "select") return select(path, request, source, options);
  if (op !== "check") {
    throw new Error(
      `This worker does not do the read "${String(op)}" of a data source. Run a worker of the same release as the control plane.`,
    );
  }
  const { openSourceReader } = await import("./source.js");
  const started = performance.now();
  const latency = () => Math.round(performance.now() - started);
  try {
    const reader = openSourceReader(path, source, { allowance: options.allowance });
    try {
      // Connects, signs in and reads the catalog once: the reader every connector has, so a check
      // says what an extract would meet.
      await reader.list({ most: 1 });
    } finally {
      await reader.close().catch(() => {});
    }
    return { ok: true, latencyMs: latency() };
  } catch (error) {
    // In the source's words (`sourceProblem`), as a check from the control plane says them.
    return {
      ok: false,
      problem: ((error as Error).message ?? String(error)).slice(0, 500),
      latencyMs: latency(),
    };
  }
}

/**
 * Runs the statement the task carries, read-only, and answers its rows as text. A failure is the
 * source's words (`sourceProblem`, `sourceChanged`), and fails the task: there are no rows to give.
 */
async function select(
  path: string,
  request: Record<string, unknown>,
  source: ServedSource,
  options: { allowance?: SourceAllowance | undefined },
): Promise<SelectAnswer> {
  const { sql, parameters, table } = request;
  if (typeof sql !== "string" || !Array.isArray(parameters) || typeof table !== "string") {
    throw new Error("The task's read has no statement.");
  }
  const { openSourceReader } = await import("./source.js");
  const reader = openSourceReader(path, source, { allowance: options.allowance });
  try {
    return await reader.select(
      { sql, parameters, table },
      {
        rows: within(request.rows, SELECT_ROWS_MOST),
        bytes: within(request.bytes, SELECT_BYTES_MOST),
        value: within(request.value, SELECT_VALUE_MOST),
      },
    );
  } finally {
    await reader.close().catch(() => {});
  }
}
