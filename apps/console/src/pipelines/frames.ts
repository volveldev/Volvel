import type { Positions } from "../flowCanvas.ts";

/**
 * The frames of a run's Graph (#763, #810), apart from React and the kit, so the page and the
 * Web Worker that lays out a large run place cards the same way. A run's Graph frames each
 * pipeline of the run, a sub-pipeline inside its parent's (decision 0031 §7). The layout keeps
 * each frame's room for it alone: no other card is drawn inside a frame, and its title is clear.
 */

/** Whether `path` is `pipeline`, or a folder under it. */
export const isUnder = (path: string, pipeline: string): boolean =>
  path === pipeline || path.startsWith(`${pipeline}/`);

/** The folder above a pipeline: its parent. Empty at the top. */
export const parentOf = (path: string): string =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";

/**
 * Paths in the order of the tree: part by part, so a folder comes just before what is in it
 * (`revenue`, `revenue/forecast`, `revenue-eu`), as the server sorts them.
 */
export function treeOrder(a: string, b: string): number {
  const left = a.split("/");
  const right = b.split("/");
  for (let at = 0; at < Math.min(left.length, right.length); at += 1) {
    const order = (left[at] as string).localeCompare(right[at] as string);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

/** The room a frame keeps around what it holds: its title sits in the room at its top. */
export const FRAME = { side: 12, top: 32, bottom: 12 } as const;

/** The room between two things in a column: two cards, a card and a frame, or two frames. */
const GAP = 28;

/** The room kept between a column's cards and the next column's, past the frames' sides. */
const CLEAR = 24;

/**
 * The pipelines a run's models are grouped by: each model's folder, the pipeline the run was
 * asked for (`top`) when it holds any of them, and each folder between two of these, so a
 * sub-pipeline is under its parent. Empty for the models in no pipeline.
 */
export function runPipelines(folders: Iterable<string>, top?: string): Set<string> {
  const found = new Set(folders);
  if (top && [...found].some((one) => isUnder(one, top))) found.add(top);
  const all = new Set(found);
  for (const folder of found) {
    for (let up = parentOf(folder); up; up = parentOf(up)) {
      if ([...found].some((other) => other && isUnder(up, other))) all.add(up);
    }
  }
  return all;
}

/**
 * The pipelines a run's Graph frames: every pipeline of the run, when it spans more than one. A
 * run of models in one pipeline has none.
 */
export function framedPipelines(folders: Iterable<string>, top?: string): Set<string> {
  const found = new Set(folders);
  if (found.size <= 1) return new Set();
  const all = runPipelines(found, top);
  all.delete("");
  return all;
}

/** The nearest pipeline of `framed` that holds `path`, the path itself first. Empty for none. */
function holderOf(path: string, framed: ReadonlySet<string>): string {
  for (let up = path; up; up = parentOf(up)) if (framed.has(up)) return up;
  return "";
}

/** A card or a frame being placed: the columns it spans, and where its top is. */
interface Block {
  key: string;
  from: number;
  to: number;
  top: number;
  height: number;
  /** The cards in it, and where each one's top is. */
  cards: Map<string, number>;
}

const moved = (block: Block, by: number) => {
  block.top += by;
  for (const [id, y] of block.cards) block.cards.set(id, y + by);
};

/**
 * Places the cards of one pass (decision 0015 §2) so each pipeline of the run has a frame of its
 * own (#810). The pass decides the columns: what runs after what stays left to right (decision
 * 0014). Within the columns, each pipeline is laid out as a block, its sub-pipelines' blocks
 * inside it, and a block takes every column from its first card's to its last's. A card or a block
 * keeps the height the pass gave it where it can, and is moved down past what is already in its
 * columns where it cannot. So a parent's model that runs between two of a sub-pipeline's models
 * is drawn above or below the sub-pipeline's frame, never inside it: the frame wins, and the
 * lines go to it from outside. Columns move apart when nested frames need the room.
 */
export function framedLayout(
  nodes: readonly { id: string; folder: string; width: number; height: number }[],
  at: Positions,
  top?: string,
): Positions {
  const placedNodes = nodes.filter((node) => at[node.id]);
  if (placedNodes.length === 0) return {};
  const framed = framedPipelines(
    placedNodes.map((node) => node.folder),
    top,
  );
  // The columns of the pass, left to right, and how wide each one's cards are.
  const xs = [...new Set(placedNodes.map((node) => (at[node.id] as { x: number }).x))].sort(
    (a, b) => a - b,
  );
  const column = new Map(xs.map((x, index) => [x, index]));
  const wide = xs.map((x) =>
    Math.max(...placedNodes.filter((node) => at[node.id]?.x === x).map((node) => node.width)),
  );
  // How many frames deep the run goes: each one's side sits between two columns.
  const depth = (path: string) => {
    let levels = 0;
    for (let up = path; up; up = parentOf(up)) if (framed.has(up)) levels += 1;
    return levels;
  };
  const deepest = Math.max(0, ...placedNodes.map((node) => depth(node.folder)));
  const room = 2 * FRAME.side * deepest + CLEAR;
  const columnX: number[] = [];
  xs.forEach((x, index) => {
    if (index === 0) {
      columnX.push(x);
      return;
    }
    const before = columnX[index - 1] as number;
    const shifted = x + (before - (xs[index - 1] as number));
    columnX.push(Math.max(shifted, before + (wide[index - 1] as number) + room));
  });

  // Which frame each card is drawn in, and which frame holds each frame.
  const children = new Map<string, string[]>();
  for (const path of [...framed].sort(treeOrder)) {
    const parent = holderOf(parentOf(path), framed);
    children.set(parent, [...(children.get(parent) ?? []), path]);
  }
  const own = new Map<string, typeof placedNodes>();
  for (const node of placedNodes) {
    const holder = holderOf(node.folder, framed);
    own.set(holder, [...(own.get(holder) ?? []), node]);
  }

  /** One pipeline's block: its own cards and its sub-pipelines' blocks, packed in its columns. */
  const lay = (path: string): Block => {
    const blocks: Block[] = [
      ...(own.get(path) ?? []).map((node) => {
        const point = at[node.id] as { x: number; y: number };
        const index = column.get(point.x) as number;
        return {
          key: node.id,
          from: index,
          to: index,
          top: point.y,
          height: node.height,
          cards: new Map([[node.id, point.y]]),
        };
      }),
      ...(children.get(path) ?? []).map(lay),
    ].sort((a, b) => a.top - b.top || treeOrder(a.key, b.key));
    // Each column's lowest edge so far; a block goes below it in every column it spans.
    const bottom = new Map<number, number>();
    for (const block of blocks) {
      let least = block.top;
      for (let index = block.from; index <= block.to; index += 1) {
        const edge = bottom.get(index);
        if (edge !== undefined) least = Math.max(least, edge + GAP);
      }
      moved(block, least - block.top);
      for (let index = block.from; index <= block.to; index += 1)
        bottom.set(index, block.top + block.height);
    }
    const first = Math.min(...blocks.map((one) => one.top));
    const last = Math.max(...blocks.map((one) => one.top + one.height));
    const pad = path ? FRAME : { top: 0, bottom: 0 };
    return {
      key: path,
      from: Math.min(...blocks.map((one) => one.from)),
      to: Math.max(...blocks.map((one) => one.to)),
      top: first - pad.top,
      height: last - first + pad.top + pad.bottom,
      cards: new Map(blocks.flatMap((one) => [...one.cards])),
    };
  };
  const whole = lay("");
  // The drawing starts at the top left, as the pass's did.
  moved(whole, 16 - whole.top);
  const placed: Positions = {};
  for (const node of placedNodes) {
    const index = column.get((at[node.id] as { x: number }).x) as number;
    placed[node.id] = {
      x: columnX[index] as number,
      y: Math.round(whole.cards.get(node.id) as number),
    };
  }
  return placed;
}
