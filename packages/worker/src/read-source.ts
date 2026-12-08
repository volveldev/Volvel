/**
 * A `read-source` task (decision 0024 §3): a read of a data source only workers reach, for a person
 * waiting on the control plane. Its `op` says which: `check` asks the source the smallest question
 * there is, for Test and the health check. The reads of rows (a page, one row, a count) come as
 * `op: "select"`, a statement the control plane compiled (#594).
 *
 * Loaded only by a task of this kind, as the reader is: it imports nothing of `@volvel/manifest`
 * (#611, `load.test.ts`).
 */
import type { ServedSource, SourceAllowance } from "./source.js";

/** What a check found: reached, with how long it took, or the source's own words. */
export interface SourceCheck {
  ok: boolean;
  problem?: string;
  latencyMs: number;
}

/** The ops this worker does. A control plane newer than it may ask for one it does not know. */
export const READ_OPS = ["check"] as const;

/** Reads the source as the task's `op` says. */
export async function readSource(
  request: Record<string, unknown>,
  source: ServedSource,
  options: { allowance?: SourceAllowance | undefined },
): Promise<SourceCheck> {
  const path = request.source;
  if (typeof path !== "string") throw new Error("The task names no data source.");
  const op = request.op;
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
