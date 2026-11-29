import dagre from "@dagrejs/dagre";
import { Panel } from "@volvel/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { type RunState, STATE_STROKE, stateLabel } from "./kit/status.tsx";

export interface GraphNode {
  type: string;
  [field: string]: unknown;
}
export interface GraphEdge {
  from: string;
  to: string;
  output?: string;
  error?: boolean;
}
export type Positions = Record<string, { x: number; y: number }>;

/** How far an arrow key moves a step, by key. */
const NUDGE: Record<string, [number, number]> = {
  ArrowLeft: [-16, 0],
  ArrowRight: [16, 0],
  ArrowUp: [0, -16],
  ArrowDown: [0, 16],
};
const WIDTH = 176;
const HEIGHT = 54;
/** The most characters a label shows before it is cut (the whole of it is in the node's title). */
const MOST = 44;

/** The text a node draws: its name, and what it is. */
function words(id: string, node: GraphNode): { head: string; sub: string } {
  let what = "";
  try {
    what = describe(node);
  } catch {
    // A step that is not yet filled in has nothing to say about itself.
  }
  const sub = [KIND[node.type] ?? node.type, what].filter(Boolean).join(": ");
  return { head: id, sub };
}
const cut = (text: string) => (text.length > MOST ? `${text.slice(0, MOST - 1)}…` : text);

/** As wide as its longer line needs, never narrower than the plain node. */
function widthOf(id: string, node: GraphNode): number {
  const { head, sub } = words(id, node);
  const need = 28 + Math.max(cut(head).length * 7.9, cut(sub).length * 6.9);
  return Math.max(WIDTH, Math.ceil(need));
}

function readTypeScale(): number {
  if (typeof window === "undefined" || !window.matchMedia) return 16 / 14;
  if (window.matchMedia("(min-width: 3840px)").matches) return 20 / 14;
  if (window.matchMedia("(min-width: 2560px)").matches) return 18 / 14;
  return 16 / 14;
}

/**
 * The console's type scale (16, 18, 20 px body over the 14 px the roles are written for), from
 * the same two breakpoints as `type-scale.css`. The drawing is in its own units and is shown
 * this much larger, so its text keeps pace with the page's.
 */
function useTypeScale(): number {
  const [scale, setScale] = useState(readTypeScale);
  useEffect(() => {
    const queries = ["(min-width: 2560px)", "(min-width: 3840px)"].map((q) =>
      window.matchMedia?.(q),
    );
    const update = () => setScale(readTypeScale());
    for (const q of queries) q?.addEventListener?.("change", update);
    update();
    return () => {
      for (const q of queries) q?.removeEventListener?.("change", update);
    };
  }, []);
  return scale;
}

/** What each kind of node is called on the canvas. */
const KIND: Record<string, string> = {
  trigger: "Trigger",
  script: "Script",
  set: "Set values",
  branch: "Branch",
  foreach: "For each",
  join: "Join",
  delay: "Delay",
  approval: "Approval",
  subflow: "Sub-flow",
  respond: "Answer",
  fail: "Fail",
};

export function describe(node: GraphNode): string {
  if (node.type === "trigger") {
    const trigger = node.trigger as { type: string; cron?: string; event?: string; title?: string };
    if (trigger.type === "form") return `Form: ${trigger.title ?? ""}`;
    return (
      trigger.cron ?? trigger.event ?? `${trigger.type[0]?.toUpperCase()}${trigger.type.slice(1)}`
    );
  }
  if (typeof node.script === "string") return node.script;
  if (typeof node.flow === "string") return node.flow;
  if (Array.isArray(node.allow)) return `One of ${node.allow.length}, chosen by the data`;
  if (node.type === "delay")
    return typeof node.until === "string" ? `until ${node.until}` : `${node.seconds} s`;
  if (node.type === "approval") return String(node.title);
  if (node.type === "respond") return `Answers ${node.status ?? 200}`;
  return "";
}

/** A status changes a node's outline, never its fill, so the label stays readable. */
/** Lays the graph out left to right. Used for every node that has no saved position. */
export function autoLayout(nodes: Record<string, GraphNode>, edges: GraphEdge[]): Positions {
  const graph = new dagre.graphlib.Graph();
  // The words on the connections (a case's name, "on error") sit between two steps and need room.
  const longest = Math.max(
    0,
    ...edges.map((edge) => (edge.error ? "on error" : (edge.output ?? "")).length),
  );
  const ranksep = Math.max(64, longest * 8 + 40);
  graph.setGraph({ rankdir: "LR", nodesep: 28, ranksep, marginx: 16, marginy: 16 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const id of Object.keys(nodes).sort())
    graph.setNode(id, { width: widthOf(id, nodes[id] as GraphNode), height: HEIGHT });
  for (const edge of edges) {
    if (nodes[edge.from] && nodes[edge.to]) graph.setEdge(edge.from, edge.to);
  }
  dagre.layout(graph);
  return Object.fromEntries(
    Object.keys(nodes).map((id) => {
      const placed = graph.node(id);
      return [
        id,
        {
          x: Math.round(placed.x - widthOf(id, nodes[id] as GraphNode) / 2),
          y: Math.round(placed.y - HEIGHT / 2),
        },
      ];
    }),
  );
}

export interface FlowGraphProps {
  nodes: Record<string, GraphNode>;
  edges: GraphEdge[];
  /** Saved positions. Nodes without one are laid out automatically. */
  layout: Positions;
  /** A state per node, when showing a run. */
  statuses?: Record<string, RunState>;
  selected?: string | undefined;
  onSelect?: (node: string) => void;
  /** Called with every node's position after one is dragged. Omit to make the graph fixed. */
  onMove?: (positions: Positions) => void;
}

/** A flow drawn as a graph. Reading it needs no mouse: every node is a button. */
export function FlowGraph({
  nodes,
  edges,
  layout,
  statuses,
  selected,
  onSelect,
  onMove,
}: FlowGraphProps) {
  const automatic = useMemo(() => autoLayout(nodes, edges), [nodes, edges]);
  const [moved, setMoved] = useState<Positions>({});
  const positions: Positions = { ...automatic, ...layout, ...moved };
  const drag = useRef<{ id: string; dx: number; dy: number; moved: boolean } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  // A graph that cannot be moved opens fitted to its frame, so a wide flow is seen whole. One that
  // can be moved is fitted too where the screen is wide, and keeps its true size, scrolled, on a
  // phone or a tablet, where fitting would shrink its text past reading. A drag is measured
  // against the size it is shown at, so it lands where the pointer is either way.
  const [fitted, setFitted] = useState(() => !onMove || window.innerWidth >= 1024);

  const scale = useTypeScale();
  const ids = Object.keys(nodes).filter((id) => positions[id]);
  const wide = (id: string) => widthOf(id, nodes[id] as GraphNode);
  const width = Math.max(...ids.map((id) => (positions[id]?.x ?? 0) + wide(id)), 320) + 24;
  const height = Math.max(...ids.map((id) => (positions[id]?.y ?? 0) + HEIGHT), 120) + 24;

  const point = (event: { clientX: number; clientY: number }) => {
    const box = svg.current?.getBoundingClientRect();
    // The drawing's units to the screen's: the type scale, less what fitting it to its frame took off.
    const shown = box?.width ? box.width / width : scale;
    return {
      x: (event.clientX - (box?.left ?? 0)) / shown,
      y: (event.clientY - (box?.top ?? 0)) / shown,
    };
  };

  return (
    <Panel as="div" className="relative overflow-auto">
      {onMove ? null : (
        <button
          type="button"
          onClick={() => setFitted((on) => !on)}
          className="absolute top-2 right-2 z-10 rounded-control border border-line bg-raised px-2 py-0.5 text-meta text-ink-muted hover:text-ink"
        >
          {fitted ? "Actual size" : "Fit to view"}
        </button>
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: an SVG is grouped by role, it has no fieldset */}
      <svg
        ref={svg}
        viewBox={`0 0 ${width} ${height}`}
        {...(fitted
          ? {
              width: "100%",
              preserveAspectRatio: "xMidYMin meet",
              style: {
                maxWidth: width * scale,
                maxHeight: "70vh",
                display: "block",
                margin: "0 auto",
              },
            }
          : { width: width * scale, height: height * scale })}
        role="group"
        aria-label="Flow graph"
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current) return;
          const at = point(event);
          current.moved = true;
          setMoved((existing) => ({
            ...existing,
            [current.id]: {
              x: Math.max(0, Math.round(at.x - current.dx)),
              y: Math.max(0, Math.round(at.y - current.dy)),
            },
          }));
        }}
        onPointerUp={() => {
          const current = drag.current;
          drag.current = null;
          if (current?.moved) onMove?.({ ...automatic, ...layout, ...moved });
        }}
        onPointerLeave={() => {
          drag.current = null;
        }}
      >
        <defs>
          <marker
            id="arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--vx-ink-muted)" />
          </marker>
          <marker
            id="arrow-error"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--vx-danger)" />
          </marker>
        </defs>
        {edges.map((edge) => {
          const from = positions[edge.from];
          const to = positions[edge.to];
          if (!from || !to) return null;
          const [x1, y1, x2, y2] = [
            from.x + wide(edge.from),
            from.y + HEIGHT / 2,
            to.x,
            to.y + HEIGHT / 2,
          ];
          const bend = Math.max(32, Math.abs(x2 - x1) / 2);
          const label = edge.error ? "on error" : edge.output;
          // In a run, the way it went is drawn strong and the rest recedes.
          const reached = (id: string) => {
            const status = statuses?.[id];
            return status !== undefined && status !== "skipped";
          };
          const taken = statuses ? reached(edge.from) && reached(edge.to) : undefined;
          return (
            <g key={`${edge.from}-${edge.to}-${edge.output ?? ""}-${edge.error ? "e" : ""}`}>
              <path
                d={`M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`}
                fill="none"
                stroke={
                  edge.error
                    ? "var(--vx-danger)"
                    : taken
                      ? "var(--vx-action)"
                      : "var(--vx-ink-muted)"
                }
                strokeWidth={taken ? 2 : 1.5}
                strokeDasharray={edge.error || taken === false ? "5 4" : undefined}
                opacity={taken === false ? 0.4 : 1}
                markerEnd={edge.error ? "url(#arrow-error)" : "url(#arrow)"}
              >
                <title>
                  {`${edge.from} to ${edge.to}${label ? `, ${label}` : ""}${
                    taken === undefined ? "" : taken ? ", taken in this run" : ", not taken"
                  }`}
                </title>
              </path>
              {label ? (
                <text
                  x={(x1 + x2) / 2}
                  y={(y1 + y2) / 2 - 6}
                  textAnchor="middle"
                  fontSize="12"
                  fill={edge.error ? "var(--vx-danger)" : "var(--vx-ink-muted)"}
                  style={{ paintOrder: "stroke", stroke: "var(--vx-surface)", strokeWidth: 4 }}
                >
                  {label}
                </text>
              ) : null}
            </g>
          );
        })}
        {ids.map((id) => {
          const node = nodes[id] as GraphNode;
          const at = positions[id] as { x: number; y: number };
          const state = statuses?.[id];
          const look = state
            ? { stroke: STATE_STROKE[state] ?? "var(--vx-ink-muted)", label: stateLabel(state) }
            : undefined;
          const isSelected = selected === id;
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: the role is a button, a group or an image by what the graph can do, and the handlers only run when it is one that acts
            <g
              key={id}
              transform={`translate(${at.x} ${at.y})`}
              role={onSelect ? "button" : onMove ? "group" : "img"}
              tabIndex={onSelect || onMove ? 0 : undefined}
              // The ring below shows where keyboard focus is; the browser's own outline does not fit an SVG shape.
              className="group outline-none"
              {...(onSelect ? { "aria-pressed": isSelected } : {})}
              aria-label={`${KIND[node.type] ?? node.type} ${id}${look ? `, ${look.label}` : ""}`}
              style={{ cursor: onMove ? "grab" : onSelect ? "pointer" : "default" }}
              onPointerDown={(event) => {
                if (!onMove) return;
                const start = point(event);
                drag.current = { id, dx: start.x - at.x, dy: start.y - at.y, moved: false };
              }}
              onClick={() => onSelect?.(id)}
              onKeyDown={(event) => {
                if (onSelect && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  onSelect(id);
                }
                // The arrows arrange a step without a pointer.
                const step = NUDGE[event.key];
                if (onMove && step) {
                  event.preventDefault();
                  const next = {
                    x: Math.max(0, at.x + step[0]),
                    y: Math.max(0, at.y + step[1]),
                  };
                  setMoved((existing) => ({ ...existing, [id]: next }));
                  onMove({ ...automatic, ...layout, ...moved, [id]: next });
                }
              }}
            >
              <rect
                className="hidden group-focus-visible:block"
                x={-7}
                y={-7}
                width={wide(id) + 14}
                height={HEIGHT + 14}
                rx={node.type === "trigger" ? (HEIGHT + 14) / 2 : 12}
                fill="none"
                stroke="var(--vx-focus)"
                strokeWidth={2.5}
              />
              {isSelected ? (
                <g stroke="var(--vx-action)" strokeWidth="2" fill="none">
                  <polyline points="-5,5 -5,-5 5,-5" />
                  <polyline
                    points={`${wide(id) + 5},${HEIGHT - 5} ${wide(id) + 5},${HEIGHT + 5} ${wide(id) - 5},${HEIGHT + 5}`}
                  />
                </g>
              ) : null}
              <rect
                opacity={statuses && !state ? 0.5 : 1}
                width={wide(id)}
                height={HEIGHT}
                rx={node.type === "trigger" ? HEIGHT / 2 : 8}
                fill={state === "skipped" ? "var(--vx-canvas)" : "var(--vx-surface)"}
                stroke={isSelected ? "var(--vx-action)" : (look?.stroke ?? "var(--vx-line)")}
                strokeWidth={isSelected ? 3 : look ? 2.5 : 1.5}
                strokeDasharray={state === "skipped" ? "4 3" : undefined}
              />
              <title>{`${words(id, node).head}, ${words(id, node).sub}`}</title>
              <text x={14} y={22} fontSize="13" fontWeight="600" fill="var(--vx-ink)">
                {cut(words(id, node).head)}
              </text>
              <text x={14} y={40} fontSize="12" fill="var(--vx-ink-muted)">
                {cut(words(id, node).sub)}
              </text>
              {look ? (
                <circle cx={wide(id) - 14} cy={16} r={5} fill={look.stroke}>
                  <title>{look.label}</title>
                </circle>
              ) : null}
            </g>
          );
        })}
      </svg>
    </Panel>
  );
}
