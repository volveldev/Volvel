import { describe, expect, test } from "vitest";
import { type DrawnGraph, drawnSize, layOut } from "./graph.ts";
import { groupBoxes } from "./subPipelines.ts";

/**
 * A run's Graph (#810): a sub-pipeline's frame holds only its own models' cards. No other card is
 * drawn over it or inside it, and its title is clear, for any depth and for reads across the
 * parent and the child in both directions.
 */

type Box = { x: number; y: number; width: number; height: number };
const crosses = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

function graphOf(edges: [string, string][], alone: string[] = []): DrawnGraph {
  const ids = [...new Set([...edges.flat(), ...alone])];
  return {
    nodes: ids.map((id) => ({
      id,
      type: "model" as const,
      node: {
        id,
        kind: "model" as const,
        folder: folderOf(id),
        rows: null,
        place: null,
        draft: null,
        reads: [],
        readBy: [],
      },
    })),
    edges: edges.map(([from, to]) => ({ from, to, draft: false })),
  };
}

/** Lays the graph out and frames it as the run page does, and checks every frame is clear. */
function expectClear(graph: DrawnGraph, top?: string) {
  const at = layOut(graph, top);
  const cards = graph.nodes.map((node) => ({
    id: node.id,
    folder: node.node.folder,
    ...(at[node.id] as { x: number; y: number }),
    ...drawnSize(node),
  }));
  const frames = groupBoxes(cards, [], top);
  expect(frames.length).toBeGreaterThan(0);
  for (const frame of frames) {
    const title = { x: frame.x, y: frame.y, width: frame.width, height: 32 };
    for (const card of cards) {
      const mine = card.folder === frame.path || card.folder.startsWith(`${frame.path}/`);
      if (!mine)
        expect(crosses(card, frame), `${card.id} over the frame of ${frame.path}`).toBe(false);
      expect(crosses(card, title), `${card.id} over the title of ${frame.path}`).toBe(false);
    }
    // Two frames are apart, or one holds the other.
    for (const other of frames) {
      if (other === frame || !crosses(frame, other)) continue;
      const inside = (a: Box, b: Box) =>
        a.x >= b.x &&
        a.y >= b.y &&
        a.x + a.width <= b.x + b.width &&
        a.y + a.height <= b.y + b.height;
      expect(inside(frame, other) || inside(other, frame), `${frame.path} and ${other.path}`).toBe(
        true,
      );
      // A frame inside another keeps clear of its title.
      if (inside(frame, other)) expect(frame.y).toBeGreaterThanOrEqual(other.y + 32);
    }
  }
  return { at, frames };
}

describe("a run's frames (#810)", () => {
  test("a parent's model reads the child's, and the child's reads the parent's", () => {
    // The walk's run of `sales`: `sales/clinics` reads `sales/daily`, and `sales/weekly` reads the
    // sub-pipeline back.
    const { at } = expectClear(
      graphOf([
        ["sales/orders", "sales/daily"],
        ["sales/orders", "sales/clinics/by_clinic"],
        ["sales/daily", "sales/clinics/clinic_daily"],
        ["sales/clinics/by_clinic", "sales/clinics/clinic_daily"],
        ["sales/clinics/clinic_daily", "sales/weekly"],
        ["sales/daily", "sales/weekly"],
        ["sales/weekly", "sales/clinics/clinic_weekly"],
      ]),
      "sales",
    );
    // What runs after what stays left to right (decision 0014).
    const x = (id: string) => (at[id] as { x: number }).x;
    expect(x("sales/orders")).toBeLessThan(x("sales/daily"));
    expect(x("sales/daily")).toBeLessThan(x("sales/clinics/clinic_daily"));
    expect(x("sales/clinics/clinic_daily")).toBeLessThan(x("sales/weekly"));
    expect(x("sales/weekly")).toBeLessThan(x("sales/clinics/clinic_weekly"));
  });

  test("a sub-pipeline of a sub-pipeline, with reads up and down every level", () => {
    expectClear(
      graphOf([
        ["a/one", "a/b/one"],
        ["a/b/one", "a/b/c/one"],
        ["a/b/c/one", "a/two"],
        ["a/two", "a/b/c/two"],
        ["a/b/c/two", "a/b/two"],
        ["a/b/two", "a/three"],
        ["a/one", "a/four"],
        ["a/four", "a/five"],
        ["a/five", "a/six"],
        ["a/b/one", "a/b/three"],
      ]),
      "a",
    );
  });

  test("two sub-pipelines side by side, and a parent with no models of its own", () => {
    expectClear(
      graphOf([
        ["p/x/one", "p/y/one"],
        ["p/y/one", "p/x/two"],
        ["p/x/two", "p/y/two"],
        ["p/x/one", "p/x/three"],
        ["p/y/one", "p/y/three"],
      ]),
      "p",
    );
  });

  test("a model in no pipeline beside a pipeline's frame", () => {
    expectClear(
      graphOf([
        ["sales/daily", "reports/summary"],
        ["sales/daily", "sales/weekly"],
        ["reports/summary", "sales/monthly"],
      ]),
    );
  });
});
