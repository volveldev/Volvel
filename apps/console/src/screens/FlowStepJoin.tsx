import { stepOutputSchema } from "@volvel/manifest";
import { FileCode2 } from "lucide-react";
import { useMemo } from "react";
import { contextFromContracts } from "../kit/celScope.ts";
import { useFlowContracts } from "../kit/flowContracts.ts";
import { type InputProperty, typeWords } from "./FlowSteps.tsx";
import { KIND_ICONS, KIND_MOTION, kindFamily, kindScope } from "./flow/kindFamily.ts";
import type { Route } from "./flow/runState.ts";
import { DrawerRows } from "./flow/StepDrawer.tsx";
import { GivesRow } from "./flow/StepGives.tsx";

/**
 * The Join step's drawer (board 11, "join: says why it's a problem"): WAITS FOR, the paths that
 * come in, each a chip with its kind's icon; GIVES, what each of them gave. A join waits for every
 * path that can still arrive (the engine's rule); it has no "first to arrive" mode, so the drawer
 * says how to go on at the first: connect the paths straight to the next step. A join with fewer
 * than two paths is a problem, said in the sentence and in a red box under WAITS FOR, with no
 * button to fix it.
 */

export interface Arrival {
  /** The step the connection comes from. */
  from: string;
  /** That step's kind, in words. */
  kind: string;
  /** That step's type, as the manifest names it, for its icon and colour. */
  type?: string | undefined;
  /** Which way out of it, when it is not its plain next: a case, an outcome, the error path. */
  by?: string | undefined;
  /** What the test run on show did with it. */
  route?: Route | undefined;
}

const ROUTE_WORDS: Record<Route, { text: string; tone: string }> = {
  taken: { text: "taken", tone: "text-success" },
  dead: { text: "skipped", tone: "text-ink-muted" },
  open: { text: "still open", tone: "text-attention" },
};

/** The problem of a join with fewer than two paths, as its drawer and the flow's list say it. */
export const JOIN_PROBLEM = "A join needs two or more paths. With one, it does nothing.";

/** A step as a chip: its kind's icon and its name, the kind's colour on hover and focus. */
function StepChip({ id, type }: { id: string; type: string | undefined }) {
  const Icon = KIND_ICONS[type ?? ""] ?? FileCode2;
  return (
    <span
      {...kindScope(kindFamily(type))}
      className="inline-flex min-w-0 items-center gap-1 rounded-inner border border-line bg-surface px-1.5 py-px font-mono text-code-sm text-ink"
    >
      <Icon size={14} aria-hidden className={`shrink-0 text-kind ${KIND_MOTION}`} />
      <span className="min-w-0 break-all">{id}</span>
    </span>
  );
}

/** WAITS FOR of a Join step. */
export function JoinArrivals({
  arrivals,
  ran,
}: {
  arrivals: Arrival[];
  /** A test run is on show, so each connection says what it did. */
  ran: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {arrivals.length === 0 ? (
        <p className="m-0 rounded-panel border border-line px-3 py-2 text-body-sm text-ink-muted">
          Nothing comes in yet. Connect the paths it waits for.
        </p>
      ) : (
        <ul
          aria-label="Paths it waits for"
          className="m-0 flex list-none flex-col divide-y divide-line rounded-panel border border-line p-0"
        >
          {arrivals.map((one) => (
            <li
              key={`${one.from}:${one.by ?? ""}`}
              className="flex min-h-11 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2"
            >
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                <StepChip id={one.from} type={one.type} />
                {one.by ? <span className="text-meta text-ink-muted">{one.by}</span> : null}
              </span>
              {ran ? (
                <span className={`text-meta ${ROUTE_WORDS[one.route ?? "open"].tone}`}>
                  {ROUTE_WORDS[one.route ?? "open"].text} in this run
                </span>
              ) : (
                <span className="text-meta text-ink-muted">connected</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="m-0 text-meta text-ink-muted">
        To go on as soon as one path arrives, connect the paths straight to the next step.
      </p>
    </div>
  );
}

/**
 * GIVES of a Join step: what each step that comes in gave, by its name. The join itself gives
 * nothing; the steps after it read each one by its own name.
 */
export function JoinGives({
  root,
  arrivals,
  nodes,
}: {
  root: string;
  arrivals: readonly Arrival[];
  /** Every step of the flow, to read what each one gives. */
  nodes: Record<string, Record<string, unknown>>;
}) {
  const contracts = useFlowContracts(root);
  const steps = useMemo(() => [...new Set(arrivals.map((one) => one.from))], [arrivals]);
  const types = useMemo(() => {
    const context = contextFromContracts(contracts.data);
    return steps.map((id) => {
      try {
        const schema = stepOutputSchema(nodes[id] as never, context) as
          | (InputProperty & { type?: unknown })
          | undefined;
        if (!schema) return "any";
        return schema.type === "null" ? "nothing" : typeWords(schema);
      } catch {
        return "any";
      }
    });
  }, [steps, nodes, contracts.data]);
  if (steps.length === 0) return null;
  return (
    <>
      <DrawerRows label="What it gives">
        {steps.map((id, at) => (
          <GivesRow
            key={id}
            name={id}
            type={types[at] ?? "any"}
            sample={undefined}
            used={undefined}
            note={`what ${id} gave`}
          />
        ))}
      </DrawerRows>
      <p className="m-0 text-meta text-ink-muted">The steps after it read each by its own name.</p>
    </>
  );
}
