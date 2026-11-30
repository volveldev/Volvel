import { MiniMap, type MiniMapNodeProps } from "@xyflow/react";
import { useCallback, useContext } from "react";
import { type CanvasNode, NodeProblems } from "../FlowCanvasParts.tsx";
import { kindColor, kindFamily } from "./kindFamily.ts";

/*
 * The minimap: each step in its kind's colour, always (the one place the colour is not quiet at
 * rest), so the shape of a large flow shows at a glance. A step with problems is outlined in
 * danger, the chosen step with a thicker outline. The colours are the kit's tokens, painted as
 * `var()`s from a style, so the map follows light and dark the moment the look changes.
 */

/** A step's colours on the minimap: its kind's ink, outlined in danger when it has problems. */
export function miniMapPaint(
  node: Pick<CanvasNode, "data" | "selected">,
  problems: ReadonlyMap<string, readonly string[]>,
): { fill: string; stroke: string } {
  const family = kindFamily(node.data?.node?.type);
  const fill = family ? kindColor(family).ink : "var(--vx-line-strong)";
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
  const fill = useCallback((node: CanvasNode) => miniMapPaint(node, problems).fill, [problems]);
  const stroke = useCallback((node: CanvasNode) => miniMapPaint(node, problems).stroke, [problems]);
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
