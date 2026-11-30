import {
  Background,
  Controls,
  type Edge,
  type NodeChange,
  ReactFlow,
  type ReactFlowInstance,
  useNodesInitialized,
  useReactFlow,
} from "@xyflow/react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  autoLayout,
  cardSize,
  type FlowDirection,
  firstOf,
  type GraphEdge,
  type GraphNode,
  type Positions,
} from "../flowCanvas.ts";
import { glide } from "../kit/motion.ts";
import { type RunState, stateLabel } from "../kit/status.tsx";
import { useLook } from "../theme.ts";
import {
  CanvasDirection,
  type CanvasNode,
  cardName,
  EDGE_NOT_TAKEN,
  EDGE_TAKEN,
  edgeTypes,
  NodeLooks,
  NodeProblems,
  NodeRuns,
  NodeUnreached,
  nodeTypes,
  subtitleOf,
} from "./FlowCanvasParts.tsx";
import type { FlowRunDetail } from "./Flows.tsx";
import { type Route, readRun } from "./flow/runState.ts";
import "@xyflow/react/dist/style.css";

/**
 * The flow canvas as the flow's own page and a run's Graph tab show it: the editor's cards,
 * connections, direction and theme, read-only (no new connections, no `+`, no delete key). A
 * page that passes `onMove` lets a step be moved, by pointer or by the arrow keys, and is told
 * where every step now is. A page that passes `onSelect` lets a step be chosen, with a click or
 * Enter. One drawing of a flow in every place a person meets it (POLISH-013).
 */

/** Whole flow in view, never smaller than text can be read at: a long flow is panned, not shrunk. */
const FIT = { maxZoom: 1, minZoom: 0.7, padding: "10%" } as const;
/** How long after the last move the new arrangement is handed on, so a held arrow key is one save. */
const SETTLE = 500;

/** The console's tokens for every color the canvas library paints with, so it follows light and dark. */
const COLORS = {
  "--xy-background-color": "var(--vx-sunken)",
  "--xy-background-pattern-color": "var(--vx-line)",
  "--xy-edge-stroke": "var(--vx-ink-muted)",
  "--xy-edge-stroke-selected": "var(--vx-action)",
  "--xy-edge-label-color": "var(--vx-ink)",
  "--xy-edge-label-background-color": "var(--vx-surface)",
  "--xy-handle-background-color": "var(--vx-ink-muted)",
  "--xy-handle-border-color": "var(--vx-surface)",
  "--xy-controls-button-background-color": "var(--vx-surface)",
  "--xy-controls-button-background-color-hover": "var(--vx-sunken)",
  "--xy-controls-button-color": "var(--vx-ink)",
  "--xy-controls-button-border-color": "var(--vx-line)",
  "--xy-attribution-background-color": "transparent",
  "--xy-node-background-color": "var(--vx-raised)",
  "--xy-node-color": "var(--vx-ink)",
  "--xy-node-border": "1px solid var(--vx-line)",
  "--xy-node-boxshadow-hover": "0 1px 4px 1px color-mix(in srgb, var(--vx-ink) 14%, transparent)",
  "--xy-node-boxshadow-selected": "0 0 0 1px var(--vx-action)",
  "--xy-node-group-background-color": "transparent",
  "--xy-connectionline-stroke": "var(--vx-ink-muted)",
  "--xy-controls-box-shadow": "0 0 2px 1px color-mix(in srgb, var(--vx-ink) 18%, transparent)",
  "--xy-controls-button-color-hover": "var(--vx-ink)",
} as React.CSSProperties;

/** The handle a connection leaves by: the manifest's `next`, `case:<name>` or `error`. */
const handleOf = (edge: GraphEdge) =>
  edge.error ? "error" : edge.output ? `case:${edge.output}` : "next";

/**
 * The connections as drawn. With a run, the ones it went down are drawn strong and the others
 * recede; only how they are drawn.
 */
export function drawnConnections(
  edges: GraphEdge[],
  runs: ReadonlyMap<string, { state: RunState }> | undefined,
  /** The run as read against the graph: where it goes, its rule decides which were taken. */
  routes?: ReadonlyMap<string, Route>,
): Edge[] {
  return edges.map((edge, index) => {
    const sourceHandle = handleOf(edge);
    const label = edge.error ? "on error" : edge.output;
    const from = runs?.get(edge.from);
    const to = runs?.get(edge.to);
    const id = `e${index}-${edge.from}-${edge.to}-${edge.output ?? ""}-${edge.error ? "error" : ""}`;
    const route = routes?.get(id);
    const taken =
      routes !== undefined
        ? route === "taken"
          ? true
          : route === "dead"
            ? false
            : undefined
        : runs === undefined
          ? undefined
          : Boolean(
              from &&
                to &&
                to.state !== "skipped" &&
                (sourceHandle === "error" ? from.state === "failed" : from.state !== "failed"),
            );
    return {
      id,
      type: "flow",
      source: edge.from,
      target: edge.to,
      sourceHandle,
      ...(label ? { label } : {}),
      style: {
        ...(edge.error ? { strokeDasharray: "4 3" } : {}),
        ...(taken === true ? EDGE_TAKEN : {}),
        ...(taken === false ? EDGE_NOT_TAKEN : {}),
      },
      ariaLabel: `${edge.from} to ${edge.to}${label ? `, ${label}` : ""}${
        taken === undefined ? "" : taken ? ", taken in this run" : ", not taken"
      }`,
    };
  });
}

/**
 * Opens the canvas: the whole flow in view when it fits at a size text can be read at. A flow
 * that does not (a long one on a phone) opens at that size on the step it starts from, and is
 * panned from there, rather than showing the middle of it.
 */
function OpensAtTheStart({
  first,
  direction,
}: {
  first: string | undefined;
  direction: FlowDirection;
}) {
  const flow = useReactFlow();
  const ready = useNodesInitialized();
  const done = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: opened once, when the cards are measured
  useEffect(() => {
    if (!ready || done.current) return;
    done.current = true;
    const box = flow.getNodesBounds(flow.getNodes());
    const view = document.querySelector(".react-flow")?.getBoundingClientRect();
    const start = first ? flow.getNode(first) : undefined;
    if (!view || !start) return void flow.fitView(FIT);
    const share = 1.2;
    const fits =
      Math.min(view.width / (box.width * share), view.height / (box.height * share)) >= FIT.minZoom;
    if (fits) return void flow.fitView(FIT);
    const zoom = FIT.minZoom;
    const width = start.measured?.width ?? 232;
    const height = start.measured?.height ?? 60;
    void flow.setViewport({
      zoom,
      x:
        direction === "vertical"
          ? view.width / 2 - (start.position.x + width / 2) * zoom
          : 16 - start.position.x * zoom,
      y:
        direction === "vertical"
          ? 16 - start.position.y * zoom
          : view.height / 2 - (start.position.y + height / 2) * zoom,
    });
  }, [ready]);
  return null;
}

export interface FlowCanvasProps {
  nodes: Record<string, GraphNode>;
  edges: GraphEdge[];
  /** Saved positions. Steps without one are laid out automatically. */
  layout: Positions;
  /** Which way the flow is drawn. */
  direction: FlowDirection;
  /** What each step did, when a run is shown. A step with none was not reached. */
  statuses?: Record<string, RunState>;
  /** The run being shown, when there is one: its record decides which connections were taken. */
  run?: FlowRunDetail | undefined;
  selected?: string | undefined;
  /** Chosen with a click or Enter. Absent, steps cannot be chosen. */
  onSelect?: (node: string) => void;
  /** Called with every step's position after steps are moved. Absent, the steps are fixed. */
  onMove?: (positions: Positions) => void;
  /** What is wrong with each step, by step. */
  problems?: ReadonlyMap<string, string[]>;
}

const NO_LOOKS = new Map<string, { label: string; icon?: string }>();
const NO_PROBLEMS = new Map<string, string[]>();

export function FlowCanvas({
  nodes,
  edges,
  layout,
  direction,
  statuses,
  run,
  selected,
  onSelect,
  onMove,
  problems = NO_PROBLEMS,
}: FlowCanvasProps) {
  const look = useLook();
  const automatic = useMemo(() => autoLayout(nodes, edges, direction), [nodes, edges, direction]);
  const [moved, setMoved] = useState<Positions>({});
  const positions: Positions = useMemo(
    () => ({ ...automatic, ...layout, ...moved }),
    [automatic, layout, moved],
  );
  const latest = useRef(positions);
  latest.current = positions;
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(settle.current), []);
  const [canvas, setCanvas] = useState<ReactFlowInstance>();
  // A step must be chosen before the arrow keys move it, so a canvas that moves steps lets them
  // be chosen even where the page does not ask which.
  const [picked, setPicked] = useState<string>();
  const chosen = onSelect ? selected : picked;

  const runs = useMemo(
    () =>
      statuses
        ? new Map(Object.entries(statuses).map(([id, state]) => [id, { state }] as const))
        : new Map<string, { state: RunState }>(),
    [statuses],
  );
  const reading = useMemo(
    () => (run ? readRun(run, Object.keys(nodes), drawnConnections(edges, undefined)) : undefined),
    [run, nodes, edges],
  );
  const unreached = useMemo(
    () =>
      reading
        ? reading.notReached
        : new Set(statuses ? Object.keys(nodes).filter((id) => !(id in statuses)) : []),
    [nodes, statuses, reading],
  );
  const drawn = useMemo(
    () => drawnConnections(edges, statuses ? runs : undefined, reading?.routes),
    [edges, runs, statuses, reading],
  );
  const shown: CanvasNode[] = useMemo(
    () =>
      Object.keys(nodes)
        .filter((id) => positions[id])
        .map((id) => {
          const node = nodes[id] as GraphNode & Record<string, unknown>;
          const state = statuses?.[id];
          return {
            id,
            type: "flow",
            position: positions[id] as { x: number; y: number },
            data: { id, node },
            selected: chosen === id,
            ariaLabel: [
              cardName(id, node, subtitleOf(node), problems.get(id) ?? []),
              statuses ? (state ? stateLabel(state) : "Not reached") : "",
            ]
              .filter(Boolean)
              .join(", "),
          };
        }),
    [nodes, positions, chosen, statuses, problems],
  );

  const changed = (changeset: { toArray: () => NodeChange[] }) => {
    const changes = changeset.toArray();
    let stopped = false;
    const next: Positions = {};
    for (const change of changes) {
      if (change.type === "position" && change.position && onMove) {
        next[change.id] = {
          x: Math.round(change.position.x),
          y: Math.round(change.position.y),
        };
        if (!change.dragging) stopped = true;
      } else if (change.type === "select" && change.selected) {
        setPicked(change.id);
        onSelect?.(change.id);
      } else if (change.type === "select") {
        setPicked((was) => (was === change.id ? undefined : was));
      }
    }
    if (Object.keys(next).length === 0) return;
    setMoved((existing) => ({ ...existing, ...next }));
    // A drag is saved when it ends; an arrow key is a move that ends at once, and a held key is one save.
    if (stopped) {
      clearTimeout(settle.current);
      settle.current = setTimeout(() => {
        // The state has not rendered yet when the move ends: read it after it has.
        onMove?.({ ...latest.current, ...next });
      }, SETTLE);
    }
  };

  // As tall as the flow is, with room around it, so a short flow is not a small drawing in a large frame.
  const extent = shown.map((one) => ({
    top: one.position.y,
    bottom: one.position.y + cardSize(one.data.node, direction).height,
  }));
  const tall = extent.length
    ? Math.max(...extent.map((one) => one.bottom)) - Math.min(...extent.map((one) => one.top))
    : 0;
  const height = Math.min(640, Math.max(300, Math.round(tall * 1.25 + 56)));

  if (shown.length === 0) {
    return (
      <p className="m-0 rounded-control border border-line bg-sunken p-4 text-body-sm text-ink-muted">
        This flow has no steps yet.
      </p>
    );
  }

  return (
    <div
      style={{ height }}
      className="overflow-hidden rounded-control bg-sunken vx-no-handles"
      data-testid="flow-canvas"
      data-readonly={onMove ? undefined : ""}
    >
      <CanvasDirection.Provider value={direction}>
        <NodeLooks.Provider value={NO_LOOKS}>
          <NodeProblems.Provider value={problems}>
            <NodeRuns.Provider value={runs}>
              <NodeUnreached.Provider value={unreached}>
                <ReactFlow
                  nodes={shown}
                  edges={drawn}
                  nodeTypes={nodeTypes}
                  edgeTypes={edgeTypes}
                  onNodesChange={changed}
                  nodesDraggable={onMove !== undefined}
                  nodesConnectable={false}
                  edgesReconnectable={false}
                  elementsSelectable={onSelect !== undefined || onMove !== undefined}
                  deleteKeyCode={null}
                  // The page keeps scrolling past a graph, on a phone most of all.
                  zoomOnScroll={false}
                  preventScrolling={false}
                  onInit={setCanvas}
                  fitViewOptions={FIT}
                  maxZoom={1.5}
                  minZoom={0.2}
                  proOptions={{ hideAttribution: false }}
                  style={COLORS}
                  forceColorMode={look}
                  aria-label="The flow"
                >
                  <OpensAtTheStart
                    first={firstOf(
                      shown.map((one) => ({ id: one.id, position: one.position })),
                      edges.map((edge) => ({ target: edge.to })),
                      direction,
                    )}
                    direction={direction}
                  />
                  <Background />
                  <Controls
                    showInteractive={false}
                    onFitView={() => canvas?.fitView({ ...FIT, duration: glide(200) })}
                  />
                </ReactFlow>
              </NodeUnreached.Provider>
            </NodeRuns.Provider>
          </NodeProblems.Provider>
        </NodeLooks.Provider>
      </CanvasDirection.Provider>
    </div>
  );
}
