import { APPROVAL_OUTCOME_WORDS } from "@volvel/manifest";
import type { Edge } from "@xyflow/react";
import type { GraphEdge } from "../../flowCanvas.ts";
import { EDGE_NOT_TAKEN, EDGE_TAKEN } from "../FlowCanvasParts.tsx";
import type { Route } from "./runState.ts";

/**
 * A flow's connections as every canvas draws them: the editor, the flow's own page and a run's
 * graph (#149, #181). One place makes a connection of the manifest into the canvas's, names it,
 * and draws it for a run, so the three cannot drift apart (POLISH-013).
 */

/** The handle a connection leaves by: the manifest's `next`, `case:<name>` or `error`. */
export const handleOf = (edge: GraphEdge): string =>
  edge.error ? "error" : edge.output ? `case:${edge.output}` : "next";

/** A connection's id on the canvas, by its place in the manifest's list: what a run's routes are keyed by. */
export const edgeIdOf = (edge: GraphEdge, index: number): string =>
  `e${index}-${edge.from}-${edge.to}-${edge.output ?? ""}-${edge.error ? "error" : ""}`;

/** The words on a connection leaving by `handle`: "on error", a case's name, an approval's outcome in words. */
export function wordsOf(handle: string, kind?: string): string | undefined {
  if (handle === "error") return "on error";
  if (!handle.startsWith("case:")) return undefined;
  const output = handle.slice(5);
  return kind === "approval"
    ? (APPROVAL_OUTCOME_WORDS[output as keyof typeof APPROVAL_OUTCOME_WORDS] ?? output)
    : output;
}

/** What a connection leaving by `handle` is drawn with before any run: its words, and dashes for the error path. */
export const lookOf = (handle: string, kind?: string): Pick<Edge, "label" | "style"> => {
  const label = wordsOf(handle, kind);
  return {
    ...(label ? { label } : {}),
    ...(handle === "error" ? { style: { strokeDasharray: "4 3" } } : {}),
  };
};

/** A connection of the manifest as the canvas holds it. `kindOf` names the kind of the step it leaves. */
export const toCanvasEdge = (
  edge: GraphEdge,
  index: number,
  kindOf?: (id: string) => string | undefined,
): Edge => {
  const sourceHandle = handleOf(edge);
  return {
    id: edgeIdOf(edge, index),
    source: edge.from,
    target: edge.to,
    sourceHandle,
    ...lookOf(sourceHandle, kindOf?.(edge.from)),
  };
};

/** A connection of the canvas as the manifest holds it. */
export const toFlowEdge = (edge: Edge): GraphEdge => ({
  from: edge.source,
  to: edge.target,
  ...(edge.sourceHandle === "error" ? { error: true } : {}),
  ...(edge.sourceHandle?.startsWith("case:") ? { output: edge.sourceHandle.slice(5) } : {}),
});

/**
 * A connection as drawn: with a run, strong when the run went down it and receding when it did
 * not; named for a screen reader by where it goes, and why. Only how it is drawn, never saved.
 */
export function drawnEdge(edge: Edge, route?: Route): Edge {
  const label = typeof edge.label === "string" ? edge.label : "";
  return {
    ...edge,
    type: "flow",
    style: {
      ...(edge.style ?? {}),
      ...(route === "taken" ? EDGE_TAKEN : {}),
      ...(route === "dead" ? EDGE_NOT_TAKEN : {}),
    },
    ariaLabel: `${edge.source} to ${edge.target}${label ? `, ${label}` : ""}${
      route === "taken" ? ", taken in this run" : route === "dead" ? ", not taken" : ""
    }`,
  };
}

/** Every connection as drawn, each with its route in the run being shown, when one is. */
export const drawnEdges = (edges: Edge[], routes?: ReadonlyMap<string, Route>): Edge[] =>
  edges.map((edge) => drawnEdge(edge, routes?.get(edge.id)));
