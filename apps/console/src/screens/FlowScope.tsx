import {
  type CheckOptions,
  type FlowBody,
  type FlowScope,
  type JsonSchema,
  type SchemaContext,
  scopeAtPath,
} from "@volvel/manifest";
import { createContext, useContext, useMemo } from "react";
import { useLoad } from "../api.ts";
import {
  contextFromContracts,
  expectOf,
  type SampleData,
  typedProblems,
  valueAtPath,
} from "../kit/celScope.ts";
import { type FlowContracts, flowContractsPath } from "../kit/flowContracts.ts";
import type { StepRow } from "./Flows.tsx";

/**
 * What every expression field of the flow editor shares: the typed scope of the chosen step, and
 * the values the last run (or a saved sample) held. Read once here, so that the fields do not each
 * fetch. `useFlowScope(field)` is what a field asks.
 */
export interface FlowScopeValue {
  /** The step whose fields are on show. */
  node: string | undefined;
  /** The names a field of a step may use, or undefined when the step is unknown. */
  scopeOf: (node: string, field: string) => FlowScope | undefined;
  /** What the checker holds a field to (its kind, its map shape): the function the deploy check and the Problems list read. */
  checkOf?: ((node: string, field: string) => CheckOptions) | undefined;
  /** What the names held in the last run or a saved sample, when there is one. */
  samples: SampleData | undefined;
  /** The contracts are still being read, or could not be. Types may be missing: nothing is marked wrong then. */
  contracts: "loading" | "ready" | "failed";
  /** The flow's own steps, for the chips' icons and the "Data you can use here" list. */
  steps: { id: string; kind: string; label: string }[];
  /** The mistakes of every expression in the flow, for the editor's list. */
  problems: ReturnType<typeof typedProblems>;
  /** The steps' kind icon, by step. */
  iconOf?: ((id: string) => string | undefined) | undefined;
}

export const FlowScopeContext = createContext<FlowScopeValue | null>(null);

/** The flow's names and values at one field, for the editor that draws it. */
export function useFlowScope(field: string | undefined) {
  const shared = useContext(FlowScopeContext);
  return useMemo(() => {
    if (!shared?.node || !field) return { shared, scope: undefined };
    return { shared, scope: shared.scopeOf(shared.node, field) };
  }, [shared, field]);
}

interface RunLike {
  id: string;
  input?: unknown;
  steps: Pick<StepRow, "node" | "item" | "output" | "state">[];
}

/** The scope and samples of a flow being edited. Called once, by the editor. */
export function useFlowScopeSource({
  root,
  path,
  saved,
  nodes,
  edges,
  chosen,
  run,
  icon,
}: {
  root: string;
  path: string;
  /** The flow has been saved once, so its samples can be asked for by its path. */
  saved: boolean;
  nodes: Record<string, unknown>;
  edges: unknown[];
  chosen: string | undefined;
  run: RunLike | undefined;
  icon?: ((id: string) => string | undefined) | undefined;
}): FlowScopeValue {
  const contracts = useLoad<FlowContracts>(flowContractsPath(root));
  const context: SchemaContext = useMemo(
    () => contextFromContracts(contracts.data),
    [contracts.data],
  );
  const body = useMemo(() => ({ nodes, edges }) as unknown as FlowBody, [nodes, edges]);
  const scopeOf = useMemo(() => {
    const cache = new Map<string, FlowScope | undefined>();
    return (node: string, field: string) => {
      const key = `${node}\u0000${field}`;
      if (cache.has(key)) return cache.get(key);
      let scope: FlowScope | undefined;
      try {
        scope = scopeAtPath(body, `/body/nodes/${node}/${field}`, context);
      } catch {
        // A shape the scope did not foresee must not stop anyone typing: nothing is known then.
        scope = undefined;
      }
      cache.set(key, scope);
      return scope;
    };
  }, [body, context]);

  const checkOf = useMemo(
    () => (node: string, field: string) => {
      try {
        return expectOf((body as FlowBody).nodes[node], field, context);
      } catch {
        return {};
      }
    },
    [body, context],
  );

  // A start's saved sample, for when nothing has run yet.
  const start = Object.entries(nodes).find(
    ([, node]) => (node as { type?: string }).type === "trigger",
  )?.[0];
  const kept = useLoad<{ items: { input: unknown; name: string }[] }>(
    saved && start ? `${root}/flow-samples?${new URLSearchParams({ flow: path, start })}` : null,
  );
  // After a reload, the newest run of the flow stands in for the test run that was on screen.
  const newest = useLoad<{ items: { id: string }[] }>(
    saved && !run ? `${root}/flow-runs?${new URLSearchParams({ flow: path, limit: "1" })}` : null,
  );
  const newestId = saved && !run ? newest.data?.items[0]?.id : undefined;
  const newestRun = useLoad<RunLike>(newestId ? `${root}/flow-runs/${newestId}` : null);
  const shownRun = run ?? (newestId ? newestRun.data : undefined);
  const samples = useMemo<SampleData | undefined>(() => {
    if (shownRun) {
      const steps: Record<string, unknown> = {};
      for (const row of shownRun.steps) {
        if (row.output !== undefined && row.output !== null && steps[row.node] === undefined) {
          steps[row.node] = row.output;
        }
      }
      return {
        trigger: shownRun.input,
        steps,
        from: newestId ? "the last run of this flow" : "the last test run",
      };
    }
    const sample = kept.data?.items[0];
    return sample
      ? { trigger: sample.input, steps: {}, from: `the saved sample "${sample.name}"` }
      : undefined;
  }, [shownRun, kept.data, newestId]);

  const problems = useMemo(() => {
    try {
      return typedProblems(body, context);
    } catch {
      return [];
    }
  }, [body, context]);

  return useMemo(
    () => ({
      node: chosen,
      scopeOf,
      checkOf,
      samples,
      contracts: contracts.error ? "failed" : contracts.data ? "ready" : "loading",
      steps: Object.entries(nodes).map(([id, node]) => ({
        id,
        kind: (node as { type?: string }).type ?? "",
        label: id,
      })),
      problems,
      iconOf: icon,
    }),
    [chosen, scopeOf, checkOf, samples, contracts.error, contracts.data, nodes, problems, icon],
  );
}

/** The first item of a foreach's list in the samples, so that `item` has a value to show. */
export function withItem(
  samples: SampleData | undefined,
  items: string | undefined,
): SampleData | undefined {
  if (!samples || !items) return samples;
  const list = valueAtPath(items, samples);
  return Array.isArray(list) && list.length > 0 ? { ...samples, item: list[0] } : samples;
}

export type { JsonSchema };
