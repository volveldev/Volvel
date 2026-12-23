/**
 * What each choice of a Run ▾ will do, said before it is chosen (F13; #676, #673's check). The
 * pipeline's page, its model panel and the model editor's Run ▾ say a run the same way
 * (POLISH-002): from `POST …/models/run` with `check: true`, nothing started.
 */
import { counted, hm, listOf, roughlyCounted, utcDayWords } from "../kit/format.ts";

/** What a check says of each model of the run. */
export interface PlanModel {
  path: string;
  /** The pipeline it is in: its folder (#763). Not sent before 0.13. */
  pipeline?: string | undefined;
  paused: boolean;
  /** The pause that holds it: its own path, or a paused folder above it (#763). */
  heldBy?: string | null | undefined;
  /** Why the run leaves it out, for a reason other than a pause (#1340). */
  skips?: string | null | undefined;
  window: { by: string; from: string; to: string | null } | null;
  whole: boolean;
  running: { pipelineRunId: string; since: string } | null;
  last?: { written: number; given: number } | null | undefined;
  /** A full refresh of a model that adds rows: about how many rows its table has now. */
  rowsReplaced?: number | null | undefined;
}

/** `POST …/models/run` with `check: true`: `plan`. */
export interface RunPlan {
  /** The model runs it makes, without the models that it skips. */
  modelRuns: number;
  models: PlanModel[];
  /** The pipelines its models are in and those above them, with their titles (#763). */
  pipelines?: { path: string; title: string | null; parent: string | null }[] | undefined;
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
  if (model.paused) {
    // A pause of a pipeline holds its sub-pipelines (decision 0031 §7): say which holds it.
    return model.heldBy && model.heldBy !== model.path
      ? `Paused with ${model.heldBy}, so a run skips it`
      : "Paused, so a run skips it";
  }
  if (model.skips) return `Not run. ${model.skips.replace(/\.$/, "")}`;
  if (model.whole || !model.window) return `Rewrites its whole table${aboutRows(model)}`;
  const day = utcDayWords(model.window.from, now);
  return day
    ? `Rewrites ${day} to now${aboutRows(model)}`
    : `Rewrites rows from ${model.window.by} ${model.window.from} on${aboutRows(model)}`;
}

/** The name of a model in the line: its path, or "this one" for the model the menu is for. */
const nameOf = (path: string, self: string | undefined) => (path === self ? "this one" : path);

/**
 * "2 models, vetbase/visits first" for a run of a whole pipeline; "7 models with 2 sub-pipelines,
 * revenue/daily first" when it runs its sub-pipelines too (#763).
 */
export function pipelineRunWords(plan: RunPlan, path?: string): string {
  const models = plan.models;
  if (models.length === 0) return "It has no deployed model to run";
  const paused = models.filter((one) => one.paused).length;
  const first = models.find((one) => !one.paused) ?? models[0];
  const subs = new Set(
    models
      .map((one) => one.pipeline)
      .filter((one): one is string => path !== undefined && Boolean(one?.startsWith(`${path}/`))),
  ).size;
  return [
    models.length === 1
      ? (first?.path ?? "1 model")
      : `${counted(models.length, "model")}${subs > 0 ? ` with ${counted(subs, "sub-pipeline")}` : ""}, ${first?.path} first`,
    paused === 0 ? null : `${paused} paused and skipped`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The other models of a plan that run, and " · 1 skipped" for those that a run leaves out. */
function othersOf(plan: RunPlan, self: string): { running: string[]; skipped: string } {
  const others = plan.models.filter((one) => one.path !== self);
  const running = others.filter((one) => !one.paused && !one.skips).map((one) => one.path);
  const n = others.length - running.length;
  return { running, skipped: n > 0 ? ` · ${n} skipped` : "" };
}

/** "vetbase/visits first, then this one" for a run of what a model reads, then it. */
export function upstreamWords(plan: RunPlan, self: string): string {
  const { running, skipped } = othersOf(plan, self);
  if (running.length > 0) return `${listOf(running)} first, then ${nameOf(self, self)}${skipped}`;
  return skipped ? `Only this one${skipped}` : "It reads no other model, so it runs alone";
}

/** "This one, then revenue/daily_by_clinic" for a run of a model and what reads it. */
export function downstreamWords(plan: RunPlan, self: string): string {
  const { running, skipped } = othersOf(plan, self);
  if (running.length > 0) return `This one, then ${listOf(running)}${skipped}`;
  return skipped ? `Only this one${skipped}` : "No model reads it, so it runs alone";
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
