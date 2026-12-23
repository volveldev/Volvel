import { createElement } from "react";
import { api } from "../api.ts";
import { ask, notify } from "../ask.tsx";
import { curlFor } from "../kit/copy.tsx";
import { type PipelineRunDetail, retriedModels } from "../pipelines/runs.ts";
import { ModelsAgain } from "./ModelsAgain.tsx";

/**
 * Running a run again, from wherever it is offered: the run page and the
 * runs list's row menu. Each asks first, saying what runs again and on which
 * version, then hands the new run's ID to `started`. A refusal is said once.
 * Phase 15: every command that changes something asks first, as its button does.
 */

/** Which version a run is run again on: the one it ran, or the one deployed now. */
export type Version = "original" | "active";

/** A flow run can also be retried on any version of the workspace, named by its bundle. */
export type FlowVersion = Version | { bundleId: string; version: number };

/** What the retry routes are told: the word for the run's own or the active version, or the bundle. */
const versionBody = (bundle: FlowVersion) =>
  typeof bundle === "string" ? { bundle } : { bundleId: bundle.bundleId };

export interface RetryPlan {
  /** The flow's path in the version the retry runs on. */
  flow: string;
  bundleVersion: number;
  changed: string[];
  /** Kept steps with a large value whose file is gone. A server of before 0.15.0 does not say it. */
  missing?: string[];
  kept: string[];
  again: string[];
  /** `decided` says who and how, in the words every list of decisions uses: "Ana decided via AI assistant". */
  approvalsKept: { node: string; decidedBy: string | null; decided: string }[];
}

interface Again {
  root: string;
  /** The run being run again. */
  id: string;
  started: (id: string) => void;
}

/** Said when what runs again was moved or renamed after the run: the title has its path now. */
const wasAt = (ran: string, now: string) => (ran === now ? "" : ` It was ${ran} when it ran.`);

/** A script run, again with the same input. */
export async function scriptAgain(
  run: Again & {
    script: string;
    /** The script's path now, which the version deployed now has. */
    scriptNow?: string | undefined;
    bundleVersion: number;
  },
  bundle: Version,
): Promise<void> {
  const script = bundle === "active" ? (run.scriptNow ?? run.script) : run.script;
  const sure = await ask.confirm({
    title: `Run ${script} again?`,
    text:
      bundle === "original"
        ? `With the same input, on version ${run.bundleVersion}, the one it ran.`
        : `With the same input, on the version deployed now.${wasAt(run.script, script)}`,
    action: "Run again",
  });
  if (!sure) return;
  await api
    .post<{ id: string }>(`${run.root}/runs/${run.id}/rerun`, { bundle })
    .then((one) => run.started(one.id), notify.error);
}

/** What a retry on a version does, from the server. A version it cannot run on is said, and gives nothing. */
async function planOf(run: Again, bundle: FlowVersion): Promise<RetryPlan | undefined> {
  try {
    const named = typeof bundle === "string" ? bundle : bundle.bundleId;
    return await api.get(`${run.root}/flow-runs/${run.id}/retry-plan?bundle=${named}`);
  } catch (caught) {
    notify.error(caught);
    return undefined;
  }
}

/** A flow run, from its failed step: what runs again and what is kept are said first. */
export async function flowFromFailed(
  run: Again & { flow: string },
  bundle: FlowVersion = "original",
): Promise<void> {
  const plan = await planOf(run, bundle);
  if (!plan) return;
  const missing = plan.missing ?? [];
  const approvals = plan.approvalsKept
    .map((one) => `${one.node}${one.decidedBy ? ` (${one.decided})` : ""}`)
    .join(", ");
  const sure = await ask.confirm({
    title: `Retry ${plan.flow} from the failed step?`,
    text:
      `Runs again: ${plan.again.join(", ") || "nothing"}. ` +
      `Kept as it was: ${plan.kept.join(", ") || "nothing"}. ` +
      (approvals ? `Approvals kept, not asked again: ${approvals}. ` : "") +
      `On version ${plan.bundleVersion}${bundle === "active" ? ", the one deployed now" : ""}, with the same input.${wasAt(run.flow, plan.flow)}` +
      (plan.changed.length > 0
        ? ` That version draws ${plan.changed.join(", ")} differently, so this retry would be refused: retry from the start instead.`
        : "") +
      (missing.length > 0
        ? ` The file storage does not have the large values of ${missing.join(", ")} any more, so this retry would be refused: retry from the start instead.`
        : ""),
    action: "Retry",
  });
  if (!sure) return;
  await api
    .post<{ id: string }>(`${run.root}/flow-runs/${run.id}/retry`, {
      from: "failed",
      ...(bundle === "active" || typeof bundle !== "string" ? versionBody(bundle) : {}),
    })
    .then((one) => run.started(one.id), notify.error);
}

/** A flow run, every step again from the start. */
export async function flowFromStart(
  run: Again & { flow: string; bundleVersion: number },
  bundle: FlowVersion,
): Promise<void> {
  // In the version it ran, the flow is where it was. Another version may have it elsewhere.
  const plan = bundle === "original" ? { flow: run.flow } : await planOf(run, bundle);
  if (!plan) return;
  const where =
    bundle === "active"
      ? "the version deployed now"
      : `version ${typeof bundle === "string" ? run.bundleVersion : bundle.version}`;
  const sure = await ask.confirm({
    title: `Run ${plan.flow} again from the start?`,
    text: `Every step runs again, with the same input, on ${where}.${wasAt(run.flow, plan.flow)}`,
    action: "Run again",
  });
  if (!sure) return;
  await api
    .post<{ id: string }>(`${run.root}/flow-runs/${run.id}/retry`, {
      from: "start",
      ...versionBody(bundle),
    })
    .then((one) => run.started(one.id), notify.error);
}

/**
 * What a pipeline run's retry runs again (#406): with nothing chosen, the same request; `only:
 * "failed"`, its models that failed, failed their tests, were blocked or canceled; `model`, one
 * model of the run, with `downstream` what reads it in the run. Nothing is kept from the run:
 * each model reads its inputs again, on what is deployed now.
 */
export interface PipelineRetry {
  only?: "failed";
  model?: string;
  downstream?: boolean;
  /** With `model`: one slice of a backfill, by its place in the range. */
  slice?: number;
}

/** A pipeline run, again: what runs is said first when it is known, then it is started. */
export async function pipelineAgain(
  run: Again & {
    /** The model the run was asked for: the title names it. */
    target: string;
    /**
     * The models the retry runs, in order, when the caller knows them. A retry of what failed
     * without them finds them while it asks.
     */
    models?: string[] | undefined;
    /** It was a full refresh, and so is the run again. Asked for where the caller does not know. */
    fullRefresh?: boolean | undefined;
    /** What the title names in place of the model: a slice of a backfill says its days. */
    name?: string | undefined;
  },
  choice: PipelineRetry = {},
): Promise<void> {
  const title = choice.only
    ? "Retry what failed?"
    : choice.model
      ? choice.downstream
        ? `Retry ${run.name ?? choice.model} and what reads it?`
        : `Retry ${run.name ?? choice.model}?`
      : `Run ${run.target} again?`;
  // Not known when the run cannot be read: the question opens all the same, and says "if".
  const full =
    run.fullRefresh ??
    (await api.get<PipelineRunDetail>(`${run.root}/pipeline-runs/${run.id}`).then(
      (one) => one.pipelineRun.fullRefresh === true,
      () => undefined,
    ));
  const deletes =
    full === false
      ? ""
      : `${full ? " It was a full refresh, so this run" : " If it was a full refresh, this run"} replaces each table whole. In the table of a model that adds rows, the rows that its SELECT no longer gives are deleted, and you cannot get them back.`;
  const after = `Each model reads its inputs again, on what is deployed now.${deletes}`;
  // A retry of what failed, asked from where the run's models are not loaded (the runs list's row
  // menu), finds them while it asks: every place names the same models.
  const find = () =>
    api
      .get<PipelineRunDetail>(`${run.root}/pipeline-runs/${run.id}`)
      .then((one) => retriedModels(one.modelRuns));
  const which =
    run.models && run.models.length > 0
      ? `Runs again: ${run.models.join(", ")}. `
      : choice.model || choice.only
        ? ""
        : "The same request runs again. ";
  const sure = await ask.confirm({
    title,
    text:
      choice.only && run.models === undefined
        ? createElement(ModelsAgain, { load: find, after })
        : `${which}${after}`,
    action: choice.only || choice.model ? "Retry" : "Run again",
    danger: full !== false,
  });
  if (!sure) return;
  await api
    .post<{ pipelineRun: { id: string } }>(`${run.root}/pipeline-runs/${run.id}/retry`, choice)
    .then((one) => run.started(one.pipelineRun.id), notify.error);
}

/** A run of a trigger source: it has no script page, and it is not run again by hand. */
export const isSourceRun = (trigger: RunTrigger) => trigger.relay != null;

/** What started a run, as the API's run schema says: a trigger source's run names its source. */
export interface RunTrigger {
  type?: string;
  relay?: { resourceId: string; node: string; mode: "webhook" | "poll" } | null;
  [detail: string]: unknown;
}

/** Where a trigger source is read and changed. */
export const sourceLink = (link: string, path: string) =>
  `${link}/extensions/trigger_source/edit/${path}`;

/**
 * What a command line should send to run a run again: the server's own copy of its input. The
 * input shown here is masked, and may be a pointer to a stored one, so it is never pasted.
 */
export const scriptAgainCurl = (root: string, id: string) =>
  curlFor("POST", `${root}/runs/${id}/rerun`, { bundle: "original" });
export const flowAgainCurl = (root: string, id: string) =>
  curlFor("POST", `${root}/flow-runs/${id}/retry`, { from: "start" });
export const pipelineAgainCurl = (root: string, id: string) =>
  curlFor("POST", `${root}/pipeline-runs/${id}/retry`, {});
