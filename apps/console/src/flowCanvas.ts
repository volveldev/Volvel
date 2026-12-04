import dagre from "@dagrejs/dagre";
import { APPROVAL_OUTCOME_WORDS, APPROVAL_OUTCOMES } from "@volvel/manifest";

/**
 * What the flow canvas draws, apart from React: how a step is described, which ports it has,
 * how big its card is, and where the steps go. The editor's canvas, and the read-only graph
 * until it is replaced by that canvas, both read from here (POLISH-013).
 */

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

/** Which way a flow is drawn. A flow that does not say reads as horizontal. */
export type FlowDirection = "vertical" | "horizontal";
export const DEFAULT_DIRECTION: FlowDirection = "horizontal";
/** The direction a flow made now is drawn in. */
export const NEW_FLOW_DIRECTION: FlowDirection = "vertical";
export const directionOf = (value: unknown): FlowDirection =>
  value === "vertical" || value === "horizontal" ? value : DEFAULT_DIRECTION;

/** The name of the branch's last case, the one a connection takes when no other does. */
export const OTHERWISE = "otherwise";

/** What each kind of node is called on the canvas. */
export const KIND: Record<string, string> = {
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

/**
 * A place on a step where a connection leaves it. The id is the connection's whole contract with
 * the manifest: `next`, `case:<name>` (the connection's `output`) and `error`.
 */
export interface Port {
  id: string;
  label: string;
}

/**
 * The ports of each kind of step that has more than the one way on: a list of named ports, in the
 * order they are drawn. Another kind with named outcomes is added here and nowhere else.
 */
const NAMED_PORTS: Record<string, (node: GraphNode) => Port[]> = {
  // A branch: one port per case, and the one for when none holds.
  branch: (node) => [
    ...((node.cases as { name: string }[] | undefined) ?? []).map((one) => ({
      id: `case:${one.name}`,
      label: one.name,
    })),
    { id: `case:${OTHERWISE}`, label: OTHERWISE },
  ],
  // An approval leaves by what was decided, each an edge like a branch's case; the error path
  // is for a real failure.
  approval: () =>
    APPROVAL_OUTCOMES.map((outcome) => ({
      id: `case:${outcome}`,
      label: APPROVAL_OUTCOME_WORDS[outcome],
    })),
};
/** The kinds that go on to nothing after. */
const ENDS = new Set(["fail"]);
/** The kinds that cannot fail in a way an error path would take. */
const NO_ERROR_PATH = new Set(["trigger", "join", "delay"]);
/** A wait until a moment fails when its expression does not give one, so it has an error path; a wait for a time cannot fail. */
const canFail = (node: GraphNode) =>
  !NO_ERROR_PATH.has(node.type) || (node.type === "delay" && typeof node.until === "string");

export const ERROR_PORT: Port = { id: "error", label: "on error" };

/** Every port a step has for connections leaving it, the error path last. */
export function portsOf(node: GraphNode): Port[] {
  if (ENDS.has(node.type)) return [];
  const out = NAMED_PORTS[node.type]?.(node) ?? [{ id: "next", label: "" }];
  // A condition that cannot be worked out fails a branch step, so it has an error path too.
  return canFail(node) ? [...out, ERROR_PORT] : out;
}
/** The ports a step goes on by, not counting the error path. */
export const onwardPorts = (node: GraphNode): Port[] =>
  portsOf(node).filter((port) => port.id !== ERROR_PORT.id);
/** Whether the onward ports carry words: a step with one plain way on has none to show. */
export const hasNamedPorts = (node: GraphNode): boolean =>
  onwardPorts(node).some((port) => port.label !== "");

/** The size of a step's card in the drawing's units, by direction. One source for the card and the layout. */
export const CARD_WIDTH = 232;
export const CARD_HEIGHT = 60;
/** What a named port takes along the side it is drawn on. */
export const PORT_ALONG = { vertical: 96, horizontal: 26 } as const;
/** The strip of named ports along the out side of a card. */
export const PORT_STRIP = { vertical: 26, horizontal: 88 } as const;

/**
 * A pipeline's cards (decision 0015): a model above its derived table, a table it reads (the
 * plain half), and a folder collapsed into one card. As wide as a step's, so the two graphs read
 * alike.
 */
export const PIPELINE_CARD = {
  model: { width: CARD_WIDTH, height: 124 },
  input: { width: CARD_WIDTH, height: 60 },
  folder: { width: CARD_WIDTH, height: 88 },
} as const;

export function cardSize(
  node: GraphNode,
  direction: FlowDirection,
): { width: number; height: number } {
  const pipeline = Object.hasOwn(PIPELINE_CARD, node.type)
    ? PIPELINE_CARD[node.type as keyof typeof PIPELINE_CARD]
    : undefined;
  if (pipeline) return pipeline;
  const count = hasNamedPorts(node) ? onwardPorts(node).length : 0;
  if (direction === "vertical") {
    return {
      width: Math.max(CARD_WIDTH, count * PORT_ALONG.vertical),
      height: CARD_HEIGHT + (count > 0 ? PORT_STRIP.vertical : 0),
    };
  }
  return {
    width: CARD_WIDTH + (count > 0 ? PORT_STRIP.horizontal : 0),
    height: Math.max(CARD_HEIGHT, count * PORT_ALONG.horizontal + 8),
  };
}

/** The room between two ranks of steps in a drawing, at least. */
const MIN_RANK = { vertical: 76, horizontal: 88 } as const;

/**
 * Lays the graph out, top to bottom or left to right. Used for every node that has no saved
 * position, and by "Tidy up". Where a step has several ways on, its targets are ordered as its
 * ports are, so that connections do not cross where they need not.
 */
export function autoLayout(
  nodes: Record<string, GraphNode>,
  edges: GraphEdge[],
  direction: FlowDirection = DEFAULT_DIRECTION,
  sizeOf: (id: string, node: GraphNode) => { width: number; height: number } = (_id, node) =>
    cardSize(node, direction),
): Positions {
  // The words on the connections (a case's name, "on error") sit between two steps and need room.
  const longest = Math.max(
    0,
    ...edges.map((edge) => (edge.error ? "on error" : (edge.output ?? "")).length),
  );
  const between =
    direction === "vertical" ? MIN_RANK.vertical : Math.max(MIN_RANK.horizontal, longest * 8 + 72);
  const size = Object.fromEntries(
    Object.keys(nodes).map((id) => [id, sizeOf(id, nodes[id] as GraphNode)]),
  );
  const portIndex = (edge: GraphEdge) => {
    const from = nodes[edge.from];
    if (!from) return 0;
    const id = edge.error ? "error" : edge.output ? `case:${edge.output}` : "next";
    return portsOf(from).findIndex((port) => port.id === id);
  };
  const real = edges.filter((edge) => nodes[edge.from] && nodes[edge.to] && edge.from !== edge.to);

  const lay = (ids: string[], connections: GraphEdge[]): Positions => {
    const graph = new dagre.graphlib.Graph();
    graph.setGraph({
      rankdir: direction === "vertical" ? "TB" : "LR",
      nodesep: direction === "vertical" ? 40 : 28,
      // Every connection passes through a point of no size, a rank of its own, so each leg of it
      // is half the room between two steps: the connections of a step then keep a fixed order.
      ranksep: (between - 1) / 2,
      marginx: 16,
      marginy: 16,
    });
    graph.setDefaultEdgeLabel(() => ({}));
    for (const id of ids) graph.setNode(id, size[id] as object);
    connections.forEach((edge, index) => {
      const point = `\u0000${index}`;
      graph.setNode(point, { width: 1, height: 1 });
      graph.setEdge(edge.from, point);
      graph.setEdge(point, edge.to);
    });
    dagre.layout(graph);
    return Object.fromEntries(
      ids.map((id) => {
        const placed = graph.node(id);
        const box = size[id] as { width: number; height: number };
        return [
          id,
          { x: Math.round(placed.x - box.width / 2), y: Math.round(placed.y - box.height / 2) },
        ];
      }),
    );
  };

  // The layout does not know where a step's ports are, and where connections can go either way
  // it takes either. So it is tried with the steps and the connections in a few orders, and the
  // arrangement in which the targets of a step lie across the flow in the order of its ports,
  // that is, whose connections cross least, is kept. The first of equals is the one kept. Targets in one column are not in order: a connection to the lower would run behind the upper.
  const ids = Object.keys(nodes).sort();
  const byPort = (down: boolean) =>
    [...real].sort(
      (a, b) =>
        a.from.localeCompare(b.from) ||
        (down ? portIndex(b) - portIndex(a) : portIndex(a) - portIndex(b)),
    );
  const across = (id: string, at: Positions) => {
    const box = size[id] as { width: number; height: number };
    const point = at[id] as { x: number; y: number };
    return direction === "vertical" ? point.x + box.width / 2 : point.y + box.height / 2;
  };
  const misordered = (at: Positions) => {
    let count = 0;
    for (const a of real)
      for (const b of real)
        if (
          a.from === b.from &&
          !a.error &&
          !b.error &&
          portIndex(a) < portIndex(b) &&
          a.to !== b.to &&
          across(a.to, at) >= across(b.to, at)
        )
          count += 1;
    return count;
  };
  let best: Positions | undefined;
  let fewest = Number.POSITIVE_INFINITY;
  for (const connections of [real, byPort(true), byPort(false)]) {
    for (const order of [ids, [...ids].reverse()]) {
      const at = lay([...order], connections);
      const wrong = misordered(at);
      if (wrong < fewest) {
        best = at;
        fewest = wrong;
      }
      if (fewest === 0) return at;
    }
  }
  return best as Positions;
}

/**
 * Lays a graph out in one dagre pass, left to right (decision 0015, section 2). A pipeline's
 * model has one way out, so it needs none of `autoLayout`'s port ordering, which lays a flow out
 * up to six times. Positions are each card's top left corner.
 */
export function layOutOnce(
  sizes: Record<string, { width: number; height: number }>,
  edges: readonly { from: string; to: string }[],
  direction: FlowDirection = "horizontal",
): Positions {
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({
    rankdir: direction === "vertical" ? "TB" : "LR",
    nodesep: direction === "vertical" ? 40 : 28,
    ranksep: direction === "vertical" ? MIN_RANK.vertical : MIN_RANK.horizontal,
    marginx: 16,
    marginy: 16,
  });
  graph.setDefaultEdgeLabel(() => ({}));
  const ids = Object.keys(sizes).sort();
  for (const id of ids) graph.setNode(id, { ...(sizes[id] as object) });
  for (const edge of edges) {
    if (edge.from !== edge.to && sizes[edge.from] && sizes[edge.to])
      graph.setEdge(edge.from, edge.to);
  }
  dagre.layout(graph);
  return Object.fromEntries(
    ids.map((id) => {
      const placed = graph.node(id);
      const box = sizes[id] as { width: number; height: number };
      return [
        id,
        { x: Math.round(placed.x - box.width / 2), y: Math.round(placed.y - box.height / 2) },
      ];
    }),
  );
}

/** The step a flow reads from: nothing leads to it, and it is first along the direction, then across. */
export function firstOf<T extends { id: string; position: { x: number; y: number } }>(
  steps: T[],
  edges: { target: string }[],
  direction: FlowDirection = DEFAULT_DIRECTION,
): string | undefined {
  const entered = new Set(edges.map((edge) => edge.target));
  const starts = steps.filter((step) => !entered.has(step.id));
  const along = (step: T) => (direction === "vertical" ? step.position.y : step.position.x);
  const across = (step: T) => (direction === "vertical" ? step.position.x : step.position.y);
  return [...(starts.length > 0 ? starts : steps)].sort(
    (a, b) => along(a) - along(b) || across(a) - across(b),
  )[0]?.id;
}

/** The least zoom a step's card is drawn at on a narrow screen: its 60 units stay 44 px, a touch target. */
export const TOUCH_ZOOM = 0.74;

/**
 * How a flow drawn top to bottom opens on a screen too narrow for it at a readable size (a phone):
 * as wide as the screen (#159), not at the least readable zoom of a long horizontal flow, and from
 * its top, so it is read and scrolled downwards. A step stays a touch target: a flow too wide even
 * then is centred and panned sideways.
 */
export function fitAcross(
  bounds: { x: number; y: number; width: number; height: number },
  frame: { width: number; height: number },
  margin = 16,
  /** Room kept above the flow: the editor's Add step button sits there. */
  top = margin,
): { x: number; y: number; zoom: number } {
  const room = Math.max(1, frame.width - 2 * margin);
  const zoom = Math.min(1, Math.max(TOUCH_ZOOM, room / Math.max(1, bounds.width)));
  return {
    zoom,
    x: frame.width / 2 - (bounds.x + bounds.width / 2) * zoom,
    y: top - bounds.y * zoom,
  };
}
