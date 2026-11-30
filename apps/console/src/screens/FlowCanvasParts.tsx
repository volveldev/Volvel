import {
  BaseEdge,
  EdgeLabelRenderer,
  type EdgeProps,
  getBezierPath,
  Handle,
  type Node,
  type NodeProps,
  Position,
  useUpdateNodeInternals,
} from "@xyflow/react";
import {
  Braces,
  ClipboardCheck,
  Clock,
  GitBranch,
  Hourglass,
  type LucideIcon,
  Merge,
  OctagonX,
  Plus,
  Repeat,
  Reply,
  SlidersHorizontal,
  TriangleAlert,
  Workflow,
  Zap,
} from "lucide-react";
import { createContext, useContext, useEffect } from "react";
import {
  cardSize,
  DEFAULT_DIRECTION,
  describe,
  ERROR_PORT,
  type FlowDirection,
  type GraphNode,
  hasNamedPorts,
  KIND,
  onwardPorts,
  portsOf,
} from "../flowCanvas.ts";
import { type RunState, STATE_STROKE, StatePill } from "../kit/status.tsx";
import { outlineIcon } from "./builder/widgetIcons.ts";
import { KIND_MOTION, kindFamily, kindScope } from "./flow/kindFamily.ts";

/**
 * The flow canvas's pieces: a step's card and a connection. The editor draws them, and the
 * read-only views of a flow reuse them (POLISH-013). Which way they are drawn, what each step
 * did in a test and what is wrong with it come from the contexts below, not from props, because
 * the canvas library makes the cards and the edges itself.
 */

/** A step as the canvas holds it: its name, and what the manifest says of it. */
export type CanvasNode = Node<{ id: string; node: GraphNode & Record<string, unknown> }>;

/** Which way the flow is drawn. */
export const CanvasDirection = createContext<FlowDirection>(DEFAULT_DIRECTION);
/** What a script is called on the canvas, and its icon, by path. */
export const NodeLooks = createContext<ReadonlyMap<string, { label: string; icon?: string }>>(
  new Map(),
);
/** What each node did in the test being shown, by node. */
export const NodeRuns = createContext<ReadonlyMap<string, { state: RunState; took?: string }>>(
  new Map(),
);
/** How a connection is drawn in a run: strong when the run went down it, dashed and muted when it did not. One style for every canvas. */
export const EDGE_TAKEN = { stroke: "var(--vx-action)", strokeWidth: 2.5 } as const;
export const EDGE_NOT_TAKEN = {
  stroke: "var(--vx-ink-subtle)",
  strokeWidth: 1.5,
  strokeDasharray: "5 4",
} as const;
/**
 * The console's tokens for every color the canvas library paints with, so every canvas follows
 * light and dark from the console's look, not the system's (which xyflow 13 would follow).
 */
export const CANVAS_COLORS = {
  "--xy-background-color": "var(--vx-sunken)",
  "--xy-background-pattern-color": "var(--vx-line)",
  "--xy-edge-stroke": "var(--vx-ink-muted)",
  "--xy-edge-stroke-selected": "var(--vx-action)",
  "--xy-edge-label-color": "var(--vx-ink)",
  "--xy-edge-label-background-color": "var(--vx-surface)",
  "--xy-handle-background-color": "var(--vx-ink-muted)",
  "--xy-handle-border-color": "var(--vx-surface)",
  "--xy-minimap-background-color": "var(--vx-surface)",
  "--xy-minimap-mask-background-color": "color-mix(in srgb, var(--vx-canvas) 70%, transparent)",
  "--xy-minimap-node-background-color": "var(--vx-line)",
  "--xy-controls-button-background-color": "var(--vx-surface)",
  "--xy-controls-button-background-color-hover": "var(--vx-sunken)",
  "--xy-controls-button-color": "var(--vx-ink)",
  "--xy-controls-button-border-color": "var(--vx-line)",
  "--xy-attribution-background-color": "transparent",
  // Every other default of the library is a light-dark() pair that follows the system. These
  // are all the console's, so the canvas is dark when the console is, whatever the system is.
  "--xy-node-background-color": "var(--vx-raised)",
  "--xy-node-color": "var(--vx-ink)",
  "--xy-node-border": "1px solid var(--vx-line)",
  "--xy-node-boxshadow-hover": "0 1px 4px 1px color-mix(in srgb, var(--vx-ink) 14%, transparent)",
  "--xy-node-boxshadow-selected": "0 0 0 1px var(--vx-action)",
  "--xy-node-group-background-color": "transparent",
  "--xy-selection-background-color": "color-mix(in srgb, var(--vx-action) 8%, transparent)",
  "--xy-selection-border": "1px dotted var(--vx-action)",
  "--xy-connectionline-stroke": "var(--vx-ink-muted)",
  "--xy-controls-box-shadow": "0 0 2px 1px color-mix(in srgb, var(--vx-ink) 18%, transparent)",
  "--xy-controls-button-color-hover": "var(--vx-ink)",
  "--xy-minimap-mask-stroke-color": "var(--vx-line-strong)",
  "--xy-minimap-node-stroke-color": "var(--vx-line-strong)",
  "--xy-resize-background-color": "var(--vx-action)",
} as React.CSSProperties;

/** The steps a run did not reach, when a run is shown. */
export const NodeUnreached = createContext<ReadonlySet<string>>(new Set());
/** What is wrong with each step, in words, by node. */
export const NodeProblems = createContext<ReadonlyMap<string, string[]>>(new Map());
/** What the connections offer: the `+` that adds a step between their two ends. */
export const EdgeActions = createContext<{
  canAdd: boolean;
  /** `from` is the + that was pressed: the picker opens under it, and gives the focus back to it. */
  add: (edge: string, from?: HTMLElement) => void;
}>({ canAdd: false, add: () => {} });

/**
 * A connection being made by keyboard (#159): the step it leaves, by which way out, and the step
 * it would go to. The way out and the step are drawn with the focus ring, so the eye follows the keys.
 */
export const KeyConnect = createContext<
  { source: string; port: string; target?: string | undefined } | undefined
>(undefined);

/** What each kind of step is drawn with. */
const KIND_ICON: Record<string, LucideIcon> = {
  trigger: Zap,
  script: Braces,
  set: SlidersHorizontal,
  branch: GitBranch,
  foreach: Repeat,
  join: Merge,
  delay: Hourglass,
  approval: ClipboardCheck,
  subflow: Workflow,
  respond: Reply,
  fail: OctagonX,
};

/** The sides a step's connections use, by direction. The error path takes the side that is neither in nor out. */
const SIDES = {
  vertical: { in: Position.Top, out: Position.Bottom, error: Position.Right },
  horizontal: { in: Position.Left, out: Position.Right, error: Position.Bottom },
} as const;

/** What a step says it is: its description, or the kind when it has none yet. */
export function subtitleOf(node: GraphNode, label?: string): string {
  let what = label ?? "";
  if (!what) {
    try {
      what = describe(node);
    } catch {
      // A step not yet filled in has nothing to say about itself.
    }
  }
  return what || (KIND[node.type] ?? node.type);
}

/** The words a screen reader gets for a step: what it is, its name, what it does, whether it has a problem. */
export function cardName(
  id: string,
  node: GraphNode,
  subtitle: string,
  problems: readonly string[],
): string {
  // "quote, script, inventory/quote": the name first, as a person looking for a step reads it.
  return [
    id,
    (KIND[node.type] ?? node.type).toLowerCase(),
    subtitle === (KIND[node.type] ?? node.type) ? "" : subtitle,
    problems.length > 0 ? `${problems.length} problem${problems.length === 1 ? "" : "s"}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

export function FlowNodeCard({ data, selected, isConnectable }: NodeProps<CanvasNode>) {
  const { id, node } = data;
  const direction = useContext(CanvasDirection);
  const vertical = direction === "vertical";
  const side = SIDES[direction];
  const look = useContext(NodeLooks).get(String(node.script ?? ""));
  const ran = useContext(NodeRuns).get(id);
  const problems = useContext(NodeProblems).get(id) ?? [];
  const unreached = useContext(NodeUnreached).has(id);
  const keyed = useContext(KeyConnect);
  /** The way out a keyboard connection leaves by, when it leaves this step. */
  const keyPort = keyed?.source === id ? keyed.port : undefined;
  const keyTarget = keyed?.target === id;
  const ports = portsOf(node);
  const onward = onwardPorts(node);
  const named = hasNamedPorts(node);
  const size = cardSize(node, direction);
  const Icon = look?.icon ? outlineIcon(look.icon) : (KIND_ICON[node.type] ?? Clock);
  const subtitle = subtitleOf(node, look?.label);
  // React Flow measures a node's handles once. A case renamed makes new handle ids, and a
  // direction changed moves every handle: an edge to a handle it has not measured is not drawn
  // until a reload.
  const updateInternals = useUpdateNodeInternals();
  const handleKey = `${direction}\u0000${ports.map((port) => port.id).join("\u0000")}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is the trigger
  useEffect(() => {
    updateInternals(id);
  }, [id, handleKey, updateInternals]);
  const mark = problems.length;
  // Its kind's colour is quiet at rest and shows under the pointer, with the keyboard's focus
  // (on the node's wrapper, its parent) and while it is chosen (#218): its icon and the line that
  // says what it is.
  return (
    <div
      {...kindScope(kindFamily(node.type), selected)}
      className={`relative flex rounded-control border bg-raised text-ink [.dragging_&]:shadow-drag ${
        vertical ? "flex-col" : "flex-row"
      } ${selected ? "border-action ring-2 ring-action/30" : "border-line"} ${ran ? "border-2" : ""} ${ran?.state === "running" ? "animate-pulse motion-reduce:animate-none" : ""} ${
        unreached && !selected ? "border-dashed opacity-60" : ""
      } ${keyTarget ? "outline-2 outline-focus outline-offset-4 outline-dashed" : ""}`}
      style={{
        width: size.width,
        minHeight: size.height,
        ...(ran && !selected ? { borderColor: STATE_STROKE[ran.state] } : {}),
      }}
    >
      {node.type === "trigger" ? null : (
        <Handle type="target" position={side.in} isConnectable={isConnectable} />
      )}
      <div className="flex min-w-0 flex-1 items-start gap-2 px-3 py-2">
        <span
          className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-control bg-kind-soft text-kind ${KIND_MOTION}`}
        >
          <Icon size={14} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="min-w-0 truncate font-mono text-code font-semibold" title={id}>
              {id}
            </span>
            {mark > 0 ? (
              <span
                className="ml-auto inline-flex shrink-0 items-center gap-1 text-meta text-danger"
                title={problems.join("\n")}
                role="img"
                aria-label={`${mark} problem${mark === 1 ? "" : "s"}`}
              >
                <TriangleAlert size={14} aria-hidden />
                {mark}
              </span>
            ) : null}
          </div>
          <div className={`truncate text-meta text-kind ${KIND_MOTION}`} title={subtitle}>
            {subtitle}
          </div>
          {ran ? (
            <div className="mt-1 text-meta">
              <StatePill state={ran.state} detail={ran.took} />
            </div>
          ) : unreached ? (
            <div className="mt-1 text-meta text-ink-muted">Not reached</div>
          ) : null}
        </div>
      </div>
      {named ? (
        // The ways on of a step with more than one, each named, along the side the flow leaves by.
        <div
          className={`flex shrink-0 ${
            vertical
              ? "h-[26px] flex-row border-t border-line"
              : "w-[88px] flex-col border-l border-line"
          }`}
        >
          {onward.map((port) => (
            <div
              key={port.id}
              className={`relative flex min-h-0 min-w-0 flex-1 items-center justify-center px-1 text-meta text-ink-muted ${
                vertical ? "[&+&]:border-l [&+&]:border-line" : "[&+&]:border-t [&+&]:border-line"
              } ${keyPort === port.id ? "rounded-inner text-ink outline-2 outline-focus -outline-offset-2" : ""}`}
            >
              <span className="truncate" title={port.label}>
                {port.label}
              </span>
              <Handle
                id={port.id}
                type="source"
                position={side.out}
                title={port.label}
                isConnectable={isConnectable}
              />
            </div>
          ))}
        </div>
      ) : (
        onward.map((port) => (
          <Handle
            key={port.id}
            id={port.id}
            type="source"
            position={side.out}
            title="next"
            isConnectable={isConnectable}
            className={keyPort === port.id ? "vx-key-port" : undefined}
          />
        ))
      )}
      {ports
        .filter((port) => port.id === ERROR_PORT.id)
        .map((port) => (
          <Handle
            key={port.id}
            id={port.id}
            type="source"
            position={side.error}
            style={{ background: "var(--vx-danger)" }}
            title={port.label}
            isConnectable={isConnectable}
            className={keyPort === port.id ? "vx-key-port" : undefined}
          />
        ))}
    </div>
  );
}

export function FlowEdge({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  label,
  style,
  markerEnd,
  interactionWidth,
  sourceHandleId,
}: EdgeProps) {
  const actions = useContext(EdgeActions);
  const [path, midX, midY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });
  // A case's or an outcome's connection leaves a dot named on the card, as the boards draw it: the
  // word is not drawn again on the line, where it fell on the card's own (its name stays for a
  // screen reader). The error path's dot has no name on the card, so its line says "on error".
  const words = typeof label === "string" && !sourceHandleId?.startsWith("case:") ? label : "";
  // The `+` is on the middle of the connection. A word on it is drawn above the middle when the
  // connection runs sideways, and beside it when it runs down, so the two never cover one another.
  // The error path leaves by the side that is neither in nor out and loops back to its target, so
  // its word is drawn just outside the step, in the room beside it.
  const direction = useContext(CanvasDirection);
  const sideways = Math.abs(targetX - sourceX) > Math.abs(targetY - sourceY);
  const wordAt =
    sourcePosition === SIDES[direction].error
      ? sourcePosition === Position.Right
        ? `translate(0, -50%) translate(${sourceX + 12}px, ${sourceY}px)`
        : `translate(-50%, 0) translate(${sourceX}px, ${sourceY + 12}px)`
      : sideways
        ? `translate(-50%, calc(-100% - 14px)) translate(${midX}px, ${midY}px)`
        : `translate(14px, -50%) translate(${midX}px, ${midY}px)`;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        {...(style ? { style } : {})}
        {...(markerEnd ? { markerEnd } : {})}
        {...(interactionWidth ? { interactionWidth } : {})}
      />
      <EdgeLabelRenderer>
        {words ? (
          <div
            className="nodrag nopan pointer-events-none absolute max-w-[120px] truncate rounded-control bg-surface px-1 text-meta text-ink"
            // Over the connection, also when a chosen step lifts its connections above the rest.
            style={{ transform: wordAt, zIndex: 1001 }}
            title={words}
          >
            {words}
          </div>
        ) : null}
        {actions.canAdd ? (
          <button
            type="button"
            className="vx-edge-add nodrag nopan absolute grid size-6 place-items-center rounded-full border border-line-strong bg-raised text-ink-muted hover:border-action hover:text-action focus-visible:outline-2 focus-visible:outline-focus"
            style={{
              pointerEvents: "all",
              transform: `translate(-50%, -50%) translate(${midX}px, ${midY}px)`,
            }}
            aria-label={`Add a step between ${source} and ${target}`}
            title={`Add a step between ${source} and ${target}`}
            data-picker-opener
            onClick={(event) => actions.add(id, event.currentTarget)}
          >
            <Plus size={14} aria-hidden />
          </button>
        ) : null}
      </EdgeLabelRenderer>
    </>
  );
}

export const nodeTypes = { flow: FlowNodeCard };
export const edgeTypes = { flow: FlowEdge };
