import type { Selectable } from "@volvel/db";
import { type FlowRunTable, type PipelineRunTable, type RunTable, sql } from "@volvel/db";
import type { Kernel } from "../kernel.js";
import { alertPipelineFailure, NOT_SETTLED } from "./alerts.js";
import { PREVIEW_TRIGGER, tellFailed } from "./runs.js";

/**
 * A failure is told of just after its end is committed, from memory. A replica that stopped
 * between the two told nobody (#1162). What it left says so: a failed run whose `alert` is empty,
 * or was begun and has no outcome.
 */

/** The replica that ended the run has this long to tell of it. */
const WAIT_MS = 2 * 60_000;
/** An older failure is left: what a worker posts is not kept waiting for longer than this either. */
const OWED_FOR_MS = 60 * 60_000;
/** Failures told of in one pass, for each table. */
const AT_ONCE = 100;
/** A pipeline run is looked for among those made in this time: its table is not indexed by its end. */
const PIPELINE_MADE_MS = 7 * 24 * 3_600_000;

/** The lowest ID a row made at a time can have: the first 48 bits of an ID are its milliseconds. */
const idFrom = (at: number) => {
  const hex = at.toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`;
};

/**
 * The background step `owed alerts`. Every replica runs it, and the one that ended the run may only
 * be slow: each part of telling is done once, whoever does it (`publishPlatformEvent`, `alert`).
 */
export async function tellOwedFailures(kernel: Kernel, now = new Date()): Promise<number> {
  const ended = sql`status = 'failed' and finished_at > ${new Date(now.getTime() - OWED_FOR_MS)}
    and finished_at < ${new Date(now.getTime() - WAIT_MS)} and ${NOT_SETTLED}`;
  // By tenant, as the indexes that retention uses are.
  const runs = await sql<Selectable<RunTable>>`
    select r.* from tenant t cross join lateral (
      select * from run where tenant_id = t.id and flow_run_id is null and ${ended}
        and model_run_id is null and trigger_type not in ('alert', ${PREVIEW_TRIGGER})
    ) r order by r.finished_at limit ${AT_ONCE}
  `.execute(kernel.db);
  const flowRuns = await sql<Selectable<FlowRunTable>>`
    select r.* from tenant t cross join lateral (
      select * from flow_run where tenant_id = t.id and parent_flow_run_id is null and ${ended}
    ) r order by r.finished_at limit ${AT_ONCE}
  `.execute(kernel.db);
  const pipelineRuns = await sql<Selectable<PipelineRunTable>>`
    select * from pipeline_run where id > ${idFrom(now.getTime() - PIPELINE_MADE_MS)} and ${ended}
    order by finished_at limit ${AT_ONCE}
  `.execute(kernel.db);

  const { afterFlowRun } = await import("../flows/engine.js");
  const owed: [string, () => Promise<void>][] = [
    ...runs.rows.map((run): [string, () => Promise<void>] => [
      run.id,
      () => tellFailed(kernel, run, run.error ?? { message: "The run failed." }),
    ]),
    ...flowRuns.rows.map((flowRun): [string, () => Promise<void>] => [
      flowRun.id,
      () => afterFlowRun(kernel, { flowRun, status: "failed", error: flowRun.error ?? undefined }),
    ]),
    ...pipelineRuns.rows.map((run): [string, () => Promise<void>] => [
      run.id,
      () => alertPipelineFailure(kernel, run),
    ]),
  ];
  for (const [id, tell] of owed) {
    await tell().catch((error) =>
      kernel.log.error(
        { err: error, run: id },
        "a failure could not be told of; it is tried again",
      ),
    );
  }
  return owed.length;
}
