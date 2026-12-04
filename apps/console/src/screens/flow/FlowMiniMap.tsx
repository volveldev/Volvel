import { ControlButton, MiniMap, type MiniMapNodeProps } from "@xyflow/react";
import { Map as MapIcon } from "lucide-react";
import { useCallback, useContext, useState } from "react";
import { stateStroke } from "../../kit/status.tsx";
import { type CanvasNode, NodeProblems, NodeRuns } from "../FlowCanvasParts.tsx";
import { kindColor, kindFamily } from "./kindFamily.ts";

/*
 * The minimap: each step in its kind's colour, always (the one place the colour is not quiet at
 * rest), so the shape of a large flow shows at a glance. A step with problems is outlined in
 * danger, the chosen step with a thicker outline. The colours are the kit's tokens, painted as
 * `var()`s from a style, so the map follows light and dark the moment the look changes.
 *
 * The map shows from `lg` up. Below that (a tablet) it would sit over the steps in the canvas's
 * corner, and a flow there is usually wider than the canvas and panned, so no fit padding can keep
 * that corner clear: it is hidden, and a button on the zoom controls shows it. On a phone there is
 * no map and no button.
 */

/** The cards of a pipeline's graph that have a status (decision 0015, section 6). */
const WITH_STATUS = new Set(["model", "folder"]);

/**
 * A step's colours on the minimap: its kind's ink, outlined in danger when it has problems. On a
 * pipeline's graph, a model and a collapsed folder are painted in their status's colour, the
 * colour of its pill, and a table it reads is plain.
 */
export function miniMapPaint(
  node: Pick<CanvasNode, "data" | "selected">,
  problems: ReadonlyMap<string, readonly string[]>,
  runs: ReadonlyMap<string, { state: string }> = new Map(),
): { fill: string; stroke: string } {
  const type = node.data?.node?.type;
  const family = kindFamily(type);
  const fill = WITH_STATUS.has(type)
    ? stateStroke(runs.get(node.data.id)?.state ?? "never_built")
    : family
      ? kindColor(family).ink
      : "var(--vx-line-strong)";
  const troubled = (problems.get(node.data?.id)?.length ?? 0) > 0;
  return {
    fill,
    stroke: troubled ? "var(--vx-danger)" : node.selected ? "var(--vx-ink)" : fill,
  };
}

/** The outline's width on screen, in pixels: the chosen step's is thicker. */
export const miniMapStroke = (selected: boolean): number => (selected ? 3 : 1.5);

/**
 * A step on the map. Its outline is measured on screen, not in the flow's units, so it reads the
 * same however far the map is zoomed out. The map takes no clicks on a step, so it has none.
 */
function MapStep({
  id,
  x,
  y,
  width,
  height,
  color,
  strokeColor,
  borderRadius,
  shapeRendering,
  selected,
}: MiniMapNodeProps) {
  return (
    <rect
      className={selected ? "react-flow__minimap-node selected" : "react-flow__minimap-node"}
      data-step={id}
      x={x}
      y={y}
      rx={borderRadius}
      ry={borderRadius}
      width={width}
      height={height}
      style={{
        fill: color,
        stroke: strokeColor,
        strokeWidth: miniMapStroke(selected),
        vectorEffect: "non-scaling-stroke",
      }}
      shapeRendering={shapeRendering}
    />
  );
}

/** The flow's minimap, its steps coloured by kind. Inside `NodeProblems`, for the outlines. */
export function FlowMiniMap({ className }: { className?: string }) {
  const problems = useContext(NodeProblems);
  const runs = useContext(NodeRuns);
  const fill = useCallback(
    (node: CanvasNode) => miniMapPaint(node, problems, runs).fill,
    [problems, runs],
  );
  const stroke = useCallback(
    (node: CanvasNode) => miniMapPaint(node, problems, runs).stroke,
    [problems, runs],
  );
  return (
    <MiniMap<CanvasNode>
      pannable
      zoomable
      nodeColor={fill}
      nodeStrokeColor={stroke}
      nodeComponent={MapStep}
      {...(className ? { className } : {})}
    />
  );
}

/** Where the choice to show the map below `lg` is kept, for this browser: a convenience only. */
const SHOWN_KEY = "vx-flow-minimap";

/** Whether the map is shown below `lg`, as this browser last left it, and the way to change it. */
export function useMiniMapShown(): [boolean, (shown: boolean) => void] {
  const [shown, setShown] = useState(() => {
    try {
      return localStorage.getItem(SHOWN_KEY) === "shown";
    } catch {
      return false;
    }
  });
  const change = useCallback((next: boolean) => {
    setShown(next);
    try {
      if (next) localStorage.setItem(SHOWN_KEY, "shown");
      else localStorage.removeItem(SHOWN_KEY);
    } catch {
      // Not kept: the map is shown or hidden for this visit only.
    }
  }, []);
  return [shown, change];
}

/** The map's classes: from `lg` up always shown, from `sm` when asked for, never on a phone. */
export const miniMapClass = (shown: boolean): string => (shown ? "max-sm:hidden" : "max-lg:hidden");

/** The button on the zoom controls that shows or hides the map, from `sm` to `lg` only. */
export function MiniMapToggle({
  shown,
  onChange,
  label = "Map of the flow",
}: {
  shown: boolean;
  onChange: (shown: boolean) => void;
  /** What the map is of, for a screen reader. */
  label?: string;
}) {
  return (
    <ControlButton
      // Important: xyflow's own layer sets its buttons' display, after the console's utilities.
      className="max-sm:hidden! lg:hidden!"
      onClick={() => onChange(!shown)}
      aria-label={label}
      aria-pressed={shown}
      title={shown ? "Hide the map" : "Show the map"}
      // Pressed, it reads as on: sunk, its icon in the action colour.
      {...(shown ? { style: { background: "var(--vx-sunken)", color: "var(--vx-action)" } } : {})}
    >
      {/* xyflow fills its buttons' icons; this one is drawn in strokes. */}
      <MapIcon aria-hidden style={{ fill: "none" }} />
    </ControlButton>
  );
}
