import { api, useLoadOf } from "../../api.ts";

/** An input kept for a start of a flow, so a test, a suggestion and a preview can begin from it. */
export interface FlowSample {
  id: string;
  name: string;
  input: unknown;
  flowRunId: string | null;
  createdAt: string;
  flow: string;
  start: string;
}

/** Whether two values hold the same thing, key order aside. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => key in right && sameValue(left[key], right[key]))
  );
}

/**
 * The name of the sample a run was started with, by the id the run recorded: two samples with the
 * same input are two samples. A run started from typed input, or from a sample since deleted, has none.
 */
export function sampleOf(
  run: { trigger: { sample?: string } } | undefined,
  samples: readonly FlowSample[],
): string | undefined {
  const id = run?.trigger.sample;
  return id ? samples.find((one) => one.id === id)?.name : undefined;
}

/** The samples kept for one start of a flow, newest first; nothing is asked before the flow is saved. */
export function useFlowSamples(root: string, flow: string | undefined, start: string | undefined) {
  const url =
    flow && start
      ? `${root}/flow-samples?flow=${encodeURIComponent(flow)}&start=${encodeURIComponent(start)}`
      : null;
  const loaded = useLoadOf<{ items: FlowSample[] }>(url);
  return { samples: loaded.data?.items ?? [], reload: loaded.reload };
}

/** Keeps the input a run was started with as a named sample of the start it came from. */
export const saveSample = (
  root: string,
  body: { flow: string; start: string; name: string; flowRunId: string },
) => api.post<FlowSample>(`${root}/flow-samples`, body);
