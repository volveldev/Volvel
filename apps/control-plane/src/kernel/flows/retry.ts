import type { FlowBody } from "@volvel/manifest";
import { approvalOutcomeOf } from "./approval-outcome.js";

/** A step of the flow run that ended, as much of it as a retry decides by. */
export interface RanStep {
  node_id: string;
  item_key: string;
  status: string;
  handled: boolean;
  /** Needed to tell an approval that was refused from one that was approved. */
  output_name: string | null;
}

export interface RetryPlan {
  /** The start it goes from, by its name in the version it runs on. Undefined where it is gone. */
  start: string | undefined;
  /** The nodes whose steps are copied, without the start: it is always as it was. */
  kept: string[];
  /** The nodes of the version it runs on that run again, or for the first time. */
  again: string[];
  /** Kept nodes that this version draws differently, or has not. The retry is refused. */
  changed: string[];
}

/**
 * What a retry of a finished flow run keeps, and what it runs again. This is the only place that
 * decides it: the question before a retry shows this plan, and the retry copies its `kept`.
 *
 * What was done is read from the version that ran, not from the one the retry runs on: only the
 * first says what came before a step. A step has no name but its own, so one that was renamed is a
 * new step. A new step was not run, and neither was what comes after it. A kept step must have the
 * same definition and the same edges into it in the new version. If not, it is in `changed`.
 *
 * A start is known by its key, so one that was renamed is still the same start.
 *
 * `testFrom` is a step of the new version that runs again with everything after it, also where it
 * was done.
 */
export function retryPlan({
  ranOn,
  runsOn,
  steps,
  triggerNode,
  testFrom,
}: {
  ranOn: FlowBody;
  runsOn: FlowBody;
  steps: RanStep[];
  triggerNode: string;
  testFrom?: string;
}): RetryPlan {
  const done = keptNodes(ranOn, runsOn, steps, triggerNode);
  if (testFrom !== undefined) for (const node of downstreamOf(runsOn, testFrom)) done.delete(node);
  // Its name can be the name of a step in the new version.
  done.delete(triggerNode);
  const start = startIn(runsOn, ranOn, triggerNode);
  const work = (body: FlowBody) =>
    Object.keys(body.nodes).filter((node) => body.nodes[node]?.type !== "trigger");
  /** A step as a version has it, with the start by one name in both. */
  const drawn = (body: FlowBody, node: string, startsAt: string | undefined) =>
    stableJson([
      body.nodes[node] ?? null,
      body.edges
        .filter((edge) => edge.to === node)
        .map((edge) => (edge.from === startsAt ? { ...edge, from: { start: true } } : edge)),
    ]);
  const kept = work(ranOn).filter((node) => done.has(node));
  return {
    start,
    kept,
    again: work(runsOn).filter((node) => !done.has(node)),
    changed: kept.filter((node) => drawn(ranOn, node, triggerNode) !== drawn(runsOn, node, start)),
  };
}

/**
 * The start of a flow run in the version its retry runs on: the one with the same key. A start
 * without a key goes by its step's name. So where one version gives it a key and the other does
 * not, it is found by that name.
 * In the version that ran, it is the step it was, whatever that version says of it.
 */
function startIn(body: FlowBody, ranOn: FlowBody, triggerNode: string): string | undefined {
  const keyOf = (from: FlowBody, node: string) => {
    const one = from.nodes[node];
    return one?.type === "trigger" ? (one.key ?? node) : undefined;
  };
  const key = keyOf(ranOn, triggerNode);
  if (keyOf(body, triggerNode) === key) return triggerNode;
  const same = Object.keys(body.nodes).find((node) => keyOf(body, node) === key);
  if (same !== undefined && key !== undefined) return same;
  const [ran, now] = [ranOn.nodes[triggerNode], body.nodes[triggerNode]];
  if (ran?.type !== "trigger" || now?.type !== "trigger") return undefined;
  return ran.key === undefined || now.key === undefined ? triggerNode : undefined;
}

/**
 * The nodes of a finished flow run that a retry keeps: done, skipped, or failed
 * with the failure handled, and with everything before them kept too. The rest
 * runs again. The trigger that fired is kept: the retry gets the same input.
 * `body` is the version that ran. The version the retry runs on is asked one thing: whether it
 * still has a path for a failure that was handled. If not, that step failed, and runs again.
 */
function keptNodes(
  body: FlowBody,
  runsOn: FlowBody,
  steps: RanStep[],
  triggerNode: string,
): Set<string> {
  const top = new Map(
    steps.filter((step) => step.item_key === "").map((one) => [one.node_id, one]),
  );
  const done = (node: string) => {
    const step = top.get(node);
    // An approval that was refused, or timed out, is asked again, as it was before it was an outcome.
    if (
      step?.status === "succeeded" &&
      body.nodes[node]?.type === "approval" &&
      approvalOutcomeOf({ status: step.status, output_name: step.output_name }) !== "approved"
    ) {
      return false;
    }
    return (
      step !== undefined &&
      (step.status === "succeeded" ||
        step.status === "skipped" ||
        (step.status === "failed" &&
          step.handled &&
          runsOn.edges.some((edge) => edge.from === node && edge.error)))
    );
  };
  const kept = new Set([triggerNode]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const node of Object.keys(body.nodes)) {
      if (kept.has(node) || !done(node)) continue;
      // A node before it that never ran sent nothing this way; one that ran must be kept.
      const before = body.edges.filter((edge) => edge.to === node).map((edge) => edge.from);
      if (before.every((from) => kept.has(from) || !top.has(from))) {
        kept.add(node);
        changed = true;
      }
    }
  }
  return kept;
}

/** A node and every node after it, by the flow's edges. */
function downstreamOf(body: FlowBody, start: string): Set<string> {
  const found = new Set([start]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const edge of body.edges) {
      if (found.has(edge.from) && !found.has(edge.to)) {
        found.add(edge.to);
        changed = true;
      }
    }
  }
  return found;
}

/** JSON with object keys in order, so two equal values always read the same. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
      : inner,
  );
}
