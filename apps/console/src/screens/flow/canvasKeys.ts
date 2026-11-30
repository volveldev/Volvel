import type { FlowDirection, Port } from "../../flowCanvas.ts";

/**
 * The flow canvas by keyboard (#159): which step the arrow keys go to, and connecting two steps
 * with `C`, the arrows and Enter. Pure, so the editor and its tests read the same rules.
 *
 * Along the flow (Down when it is drawn top to bottom, Right when left to right) goes to the next
 * step by the first way out that leads somewhere; back (Up, Left) to the step before. The other two
 * arrows go across: to the next or the previous of the steps the step before leads to, the next
 * case of a branch, or the next start.
 */

export interface KeyStep {
  id: string;
  position: { x: number; y: number };
}
export interface KeyLink {
  source: string;
  target: string;
  sourceHandle?: string | null;
}

export type Way = "along" | "back" | "next" | "previous";

/** What an arrow key means on a canvas drawn in `direction`, or nothing for any other key. */
export function wayOf(key: string, direction: FlowDirection): Way | undefined {
  const vertical = direction === "vertical";
  switch (key) {
    case "ArrowDown":
      return vertical ? "along" : "next";
    case "ArrowUp":
      return vertical ? "back" : "previous";
    case "ArrowRight":
      return vertical ? "next" : "along";
    case "ArrowLeft":
      return vertical ? "previous" : "back";
    default:
      return undefined;
  }
}

const acrossOf = (step: KeyStep | undefined, direction: FlowDirection) =>
  step ? (direction === "vertical" ? step.position.x : step.position.y) : 0;
const alongOf = (step: KeyStep | undefined, direction: FlowDirection) =>
  step ? (direction === "vertical" ? step.position.y : step.position.x) : 0;

/**
 * The step the arrow goes to from `from`, or nothing when there is none that way. With nothing
 * focused, any arrow goes to the step the flow starts from.
 */
export function stepToward(
  from: string | undefined,
  way: Way,
  steps: readonly KeyStep[],
  links: readonly KeyLink[],
  direction: FlowDirection,
  /** Where a way out comes in a step's list of ports (`next`, cases, outcomes, `error`). */
  portRank: (step: string, handle: string) => number = () => 0,
): string | undefined {
  const byId = new Map(steps.map((step) => [step.id, step]));
  if (!from || !byId.has(from)) return firstStep(steps, links, direction);
  const across = (id: string) => acrossOf(byId.get(id), direction);
  const leaving = (id: string) =>
    links
      .filter((link) => link.source === id && byId.has(link.target))
      .sort(
        (a, b) =>
          portRank(id, a.sourceHandle ?? "next") - portRank(id, b.sourceHandle ?? "next") ||
          across(a.target) - across(b.target),
      )
      .map((link) => link.target)
      .filter((id, at, all) => all.indexOf(id) === at);
  const arriving = (id: string) =>
    links
      .filter((link) => link.target === id && byId.has(link.source))
      .sort((a, b) => across(a.source) - across(b.source))
      .map((link) => link.source);
  if (way === "along") return leaving(from)[0];
  if (way === "back") return arriving(from)[0];
  const parent = arriving(from)[0];
  const row = parent
    ? leaving(parent)
    : steps
        .filter((step) => !links.some((link) => link.target === step.id))
        .sort((a, b) => acrossOf(a, direction) - acrossOf(b, direction))
        .map((step) => step.id);
  const at = row.indexOf(from);
  if (at < 0) return undefined;
  return row[way === "next" ? at + 1 : at - 1];
}

/** The step a flow reads from: nothing leads to it, and it is first along the flow, then across. */
export function firstStep(
  steps: readonly KeyStep[],
  links: readonly KeyLink[],
  direction: FlowDirection,
): string | undefined {
  const reached = new Set(links.map((link) => link.target));
  const order = (a: KeyStep, b: KeyStep) =>
    alongOf(a, direction) - alongOf(b, direction) ||
    acrossOf(a, direction) - acrossOf(b, direction);
  const starts = steps.filter((step) => !reached.has(step.id)).sort(order);
  return (starts[0] ?? [...steps].sort(order)[0])?.id;
}

/** A connection being made by keyboard: from which step, by which way out, to which step. */
export interface Connecting {
  source: string;
  ports: Port[];
  port: number;
  /** The steps it may go to, the ones after the source along the flow first. */
  targets: string[];
  target: number;
  /** Choosing the way out first, when there is more than one; then where it goes. */
  phase: "port" | "target";
}

/**
 * Starts a connection from `source`: by its `next` when it has one, else by its first way out.
 * The target offered first is where that way already goes, else the next step along the flow.
 */
export function startConnecting(
  source: string,
  ports: Port[],
  steps: readonly KeyStep[],
  links: readonly KeyLink[],
  /** Steps nothing can connect to: starts. */
  closed: ReadonlySet<string> = new Set(),
): Connecting | undefined {
  if (ports.length === 0) return undefined;
  const after: string[] = [];
  const queue = links.filter((link) => link.source === source).map((link) => link.target);
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (after.includes(id) || id === source) continue;
    after.push(id);
    for (const link of links) if (link.source === id) queue.push(link.target);
  }
  const targets = [
    ...after,
    ...steps.map((step) => step.id).filter((id) => id !== source && !after.includes(id)),
  ].filter((id) => !closed.has(id) && steps.some((step) => step.id === id));
  if (targets.length === 0) return undefined;
  const port = Math.max(
    0,
    ports.findIndex((one) => one.id === "next"),
  );
  return {
    source,
    ports,
    port,
    targets,
    target: targetFor(source, ports[port]?.id ?? "next", targets, links),
    phase: ports.length > 1 ? "port" : "target",
  };
}

/** Where the way out already goes, so it is offered first, or the first target. */
function targetFor(
  source: string,
  handle: string,
  targets: string[],
  links: readonly KeyLink[],
): number {
  const now = links.find(
    (link) => link.source === source && (link.sourceHandle ?? "next") === handle,
  )?.target;
  return Math.max(0, now ? targets.indexOf(now) : 0);
}

export type ConnectStep =
  | { connecting: Connecting }
  | { done: { source: string; handle: string; target: string } }
  | { cancel: true }
  | undefined;

/** What a key does while a connection is being made. Nothing for a key it does not use. */
export function connectKey(
  state: Connecting,
  key: string,
  links: readonly KeyLink[] = [],
): ConnectStep {
  if (key === "Escape") return { cancel: true };
  const forward = key === "ArrowDown" || key === "ArrowRight";
  const backward = key === "ArrowUp" || key === "ArrowLeft";
  if (forward || backward) {
    const by = forward ? 1 : -1;
    if (state.phase === "port") {
      const port = (state.port + by + state.ports.length) % state.ports.length;
      const handle = state.ports[port]?.id ?? "next";
      return {
        connecting: {
          ...state,
          port,
          target: targetFor(state.source, handle, state.targets, links),
        },
      };
    }
    return {
      connecting: {
        ...state,
        target: (state.target + by + state.targets.length) % state.targets.length,
      },
    };
  }
  if (key === "Enter" || key === " ") {
    if (state.phase === "port") return { connecting: { ...state, phase: "target" } };
    const target = state.targets[state.target];
    const handle = state.ports[state.port]?.id ?? "next";
    return target ? { done: { source: state.source, handle, target } } : { cancel: true };
  }
  return undefined;
}

/** The way out in words: "next", a case's name, an outcome, "on error". */
export const portWords = (port: Port | undefined): string =>
  !port ? "next" : port.id === "next" ? "next" : port.label || port.id.replace(/^case:/, "");

/** What is said while a connection is made by keyboard: where it is, and what the keys do. */
export function connectingWords(state: Connecting): string {
  const port = state.ports[state.port];
  if (state.phase === "port") {
    return `Connecting from ${state.source}: by ${portWords(port)}, ${state.port + 1} of ${state.ports.length}. Arrows choose the way out, Enter takes it, Escape cancels.`;
  }
  const target = state.targets[state.target];
  return `Connecting ${state.source} by ${portWords(port)} to ${target}, ${state.target + 1} of ${state.targets.length}. Arrows choose the step, Enter connects, Escape cancels.`;
}
