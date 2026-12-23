import type { RunState } from "../../kit/status.tsx";
import type { FlowRunDetail, StepRow } from "../Flows.tsx";

/**
 * What a test run says about the flow's graph: which step each node ran as, which nodes it never
 * reached, and which connections it went down. One place, read by the canvas, the banner and the
 * step panel (POLISH-013); nothing here is a state of its own: the words come from the server's.
 */

/** Whether a connection was followed, can no longer be, or is still undecided. */
export type Route = "taken" | "dead" | "open";

const OVER: readonly RunState[] = ["succeeded", "failed", "canceled", "skipped"];
/** Whether a step has ended, and so has decided which way the flow went on from it. */
export const stepOver = (step: StepRow) => OVER.includes(step.state);
/** Whether a run has ended, whichever way. */
export const runOver = (run: Pick<FlowRunDetail, "state">) =>
  run.state === "succeeded" || run.state === "failed" || run.state === "canceled";

/** An approval that left by a refusal or a timeout nobody routed: it failed, but not for real. */
const unrouted = (step: StepRow) =>
  step.status === "failed" && (step.outputName === "refused" || step.outputName === "timed_out");

/**
 * Whether a connection was followed, by the rule the engine uses to start the next step: a case or
 * an outcome by the name the source recorded (`outputName`), the error path only by a real
 * failure, and a plain connection by success. A source that has not ended leaves it open.
 */
export function routeOf(
  edge: { sourceHandle?: string | null },
  source: StepRow | undefined,
): Route {
  if (!source || !stepOver(source)) return "open";
  const handle = edge.sourceHandle ?? "next";
  if (source.status === "succeeded") {
    if (handle === "error") return "dead";
    if (handle.startsWith("case:")) return source.outputName === handle.slice(5) ? "taken" : "dead";
    return "taken";
  }
  if (source.status === "failed") return handle === "error" && !unrouted(source) ? "taken" : "dead";
  return "dead";
}

export interface RunReading {
  /** The node's own step, by node. */
  steps: ReadonlyMap<string, StepRow>;
  /** Nodes the run did not reach and will not now. */
  notReached: ReadonlySet<string>;
  /** Every connection's route, by its id. */
  routes: ReadonlyMap<string, Route>;
}

/** The steps of a run as the graph shows them: one per node. */
export function stepsByNode(run: FlowRunDetail): Map<string, StepRow> {
  return new Map(run.steps.filter((step) => step.item === "").map((step) => [step.node, step]));
}

/**
 * Reads a run against the graph. A node with no step is "not reached" once the run has ended, or
 * when no connection into it can still be followed; while the run goes, a step that may yet start
 * is left plain.
 */
export function readRun(
  run: FlowRunDetail,
  nodes: readonly string[],
  edges: readonly { id: string; source: string; target: string; sourceHandle?: string | null }[],
): RunReading {
  const steps = stepsByNode(run);
  // While a run waits on a person or a time nothing downstream moves, so what it has not reached
  // is said so, as the design shows; while it is going, a step that may yet start is left plain.
  const over = runOver(run) || run.state === "waiting_approval" || run.state === "waiting_time";
  const incoming = new Map<string, typeof edges>();
  for (const edge of edges) incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge]);
  const possible = new Map<string, boolean>();
  const may = (node: string, seen: ReadonlySet<string>): boolean => {
    const own = steps.get(node);
    if (own) return !stepOver(own);
    if (over || seen.has(node)) return false;
    const known = possible.get(node);
    if (known !== undefined) return known;
    const next = new Set(seen).add(node);
    const yes = (incoming.get(node) ?? []).some((edge) => {
      const from = steps.get(edge.source);
      return from ? routeOf(edge, from) !== "dead" : may(edge.source, next);
    });
    possible.set(node, yes);
    return yes;
  };
  const notReached = new Set(nodes.filter((node) => !steps.has(node) && !may(node, new Set())));
  const routes = new Map<string, Route>();
  for (const edge of edges) {
    const from = steps.get(edge.source);
    routes.set(edge.id, from ? routeOf(edge, from) : notReached.has(edge.source) ? "dead" : "open");
  }
  return { steps, notReached, routes };
}

/** The approvals a test is waiting at. */
export const waitingApprovals = (run: FlowRunDetail): StepRow[] =>
  run.steps.filter((step) => step.item === "" && step.status === "waiting" && step.detail.title);

// ----- What a step got and gave, as rows -----

export type Kind = "text" | "number" | "yes/no" | "list" | "object" | "nothing";

/** What a value is, in the words a person uses. */
export function kindOf(value: unknown): Kind {
  if (value === null || value === undefined) return "nothing";
  if (Array.isArray(value)) return "list";
  switch (typeof value) {
    case "number":
    case "bigint":
      return "number";
    case "boolean":
      return "yes/no";
    case "object":
      return "object";
    default:
      return "text";
  }
}

/** What the server puts for a value it masked. */
export const MASKED = "[redacted]";

/** A value too large to send: the server names where it is kept. */
export const isStored = (value: unknown): value is { stored: string; missing?: true } =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => key === "stored" || key === "missing") &&
  typeof (value as { stored?: unknown }).stored === "string";

export interface ValueRow {
  name: string;
  kind: Kind;
  value: unknown;
  masked: boolean;
  /** Set when what was declared for it is another kind. */
  mismatch?: string;
}

const SAID: Record<string, Kind> = {
  string: "text",
  number: "number",
  integer: "number",
  boolean: "yes/no",
  array: "list",
  object: "object",
  null: "nothing",
};

/** The kinds a declared `type` allows, or nothing when no kind is declared. */
function declaredKinds(schema: unknown): Kind[] | undefined {
  const type = (schema as { type?: unknown } | undefined)?.type;
  const types = Array.isArray(type) ? type : type === undefined ? [] : [type];
  const kinds = types.flatMap((one) => (typeof one === "string" && one in SAID ? [SAID[one]] : []));
  return kinds.length > 0 && kinds.length === types.length ? (kinds as Kind[]) : undefined;
}

/**
 * The rows of an object (a step's input or output) as field, kind and value. A kind that is not
 * what the step's declared schema says is marked: the value is shown as it is. A value that is
 * not an object, or is kept elsewhere, has no rows.
 */
export function rowsOf(value: unknown, declared?: Record<string, unknown>): ValueRow[] {
  if (value === null || typeof value !== "object" || Array.isArray(value) || isStored(value)) {
    return [];
  }
  const properties = (declared?.properties ?? {}) as Record<string, unknown>;
  return Object.entries(value as Record<string, unknown>).map(([name, one]) => {
    const masked = one === MASKED;
    const kind = kindOf(one);
    const want = masked || kind === "nothing" ? undefined : declaredKinds(properties[name]);
    return {
      name,
      kind,
      value: one,
      masked,
      ...(want && !want.includes(kind)
        ? { mismatch: `Declared as ${[...new Set(want)].join(" or ")}, but it is ${kind}.` }
        : {}),
    };
  });
}

/** "3 items", "1 item", "2 fields". */
export function sizeWords(value: unknown): string {
  const [count, one] = Array.isArray(value)
    ? [value.length, "item"]
    : [Object.keys(value as object).length, "field"];
  return `${count} ${one}${count === 1 ? "" : "s"}`;
}

/** What a kind of step is given, so an empty "It got" is not read as a fault. */
export const GOT_NOTE: Record<string, string> = {
  set: "A set step reads the steps before it and is given nothing of its own.",
  branch: "A branch reads the steps before it, and is given nothing of its own.",
  delay: "A delay is given nothing.",
  join: "A join is given nothing.",
  respond: "A respond step reads the steps before it and is given nothing of its own.",
  fail: "A fail step reads the steps before it and is given nothing of its own.",
};
