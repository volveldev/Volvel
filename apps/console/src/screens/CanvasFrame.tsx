import {
  Background,
  Controls,
  type Edge,
  type OnNodesChange,
  ReactFlow,
  type ReactFlowInstance,
} from "@xyflow/react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { glide } from "../kit/motion.ts";
import { useLook } from "../theme.ts";
import { CANVAS_COLORS, type CanvasNode, edgeTypes, nodeTypes } from "./FlowCanvasParts.tsx";
import "@xyflow/react/dist/style.css";

/**
 * The read-only canvas's set-up, apart from what it draws (decision 0015, section 1): the one
 * `ReactFlow` with the cards and connections of `FlowCanvasParts.tsx`, the console's colours in
 * light and dark, the fit rules and the zoom controls. A flow's page and graph tab
 * (`FlowCanvas.tsx`) and a pipeline's graph (`pipelines/PipelineGraph.tsx`) are both built on
 * it, so the two graphs cannot drift apart (POLISH-013). The editor's canvas has its own, as it
 * makes connections.
 */

/** Whole graph in view, never smaller than text can be read at: a long one is panned, not shrunk. */
export const FIT = { maxZoom: 1, minZoom: 0.7, padding: "10%" } as const;

/**
 * The cards in the order they are read, which is the order Tab goes through them (#491): along
 * the way the graph runs first (left to right, or top to bottom when it runs down), then across
 * it. Where a card is is its own position plus its box's, and a box, which holds its cards, comes
 * just before the first of them, as the canvas needs. Cards in one place keep the order they were
 * given in.
 */
export function inReadingOrder<
  T extends { id: string; position: { x: number; y: number }; parentId?: string },
>(nodes: readonly T[], direction: "horizontal" | "vertical" = "horizontal"): T[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const at = (node: T): { x: number; y: number } => {
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (!parent || parent === node) return node.position;
    const base = at(parent);
    return { x: base.x + node.position.x, y: base.y + node.position.y };
  };
  const placed = nodes.map((node, index) => ({ node, index, point: at(node) }));
  const [along, across] =
    direction === "horizontal" ? (["x", "y"] as const) : (["y", "x"] as const);
  placed.sort(
    (a, b) =>
      a.point[along] - b.point[along] || a.point[across] - b.point[across] || a.index - b.index,
  );
  // A box just before the first of its cards, wherever its own corner sorted: its controls are
  // reached with what is in it.
  const boxes = new Set(nodes.flatMap((node) => (node.parentId ? [node.parentId] : [])));
  const out: T[] = [];
  const done = new Set<string>();
  const put = (node: T) => {
    if (done.has(node.id)) return;
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (parent && parent !== node) put(parent);
    done.add(node.id);
    out.push(node);
  };
  for (const one of placed) if (!boxes.has(one.node.id)) put(one.node);
  return out;
}

export function CanvasFrame({
  nodes,
  edges,
  label,
  height,
  onNodesChange,
  movable = false,
  selectable = false,
  onlyVisible = false,
  edgesFocusable = true,
  direction = "horizontal",
  testId,
  readonly = true,
  controls,
  children,
}: {
  nodes: CanvasNode[];
  edges: Edge[];
  /** The canvas's name for a screen reader: "The flow", "The pipeline graph". */
  label: string;
  /** In pixels, or a CSS length that fills its box. */
  height: number | string;
  onNodesChange?: OnNodesChange<CanvasNode>;
  /** Cards can be moved, by pointer or by the arrow keys. */
  movable?: boolean;
  selectable?: boolean;
  /** Draw only what is in view: for a graph of hundreds of nodes (xyflow 13). */
  onlyVisible?: boolean;
  /**
   * Whether Tab stops on each connection. A pipeline's graph leaves them out: its list view says
   * what reads what, and Tab goes from card to card.
   */
  edgesFocusable?: boolean;
  /**
   * The way the graph runs, for the order Tab goes through the cards: across it in reading order.
   * Cards that can be moved keep the order they were given in, so moving one does not move it
   * in the page under the focus.
   */
  direction?: "horizontal" | "vertical";
  testId: string;
  /** Marked for tests and styles when nothing can be moved. */
  readonly?: boolean;
  /** More buttons on the zoom controls, such as the map's. */
  controls?: ReactNode;
  /** What else is drawn inside the canvas: how it opens, the map, a panel. */
  children?: ReactNode;
}) {
  const look = useLook();
  const [canvas, setCanvas] = useState<ReactFlowInstance<CanvasNode>>();
  // The canvas is controlled, and a card it is handed again as a new object (chosen, dimmed,
  // a status changed) takes its size from that object. A card whose size did not change is not
  // measured again, and would stay hidden: so the sizes the canvas measured are kept here and
  // handed back with each card.
  const sizes = useRef(new Map<string, { width: number; height: number }>());
  const sized = useMemo(
    () =>
      (movable ? nodes : inReadingOrder(nodes, direction)).map((node) => {
        const size = sizes.current.get(node.id);
        return size && !node.measured ? { ...node, measured: size } : node;
      }),
    [nodes, movable, direction],
  );
  const changed: OnNodesChange<CanvasNode> = (changes) => {
    for (const change of changes.toArray()) {
      if (change.type === "dimensions" && change.dimensions)
        sizes.current.set(change.id, change.dimensions);
    }
    onNodesChange?.(changes);
  };
  return (
    <div
      style={{ height }}
      className="overflow-hidden rounded-control bg-sunken vx-no-handles"
      data-testid={testId}
      data-readonly={readonly ? "" : undefined}
    >
      <ReactFlow<CanvasNode>
        nodes={sized}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={changed}
        nodesDraggable={movable}
        nodesConnectable={false}
        edgesReconnectable={false}
        elementsSelectable={selectable}
        deleteKeyCode={null}
        onlyRenderVisibleElements={onlyVisible}
        edgesFocusable={edgesFocusable}
        // The page keeps scrolling past a graph, on a phone most of all.
        zoomOnScroll={false}
        preventScrolling={false}
        onInit={setCanvas}
        fitViewOptions={FIT}
        maxZoom={1.5}
        minZoom={0.2}
        proOptions={{ hideAttribution: false }}
        style={CANVAS_COLORS}
        forceColorMode={look}
        aria-label={label}
      >
        {children}
        <Background />
        <Controls
          showInteractive={false}
          onFitView={() => canvas?.fitView({ ...FIT, duration: glide(200) })}
        >
          {controls}
        </Controls>
      </ReactFlow>
    </div>
  );
}
