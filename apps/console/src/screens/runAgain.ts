import { api } from "../api.ts";
import { ask, notify } from "../ask.tsx";
import { curlFor } from "../kit/copy.tsx";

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
  bundleVersion: number;
  changed: string[];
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

/** A script run, again with the same input. */
export async function scriptAgain(
  run: Again & { script: string; bundleVersion: number },
  bundle: Version,
): Promise<void> {
  const sure = await ask.confirm({
    title: `Run ${run.script} again?`,
    text:
      bundle === "original"
        ? `With the same input, on version ${run.bundleVersion}, the one it ran.`
        : "With the same input, on the version deployed now.",
    action: "Run again",
  });
  if (!sure) return;
  await api
    .post<{ id: string }>(`${run.root}/runs/${run.id}/rerun`, { bundle })
    .then((one) => run.started(one.id), notify.error);
}

/** A flow run, from its failed step: what runs again and what is kept are said first. */
export async function flowFromFailed(run: Again, bundle: FlowVersion = "original"): Promise<void> {
  let plan: RetryPlan;
  try {
    const named = typeof bundle === "string" ? bundle : bundle.bundleId;
    plan = await api.get(`${run.root}/flow-runs/${run.id}/retry-plan?bundle=${named}`);
  } catch (caught) {
    notify.error(caught);
    return;
  }
  const approvals = plan.approvalsKept
    .map((one) => `${one.node}${one.decidedBy ? ` (${one.decided})` : ""}`)
    .join(", ");
  const sure = await ask.confirm({
    title: "Retry from the failed step?",
    text:
      `Runs again: ${plan.again.join(", ") || "nothing"}. ` +
      `Kept as it was: ${plan.kept.join(", ") || "nothing"}. ` +
      (approvals ? `Approvals kept, not asked again: ${approvals}. ` : "") +
      `On version ${plan.bundleVersion}${bundle === "active" ? ", the one deployed now" : ""}, with the same input.` +
      (plan.changed.length > 0
        ? ` That version draws ${plan.changed.join(", ")} differently, so this retry would be refused: retry from the start instead.`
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
  const sure = await ask.confirm({
    title: `Run ${run.flow} again from the start?`,
    text:
      bundle === "original"
        ? `Every step runs again, with the same input, on version ${run.bundleVersion}.`
        : typeof bundle !== "string"
          ? `Every step runs again, with the same input, on version ${bundle.version}.`
          : "Every step runs again, with the same input, on the version deployed now.",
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
