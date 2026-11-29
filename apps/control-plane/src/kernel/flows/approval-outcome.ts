import type { ApprovalOutcome } from "@volvel/manifest";

/**
 * What an approval step ended as, read from its row. The one rule every reader uses (POLISH-013):
 * an approval is approved when it left by `approved`, and refused or timed out when it left by
 * either of the others, whether the flow routed that outcome (the step `succeeded`) or had no
 * edge for it (the engine made the step `failed`, and left its outcome in place).
 *
 * Before 0.8 a refusal was a step that `failed` and a timeout one that `failed` with nobody
 * having decided. The upgrade of a database writes `output_name` for those, so a row with none is
 * a step that has not ended, or one that failed for another reason (a `detail` that could not be
 * worked out).
 */
export function approvalOutcomeOf(step: {
  status: string;
  output_name: string | null;
}): ApprovalOutcome | undefined {
  if (step.status !== "succeeded" && step.status !== "failed") return undefined;
  const name = step.output_name;
  return name === "approved" || name === "refused" || name === "timed_out" ? name : undefined;
}

/** Whether a decided approval was approved. A step with no outcome is not. */
export function isApproved(step: { status: string; output_name: string | null }): boolean {
  return approvalOutcomeOf(step) === "approved";
}

/**
 * Whether a failed step failed because its outcome had no edge, and not for real. It takes no
 * `error` edge: that path is for a real failure.
 */
export function isUnroutedOutcome(step: { status: string; output_name: string | null }): boolean {
  const outcome = approvalOutcomeOf(step);
  return step.status === "failed" && (outcome === "refused" || outcome === "timed_out");
}
