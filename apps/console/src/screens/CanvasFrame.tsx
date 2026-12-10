import {
  Background,
  ControlButton,
  Controls,
  type Edge,
  type OnNodesChange,
  ReactFlow,
  type ReactFlowInstance,
} from "@xyflow/react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { fitAcross, TOUCH_ZOOM } from "../flowCanvas.ts";
import { glide } from "../kit/motion.ts";
import { useLook } from "../theme.ts";
import { CANVAS_COLORS, type CanvasNode, edgeTypes, nodeTypes } from "./FlowCanvasParts.tsx";
import "@xyflow/react/dist/style.css";

/**
 * The read-only canvas's set-up, apart from what it draws (decision 0015, section 1): the one
 * `ReactFlow` with the cards and connections of `FlowCanvasParts.tsx`, the console's colours in
 * light and dark, the fit rules and the zoom controls. A flow's page and graph tab
 * (`FlowCanvas.tsx`) and a pipeline run's graph (`pipelines/PipelineRunPage.tsx`) are both built on
 * it, so the two graphs cannot drift apart (POLISH-013). The editor's canvas has its own, as it
 * makes connections, but its zoom controls and its fit are these (`CanvasControls`,
 * `readableView`, #549).
 */

/** Whole graph in view, never smaller than text can be read at: a long one is panned, not shrunk. */
export const FIT = { maxZoom: 1, minZoom: 0.7, padding: "10%" } as const;

/**
 * Where the canvas looks to show a graph whole: its whole drawing in view, at a zoom between
 * `FIT`'s, centred. A graph wider than the frame at the least zoom text can be read at (a long
 * one on a phone) is not shrunk past reading: drawn left to right it opens on its first column,
 * where what runs first is; drawn downwards and longer or wider than the frame it is as wide as the
 * screen, from its top (#159). The fit button of every canvas (`CanvasControls`), a pipeline
 * graph's opening and a flow editor's opening all look by it (#506, #549).
 */
export function readableView(
  bounds: { x: number; y: number; width: number; height: number },
  frame: { width: number; height: number },
  direction: "horizontal" | "vertical" = "horizontal",
  margin = 16,
  {
    top = margin,
    start,
  }: {
    /** Room kept above a graph drawn downwards: the editor's Add step button sits there. */
    top?: number;
    /**
     * The card a graph drawn left to right starts from. One too wide opens on it, at a zoom that
     * keeps it a touch target (`TOUCH_ZOOM`), as an editor's step is tapped to be changed.
     */
    start?: { x: number; y: number; height: number };
  } = {},
): { x: number; y: number; zoom: number } {
  const room = 1 - (2 * Number.parseFloat(FIT.padding)) / 100;
  const zoom = Math.min(
    FIT.maxZoom,
    Math.max(
      FIT.minZoom,
      Math.min(
        (frame.width * room) / Math.max(1, bounds.width),
        (frame.height * room) / Math.max(1, bounds.height),
      ),
    ),
  );
  const centred = {
    zoom,
    x: frame.width / 2 - (bounds.x + bounds.width / 2) * zoom,
    y: frame.height / 2 - (bounds.y + bounds.height / 2) * zoom,
  };
  // Drawn downwards it is read downwards: one longer than the frame opens from its top.
  if (direction === "vertical")
    return bounds.width * zoom <= frame.width - 2 * margin &&
      bounds.height * zoom <= frame.height - 2 * margin
      ? centred
      : fitAcross(bounds, frame, margin, top);
  if (bounds.width * zoom <= frame.width - 2 * margin) return centred;
  if (!start) return { ...centred, x: margin - bounds.x * zoom };
  const touch = Math.max(zoom, TOUCH_ZOOM);
  return {
    zoom: touch,
    x: margin - start.x * touch,
    y: frame.height / 2 - (start.y + start.height / 2) * touch,
  };
}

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
  const box = useRef<HTMLDivElement>(null);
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
      ref={box}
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
        <CanvasControls
          interactive={false}
          onFit={() => {
            if (!canvas) return;
            const frame = roomToFit(box.current);
            const drawn = canvas.getNodes();
            if (!frame || frame.width === 0 || drawn.length === 0)
              return void canvas.fitView({ ...FIT, duration: glide(200) });
            void canvas.setViewport(readableView(canvas.getNodesBounds(drawn), frame, direction), {
              duration: glide(200),
            });
          }}
        >
          {controls}
        </CanvasControls>
      </ReactFlow>
    </div>
  );
}

/**
 * The part of a canvas a fit looks into: all of it, or, under a half-open sheet over its foot
 * (`data-sheet-over="half"` on the box the sheet is in, a pipeline's graph or the flow editor on a
 * phone or a tablet), the room above the sheet, so a fit does not put the graph under it (#549).
 */
export function roomToFit(canvas: Element | null | undefined): DOMRect | undefined {
  const frame = canvas?.getBoundingClientRect();
  const holder = canvas?.closest('[data-sheet-over="half"]')?.getBoundingClientRect();
  if (!frame || !holder) return frame;
  const sheetTop = holder.top + holder.height / 2;
  if (sheetTop <= frame.top || sheetTop >= frame.bottom) return frame;
  return new DOMRect(frame.x, frame.y, frame.width, sheetTop - frame.top);
}

/**
 * A canvas's zoom controls: zoom in and out, and the fit, with more buttons after them (the map's).
 * xyflow's own fit button fits as well as calling back, and its fit, queued for the next render,
 * lands last, overriding a fit that keeps text readable (after a pinch it went to 0.37, #506): so
 * the fit is this button, which only calls `onFit`. Every canvas uses it, the read-only ones
 * through `CanvasFrame` and the flow editor's directly (#549), so none falls back on xyflow's.
 */
export function CanvasControls({
  onFit,
  interactive = true,
  children,
}: {
  /** Puts the graph in view, as `readableView` looks. */
  onFit: () => void;
  /** xyflow's lock button, which stops cards being moved: only where they can be. */
  interactive?: boolean;
  children?: ReactNode;
}) {
  return (
    <Controls showInteractive={interactive} showFitView={false}>
      <ControlButton
        className="react-flow__controls-fitview"
        onClick={onFit}
        aria-label="Fit View"
        title="Fit View"
      >
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 30" aria-hidden="true">
          <path d="M3.692 4.63c0-.53.4-.938.939-.938h5.215V0H4.708C2.13 0 0 2.054 0 4.63v5.216h3.692V4.631zM27.354 0h-5.2v3.692h5.17c.53 0 .984.4.984.939v5.215H32V4.631A4.624 4.624 0 0027.354 0zm.954 24.83c0 .532-.4.94-.939.94h-5.215v3.768h5.215c2.577 0 4.631-2.13 4.631-4.707v-5.139h-3.692v5.139zm-23.677.94c-.531 0-.939-.4-.939-.94v-5.138H0v5.139c0 2.577 2.13 4.707 4.708 4.707h5.138V25.77H4.631z" />
        </svg>
      </ControlButton>
      {children}
    </Controls>
  );
}
