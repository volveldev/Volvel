import type { FlowNode } from "./flow.js";
import type { ManifestIssue } from "./registry.js";

/**
 * A step's Options: how hard a script step, or each item of a For each that runs a script, tries.
 * Left out, the script's own retries and time limit hold. The bounds are a script's own (`kinds.ts`).
 */

/** The most times a step's failed run is tried again. */
export const STEP_MAX_RETRIES = 10;
/** The longest a step's run may take, in seconds: an hour. */
export const STEP_MAX_TIMEOUT_SECONDS = 3600;
/** The longest wait before a step's run is tried again, in seconds. */
export const STEP_MAX_RETRY_DELAY_SECONDS = 3600;

/** How often a step's failed run is tried again. What is left out is the script's own. */
export interface StepRetries {
  /** How many more times a failed run is tried. 0 tries it once. */
  limit: number;
  /** How long to wait before a try, in seconds. */
  delaySeconds?: number;
  /** Whether the wait doubles with each try. */
  backoff?: boolean;
}

/** The retries and time limit a run is queued with. */
export interface RunLimits {
  retries: { limit: number; delaySeconds: number; backoff: boolean };
  timeoutSeconds: number;
}

/** Where each of a run's limits came from: set on the step, or the script's own. */
export type LimitFrom = "step" | "script";

/** A run's limits and where each came from, as a step's run records them. */
export interface RunLimitsRecord {
  retries: number;
  delaySeconds: number;
  backoff: boolean;
  timeoutSeconds: number;
  retriesFrom: LimitFrom;
  timeoutFrom: LimitFrom;
}

/** The options a step sets: its `retries` and `timeoutSeconds`, when it is a step that has them. */
export function stepOptionsOf(node: FlowNode | undefined): {
  retries?: StepRetries;
  timeoutSeconds?: number;
} {
  if (!node || (node.type !== "script" && node.type !== "foreach")) return {};
  return {
    ...(node.retries !== undefined ? { retries: node.retries } : {}),
    ...(node.timeoutSeconds !== undefined ? { timeoutSeconds: node.timeoutSeconds } : {}),
  };
}

/**
 * The limits a step's run is queued with: the step's where it sets them, the script's where it
 * does not. A step's `retries` replaces the script's count, and its delay and backoff where it says them.
 */
export function stepLimits(
  step: { retries?: StepRetries | undefined; timeoutSeconds?: number | undefined },
  script: RunLimits,
): RunLimitsRecord {
  const retries = step.retries
    ? {
        limit: step.retries.limit,
        delaySeconds: step.retries.delaySeconds ?? script.retries.delaySeconds,
        backoff: step.retries.backoff ?? script.retries.backoff,
      }
    : script.retries;
  return {
    retries: retries.limit,
    delaySeconds: retries.delaySeconds,
    backoff: retries.backoff,
    timeoutSeconds: step.timeoutSeconds ?? script.timeoutSeconds,
    retriesFrom: step.retries ? "step" : "script",
    timeoutFrom: step.timeoutSeconds !== undefined ? "step" : "script",
  };
}

const whole = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value);

/**
 * What is wrong with a step's options, each with its path: a count or a time past its bound, or
 * options on a For each that runs a flow, which has no script run to give them to.
 */
export function stepOptionsIssues(node: FlowNode, at: string): ManifestIssue[] {
  if (node.type !== "script" && node.type !== "foreach") return [];
  const issues: ManifestIssue[] = [];
  const { retries, timeoutSeconds } = node;
  if (retries !== undefined) {
    const limit = retries.limit as unknown;
    if (!whole(limit) || limit < 0 || limit > STEP_MAX_RETRIES) {
      issues.push({
        path: `${at}/retries/limit`,
        message: `retries is ${String(limit)}: a step's run is tried again at most ${STEP_MAX_RETRIES} times, from 0`,
      });
    }
    const delay = retries.delaySeconds as unknown;
    if (
      delay !== undefined &&
      (!whole(delay) || delay < 0 || delay > STEP_MAX_RETRY_DELAY_SECONDS)
    ) {
      issues.push({
        path: `${at}/retries/delaySeconds`,
        message: `the wait before a retry is ${String(delay)} seconds: it is from 0 to ${STEP_MAX_RETRY_DELAY_SECONDS}`,
      });
    }
  }
  if (
    timeoutSeconds !== undefined &&
    (!whole(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > STEP_MAX_TIMEOUT_SECONDS)
  ) {
    issues.push({
      path: `${at}/timeoutSeconds`,
      message: `the time limit is ${String(timeoutSeconds)} seconds: it is from 1 to ${STEP_MAX_TIMEOUT_SECONDS} (an hour)`,
    });
  }
  if (
    node.type === "foreach" &&
    node.script === undefined &&
    (retries !== undefined || timeoutSeconds !== undefined)
  ) {
    issues.push({
      path: `${at}/${retries !== undefined ? "retries" : "timeoutSeconds"}`,
      message:
        "retries and a time limit are for a script's run, and this For each runs a flow: set them on the steps of that flow",
    });
  }
  return issues;
}

/** Whether a flow's body sets a step's retries or time limit, which only bundle format 6 carries. */
export function setsStepOptions(body: { nodes?: Record<string, unknown> | null }): boolean {
  return Object.values(body.nodes ?? {}).some((node) => {
    const one = node as { type?: string; retries?: unknown; timeoutSeconds?: unknown } | null;
    return (
      (one?.type === "script" || one?.type === "foreach") &&
      (one.retries !== undefined || one.timeoutSeconds !== undefined)
    );
  });
}
