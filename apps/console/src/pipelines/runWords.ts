/**
 * What each choice of a Run ▾ will do, said before it is chosen (F13; #676, #673's check). The
 * pipeline's page, its model panel and the model editor's Run ▾ say a run the same way
 * (POLISH-002): from `POST …/models/run` with `check: true`, nothing started.
 */
import { counted, hm, listOf, roughlyCounted, utcDayWords } from "../kit/format.ts";

/** What a check says of each model of the run. */
export interface PlanModel {
  path: string;
  paused: boolean;
  window: { by: string; from: string; to: string | null } | null;
  whole: boolean;
  running: { pipelineRunId: string; since: string } | null;
  last?: { written: number; given: number } | null | undefined;
}

/** `POST …/models/run` with `check: true`: `plan`. */
export interface RunPlan {
  models: PlanModel[];
  running?: boolean | undefined;
  runningRun?: { id: string; since: string } | null | undefined;
}

/** "about 40 rows", from the model's last comparable run: a guide, never a promise. */
const aboutRows = (model: PlanModel): string =>
  model.last ? `, ${roughlyCounted(model.last.written, "row").replace(/^(\d)/, "about $1")}` : "";

/**
 * What a run of one model now rewrites: "Rewrites Dec 6 to now, about 40 rows", "Rewrites rows
 * from visit_no 1200 on", or "Rewrites its whole table, about 2,304 rows".
 */
export function rewritesWords(model: PlanModel, now = new Date()): string {
  if (model.paused) return "Paused, so a run skips it";
  if (model.whole || !model.window) return `Rewrites its whole table${aboutRows(model)}`;
  const day = utcDayWords(model.window.from, now);
  return day
    ? `Rewrites ${day} to now${aboutRows(model)}`
    : `Rewrites rows from ${model.window.by} ${model.window.from} on${aboutRows(model)}`;
}

/** The name of a model in the line: its path, or "this one" for the model the menu is for. */
const nameOf = (path: string, self: string | undefined) => (path === self ? "this one" : path);

/** "2 models, vetbase/visits first" for a run of a whole pipeline. */
export function pipelineRunWords(plan: RunPlan): string {
  const models = plan.models;
  if (models.length === 0) return "It has no deployed model to run";
  const paused = models.filter((one) => one.paused).length;
  const first = models.find((one) => !one.paused) ?? models[0];
  return [
    models.length === 1
      ? (first?.path ?? "1 model")
      : `${counted(models.length, "model")}, ${first?.path} first`,
    paused === 0 ? null : `${paused} paused and skipped`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "vetbase/visits first, then this one" for a run of what a model reads, then it. */
export function upstreamWords(plan: RunPlan, self: string): string {
  const before = plan.models.filter((one) => one.path !== self);
  if (before.length === 0) return "It reads no other model, so it runs alone";
  return `${listOf(before.map((one) => one.path))} first, then ${nameOf(self, self)}`;
}

/** "This one, then revenue/daily_by_clinic" for a run of a model and what reads it. */
export function downstreamWords(plan: RunPlan, self: string): string {
  const after = plan.models.filter((one) => one.path !== self);
  if (after.length === 0) return "No model reads it, so it runs alone";
  return `This one, then ${listOf(after.map((one) => one.path))}`;
}

/** "Running since 02:00": a run going now, which a new start would wait for (decision 9). */
export function runningWords(plan: RunPlan, self?: string): string | undefined {
  const going = self
    ? plan.models.find((one) => one.path === self)?.running
    : plan.runningRun
      ? { pipelineRunId: plan.runningRun.id, since: plan.runningRun.since }
      : undefined;
  return going ? `Running since ${hm(going.since)}` : undefined;
}

/** The run going now that a choice opens, by its pipeline run's ID. */
export function runningRunOf(plan: RunPlan, self?: string): string | undefined {
  if (self) return plan.models.find((one) => one.path === self)?.running?.pipelineRunId;
  return plan.runningRun?.id;
}
