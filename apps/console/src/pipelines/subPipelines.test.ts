import { describe, expect, test } from "vitest";
import { buildPipeline, type ModelGraphAnswer } from "./graph.ts";
import { lineageOf } from "./lineage.ts";
import { pageRows } from "./pipelinePage.ts";
import type { PipelineRow } from "./pipelineRows.ts";
import {
  anchorsOf,
  groupBoxes,
  listEntries,
  type PageEntry,
  pageEntries,
  pipelineTrail,
  runGroups,
  treeOrder,
  treeRow,
} from "./subPipelines.ts";

/** Sub-pipelines (#763): the groups each screen draws, worked out once. */

const link = "/t/t1/workspaces/w1";
const read = (name: string, kind: "table" | "model" = "table") => ({
  name,
  line: 1,
  column: 1,
  kind,
});

// revenue: daily, summary (reads forecast/next). revenue/forecast: base, next (reads daily).
// revenue/forecast/far: year (reads next). ops/report reads summary.
const GRAPH: ModelGraphAnswer = {
  models: [
    { path: "revenue/daily", folder: "revenue", writeMode: "replace", inputs: [read("orders")] },
    {
      path: "revenue/forecast/base",
      folder: "revenue/forecast",
      writeMode: "replace",
      inputs: [read("orders")],
    },
    {
      path: "revenue/forecast/next",
      folder: "revenue/forecast",
      writeMode: "replace",
      inputs: [read("revenue/daily", "model"), read("rates")],
    },
    {
      path: "revenue/forecast/far/year",
      folder: "revenue/forecast/far",
      writeMode: "replace",
      inputs: [read("revenue/forecast/next", "model")],
    },
    {
      path: "revenue/summary",
      folder: "revenue",
      writeMode: "replace",
      inputs: [read("revenue/forecast/next", "model")],
    },
    {
      path: "ops/report",
      folder: "ops",
      writeMode: "replace",
      inputs: [read("revenue/summary", "model")],
    },
  ],
  edges: [
    { from: "revenue/daily", to: "revenue/forecast/next" },
    { from: "revenue/forecast/next", to: "revenue/forecast/far/year" },
    { from: "revenue/forecast/next", to: "revenue/summary" },
    { from: "revenue/summary", to: "ops/report" },
  ],
  order: [
    "revenue/daily",
    "revenue/forecast/base",
    "revenue/forecast/next",
    "revenue/forecast/far/year",
    "revenue/summary",
    "ops/report",
  ],
  pipelines: [
    { path: "ops", title: null, description: null, file: false, draft: false },
    { path: "revenue", title: "Revenue", description: null, file: true, draft: false },
    {
      path: "revenue/forecast",
      title: "Forecast",
      description: null,
      file: true,
      draft: false,
      parent: "revenue",
    },
    {
      path: "revenue/forecast/far",
      title: null,
      description: null,
      file: false,
      draft: false,
      parent: "revenue/forecast",
    },
  ],
};
const pipelines = GRAPH.pipelines ?? [];
const pipeline = buildPipeline({ deployed: GRAPH });
const rows = pageRows(pipeline, "revenue", link, () => []);
const entries = pageEntries(rows, "revenue", pipelines);

/** An entry's name, nested: a model's path, or a group's name with what is in it. */
const shape = (list: readonly PageEntry[]): unknown[] =>
  list.map((one) => (one.kind === "model" ? one.row.model.id : { [one.name]: shape(one.entries) }));

describe("a parent's page", () => {
  test("its own models, and each sub-pipeline as a group at its first model's place, nested", () => {
    expect(rows.map((one) => one.model.id)).toEqual([
      "revenue/daily",
      "revenue/forecast/base",
      "revenue/forecast/next",
      "revenue/forecast/far/year",
      "revenue/summary",
    ]);
    expect(shape(entries)).toEqual([
      "revenue/daily",
      {
        Forecast: [
          "revenue/forecast/base",
          "revenue/forecast/next",
          { "revenue/forecast/far": ["revenue/forecast/far/year"] },
        ],
      },
      "revenue/summary",
    ]);
    const group = entries[1];
    if (group?.kind !== "group") throw new Error("expected a group");
    expect(group.models).toHaveLength(3);
    expect(group.depth).toBe(1);
    // What it reads from outside, merged: the tables its models are the first to read. `orders`
    // sits beside revenue/daily, which reads it first, and joins the group too.
    expect(group.from.map((one) => one.name)).toEqual(["rates"]);
    const orders = rows[0]?.from.find((one) => one.name === "orders");
    expect(orders?.joins).toEqual(["revenue/daily", "revenue/forecast/base"]);
  });

  test("a model in a closed group is drawn at the group; open, at its own card", () => {
    const closed = anchorsOf(entries, new Set());
    expect(closed.get("revenue/daily")).toBe("revenue/daily");
    expect(closed.get("revenue/forecast/next")).toBe("group:revenue/forecast");
    expect(closed.get("revenue/forecast/far/year")).toBe("group:revenue/forecast");
    const open = anchorsOf(entries, new Set(["revenue/forecast"]));
    expect(open.get("revenue/forecast/next")).toBe("revenue/forecast/next");
    expect(open.get("revenue/forecast/far/year")).toBe("group:revenue/forecast/far");
  });

  test("the list view's rows: a group is a row, with its entries under it once opened", () => {
    const names = (opened: string[]) =>
      listEntries(entries, new Set(opened)).map((one) =>
        one.kind === "model"
          ? `${one.depth}:${one.row.model.id}`
          : `${one.depth}:>${one.group.path}`,
      );
    expect(names([])).toEqual(["0:revenue/daily", "0:>revenue/forecast", "0:revenue/summary"]);
    expect(names(["revenue/forecast"])).toEqual([
      "0:revenue/daily",
      "0:>revenue/forecast",
      "1:revenue/forecast/base",
      "1:revenue/forecast/next",
      "1:>revenue/forecast/far",
      "0:revenue/summary",
    ]);
  });

  test("its row counts every model under it, and says its own description and pause", () => {
    const row = (folder: string, models: number, status: "fresh" | "failed"): PipelineRow =>
      ({
        folder,
        description: folder === "revenue" ? "Money" : "",
        models: Array.from({ length: models }, (_, at) => ({
          path: `${folder}/m${at}`,
          status,
          draft: null,
          lastAt: null,
        })),
        file: false,
        fileDraft: null,
        drafted: 0,
        places: { console: models, repository: 0 },
        livesIn: "console",
        health: { status, count: models },
        lastAt: null,
        paused: false,
        next: null,
        starts: [folder],
      }) as unknown as PipelineRow;
    const merged = treeRow(
      [row("revenue", 2, "fresh"), row("revenue/forecast", 1, "failed"), row("ops", 1, "fresh")],
      "revenue",
    );
    expect(merged?.models).toHaveLength(3);
    expect(merged?.health).toEqual({ status: "failed", count: 1 });
    expect(merged?.description).toBe("Money");
    expect(merged?.starts).toEqual(["revenue"]);
    // A pipeline with only sub-pipelines.
    expect(treeRow([row("analytics/eu", 1, "fresh")], "analytics")?.folder).toBe("analytics");
  });
});

describe("a run's groups", () => {
  const plan = [
    { path: "revenue/daily", pipeline: "revenue" },
    { path: "revenue/forecast/far/year", pipeline: "revenue/forecast/far" },
    { path: "revenue/summary", pipeline: "revenue" },
    { path: "ops/report", pipeline: "ops" },
  ];
  test("by pipeline and sub-pipeline, nested, each with its count, the folders between kept", () => {
    const groups = runGroups(plan, (one) => one.pipeline, pipelines, "revenue");
    const said = (list: typeof groups): unknown[] =>
      list.map((one) => ({
        [`${one.name} (${one.count})`]: [
          ...one.items.map((item) => item.path),
          ...said(one.groups),
        ],
      }));
    expect(said(groups)).toEqual([
      { "ops (1)": ["ops/report"] },
      {
        "Revenue (3)": [
          "revenue/daily",
          "revenue/summary",
          { "Forecast (1)": [{ "revenue/forecast/far (1)": ["revenue/forecast/far/year"] }] },
        ],
      },
    ]);
  });

  test("a run of a sub-pipeline has no group for its parent", () => {
    const groups = runGroups(
      [{ path: "revenue/forecast/next", pipeline: "revenue/forecast" }],
      (one) => one.pipeline,
      pipelines,
      "revenue/forecast",
    );
    expect(groups.map((one) => one.path)).toEqual(["revenue/forecast"]);
  });

  test("the canvas frames each pipeline around its cards, a sub-pipeline inside its parent", () => {
    const card = (id: string, folder: string, x: number, y: number) => ({
      id,
      folder,
      x,
      y,
      width: 200,
      height: 80,
    });
    const boxes = groupBoxes(
      [
        card("revenue/daily", "revenue", 0, 100),
        card("revenue/forecast/next", "revenue/forecast", 300, 100),
        card("revenue/summary", "revenue", 600, 100),
      ],
      pipelines,
      "revenue",
    );
    expect(boxes.map((one) => [one.path, one.name, one.count, one.depth])).toEqual([
      ["revenue", "Revenue", 3, 0],
      ["revenue/forecast", "Forecast", 1, 1],
    ]);
    const [outer, inner] = boxes;
    if (!outer || !inner) throw new Error("expected two frames");
    expect(outer.x).toBeLessThan(inner.x);
    expect(outer.y).toBeLessThan(inner.y);
    expect(outer.x + outer.width).toBeGreaterThan(inner.x + inner.width);
    // One pipeline alone: nothing to frame.
    expect(groupBoxes([card("a/b", "a", 0, 0), card("a/c", "a", 300, 0)])).toEqual([]);
  });
});

describe("names and order", () => {
  test("a folder comes just before what is in it", () => {
    expect(["revenue-eu", "revenue/forecast", "ops", "revenue"].sort(treeOrder)).toEqual([
      "ops",
      "revenue",
      "revenue/forecast",
      "revenue-eu",
    ]);
  });

  test("a sub-pipeline's name has its parent's title before its own", () => {
    expect(pipelineTrail("revenue/forecast", pipelines)).toBe("Revenue › Forecast");
    expect(pipelineTrail("revenue/forecast/far", pipelines)).toBe("Revenue › Forecast › far");
    expect(pipelineTrail("ops", pipelines)).toBe("ops");
  });

  test("lineage has a lane for each pipeline with models of its own, in tree order, each sub-pipeline under its parent", () => {
    const lineage = lineageOf(pipeline, {
      pipelines: pipelines.map((one) => ({ ...one, keptIn: null })),
      paused: ["revenue"],
    });
    expect(lineage.lanes.map((one) => [one.path, one.name, one.paused])).toEqual([
      ["ops", "ops", false],
      ["revenue", "Revenue", true],
      // A pause of the parent holds its sub-pipelines.
      ["revenue/forecast", "Revenue › Forecast", true],
      ["revenue/forecast/far", "Revenue › Forecast › far", true],
    ]);
  });
});
