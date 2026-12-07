import { expect, test } from "vitest";
import { layOutOnce, PIPELINE_CARD } from "../flowCanvas.ts";
import { modelStatusOf } from "../kit/pipelines.tsx";
import {
  buildPipeline,
  drawnGraph,
  factsOf,
  folderBoxes,
  folderNode,
  layOut,
  layoutKey,
  type ModelGraphAnswer,
  matches,
  neighbourhood,
  runSet,
  startsOf,
  within,
  worstOf,
} from "./graph.ts";

const read = (name: string, kind: "model" | "table" | "unknown" = "table") => ({
  name,
  line: 1,
  column: 15,
  kind,
});

/** sales/orders → sales/daily → sales/weekly → reports/summary; inventory/stock → reports/summary. */
const DEPLOYED: ModelGraphAnswer = {
  models: [
    { path: "sales/daily", folder: "sales", writeMode: "replace", inputs: [read("orders")] },
    {
      path: "sales/weekly",
      folder: "sales",
      writeMode: "merge",
      inputs: [read("sales/daily", "model")],
    },
    {
      path: "reports/summary",
      folder: "reports",
      writeMode: "append",
      inputs: [read("sales/weekly", "model"), read("stock")],
    },
  ],
  edges: [
    { from: "sales/daily", to: "sales/weekly" },
    { from: "sales/weekly", to: "reports/summary" },
  ],
  order: ["sales/daily", "sales/weekly", "reports/summary"],
};

const TABLES = [
  { name: "orders", managedIn: "ui", rowCount: 1204, status: "active" },
  { name: "stock", managedIn: "code", rowCount: 40, status: "active" },
];

test("the graph has a node per model and per table it reads, and an edge for every read", () => {
  const pipeline = buildPipeline({
    deployed: DEPLOYED,
    tables: TABLES,
    resources: [
      {
        path: "sales/daily",
        ownership: "code",
        body: {
          triggers: [{ type: "schedule", cron: "0 6 * * *" }],
          tests: [{ type: "not_null", column: "day" }],
        },
      },
    ],
  });
  expect([...pipeline.nodes.keys()].sort()).toEqual(
    ["orders", "reports/summary", "sales/daily", "sales/weekly", "stock"].sort(),
  );
  expect(pipeline.edges).toHaveLength(4);
  const daily = pipeline.nodes.get("sales/daily");
  expect(daily).toMatchObject({
    kind: "model",
    folder: "sales",
    place: "repository",
    tests: 1,
    reads: ["orders"],
    readBy: ["sales/weekly"],
    // Until the runner says otherwise (#401), a model has never been built.
    status: "never_built",
    built: false,
    rows: null,
  });
  expect(pipeline.nodes.get("orders")).toMatchObject({
    kind: "input",
    rows: 1204,
    place: "console",
  });
  expect(pipeline.nodes.get("stock")?.place).toBe("repository");
  expect(pipeline.order).toEqual(DEPLOYED.order);
});

test("with drafts, a new model is new, a changed one changed, a removed one removing, and an edge only a draft makes is a draft's", () => {
  const drafted: ModelGraphAnswer = {
    models: [
      {
        path: "sales/daily",
        folder: "sales",
        writeMode: "replace",
        inputs: [read("orders"), read("stock")],
        draft: true,
      },
      {
        path: "sales/weekly",
        folder: "sales",
        writeMode: "merge",
        inputs: [read("sales/daily", "model")],
        draft: false,
      },
      {
        path: "sales/monthly",
        folder: "sales",
        writeMode: "replace",
        inputs: [read("sales/daily", "model")],
        draft: true,
      },
    ],
    edges: [
      { from: "sales/daily", to: "sales/weekly", draft: false },
      { from: "sales/daily", to: "sales/monthly", draft: true },
    ],
    order: ["sales/daily", "sales/weekly", "sales/monthly"],
  };
  const pipeline = buildPipeline({ deployed: DEPLOYED, drafted, tables: TABLES });
  expect(pipeline.nodes.get("sales/daily")?.draft).toBe("changed");
  expect(pipeline.nodes.get("sales/monthly")?.draft).toBe("new");
  expect(pipeline.nodes.get("reports/summary")?.draft).toBe("removed");
  expect(pipeline.nodes.get("sales/weekly")?.draft).toBeNull();
  const draftOnly = pipeline.edges
    .filter((edge) => edge.draft)
    .map((edge) => `${edge.from}>${edge.to}`);
  expect(draftOnly.sort()).toEqual(["sales/daily>sales/monthly", "stock>sales/daily"]);
  // The removed model keeps its deployed edges, drawn as they are.
  expect(pipeline.edges).toContainEqual({
    from: "sales/weekly",
    to: "reports/summary",
    draft: false,
  });
});

test("a table no model's workspace has is marked missing", () => {
  const pipeline = buildPipeline({
    deployed: {
      models: [
        { path: "x", folder: "", writeMode: "replace", inputs: [read("nowhere", "unknown")] },
      ],
      edges: [],
      order: ["x"],
    },
  });
  expect(pipeline.nodes.get("nowhere")).toMatchObject({ kind: "input", missing: true });
});

test("what a model reaches, its neighbourhood by levels, and what a run to chosen models runs", () => {
  const pipeline = buildPipeline({ deployed: DEPLOYED, tables: TABLES });
  expect([...within(pipeline.edges, "sales/daily", "down")].sort()).toEqual([
    "reports/summary",
    "sales/weekly",
  ]);
  expect([...within(pipeline.edges, "sales/daily", "down", 1)]).toEqual(["sales/weekly"]);
  expect([...within(pipeline.edges, "reports/summary", "up")].sort()).toEqual(
    ["orders", "sales/daily", "sales/weekly", "stock"].sort(),
  );
  expect([...neighbourhood(pipeline.edges, "sales/weekly", 1, 1)].sort()).toEqual(
    ["reports/summary", "sales/daily", "sales/weekly"].sort(),
  );
  expect(runSet(pipeline, "sales/daily", "alone")).toEqual(["sales/daily"]);
  expect(runSet(pipeline, "sales/daily", "downstream")).toEqual(DEPLOYED.order);
  // To a model two steps on: the one between is run too, in run order.
  expect(runSet(pipeline, "sales/daily", ["reports/summary"])).toEqual(DEPLOYED.order);
  // What it does not reach is not run.
  expect(runSet(pipeline, "sales/weekly", ["sales/daily"])).toEqual(["sales/weekly"]);
});

test("a collapsed folder is one node, with the edges that cross it merged and its worst status", () => {
  const pipeline = buildPipeline({ deployed: DEPLOYED, tables: TABLES });
  const graph = drawnGraph(pipeline, { collapsed: new Set(["sales"]) });
  const folder = graph.nodes.find((node) => node.id === folderNode("sales"));
  expect(folder).toMatchObject({
    type: "folder",
    models: ["sales/daily", "sales/weekly"],
    status: "never_built",
  });
  expect(graph.nodes.map((node) => node.id).sort()).toEqual(
    ["folder:sales", "orders", "reports/summary", "stock"].sort(),
  );
  expect(graph.edges.map((edge) => `${edge.from}>${edge.to}`).sort()).toEqual(
    ["folder:sales>reports/summary", "orders>folder:sales", "stock>reports/summary"].sort(),
  );
  expect(worstOf(["fresh", "stale", "never_built"])).toBe("stale");
  expect(worstOf(["fresh", "failed", "stale"])).toBe("failed");
});

test("what is kept leaves the rest out, and a search finds by path or folder", () => {
  const pipeline = buildPipeline({ deployed: DEPLOYED, tables: TABLES });
  const graph = drawnGraph(pipeline, { keep: new Set(["sales/daily", "orders"]) });
  expect(graph.nodes.map((node) => node.id).sort()).toEqual(["orders", "sales/daily"]);
  expect(graph.edges).toEqual([{ from: "orders", to: "sales/daily", draft: false }]);
  const weekly = pipeline.nodes.get("sales/weekly");
  expect(weekly && matches(weekly, "WEEK")).toBe(true);
  expect(weekly && matches(weekly, "sales")).toBe(true);
  expect(weekly && matches(weekly, "reports")).toBe(false);
});

test("one dagre pass lays a pipeline out left to right, and an open folder's box holds its models", () => {
  const pipeline = buildPipeline({ deployed: DEPLOYED, tables: TABLES });
  const graph = drawnGraph(pipeline);
  const at = layOut(graph);
  const x = (id: string) => (at[id] as { x: number }).x;
  expect(x("orders")).toBeLessThan(x("sales/daily"));
  expect(x("sales/daily")).toBeLessThan(x("sales/weekly"));
  expect(x("sales/weekly")).toBeLessThan(x("reports/summary"));
  const [sales] = folderBoxes(graph, at).filter((box) => box.folder === "sales");
  expect(sales?.models.sort()).toEqual(["sales/daily", "sales/weekly"]);
  for (const id of ["sales/daily", "sales/weekly"]) {
    const point = at[id] as { x: number; y: number };
    expect(point.x).toBeGreaterThan(sales?.x ?? 0);
    expect(point.x + PIPELINE_CARD.model.width).toBeLessThan((sales?.x ?? 0) + (sales?.width ?? 0));
  }
  // The same graph is kept by the same key, whatever the order it came in.
  expect(layoutKey(graph)).toBe(
    layoutKey({ nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() }),
  );
});

test("one pass lays out 200 nodes quickly enough to do as the page draws", () => {
  const sizes: Record<string, { width: number; height: number }> = {};
  const edges: { from: string; to: string }[] = [];
  for (let index = 0; index < 200; index += 1) {
    sizes[`m${index}`] = PIPELINE_CARD.model;
    if (index > 0) edges.push({ from: `m${Math.floor(index / 2)}`, to: `m${index}` });
  }
  const started = performance.now();
  const at = layOutOnce(sizes, edges);
  expect(Object.keys(at)).toHaveLength(200);
  // Measured at 145–159 ms on the research's machine (decision 0015); a slow CI runner gets room.
  expect(performance.now() - started).toBeLessThan(3000);
});

test("what starts a model, in words", () => {
  expect(startsOf([])).toEqual(["By hand"]);
  expect(
    startsOf([
      { type: "schedule", cron: "0 6 * * *", timezone: "Europe/Madrid" },
      { type: "inputs" },
      { type: "manual" },
    ]),
  ).toEqual([
    "On schedule every day at 06:00 (Europe/Madrid)",
    "When its inputs change",
    "By hand",
  ]);
});

test("a model file last deployed from the repository is a card kept in the repository (#485)", () => {
  const pipeline = buildPipeline({
    deployed: DEPLOYED,
    tables: TABLES,
    resources: [
      { path: "sales/daily", ownership: "ui", keptIn: "repository", body: {} },
      { path: "sales/weekly", ownership: "ui", keptIn: "console", body: {} },
    ],
  });
  expect(pipeline.nodes.get("sales/daily")?.place).toBe("repository");
  expect(pipeline.nodes.get("sales/weekly")?.place).toBe("console");
});

test("the runner's answer becomes each model's facts: a stale model is out of date, a paused one is paused", () => {
  const entry = (path: string, over: object = {}) => ({
    path,
    folder: "sales",
    current: null,
    last: null,
    lastSucceededAt: null,
    inputsChanged: false,
    stale: false,
    paused: false,
    pausedBy: null,
    nextRunAt: null,
    ...over,
  });
  const facts = factsOf({
    runsAtOnce: 4,
    pausedFolders: [],
    models: [
      entry("sales/daily", {
        last: {
          id: "m1",
          pipelineRunId: "pr1",
          status: "succeeded",
          finishedAt: "2026-12-04T10:00:00Z",
          error: null,
        },
        stale: true,
      }),
      entry("sales/weekly", { paused: true, pausedBy: "folder" }),
    ],
  });
  expect(modelStatusOf(facts.get("sales/daily") ?? {})).toBe("stale");
  expect(modelStatusOf(facts.get("sales/weekly") ?? {})).toBe("paused");
  expect(facts.get("sales/daily")?.pipelineRunId).toBe("pr1");
  expect(factsOf(undefined).size).toBe(0);
});

test("a code model is a model node marked as code, reading what it declares (#526)", () => {
  const pipeline = buildPipeline({
    deployed: {
      models: [
        {
          path: "sales/feed",
          folder: "sales",
          writeMode: "replace",
          language: "typescript",
          inputs: [{ name: "orders", line: 0, column: 0, kind: "table" }],
        },
        { path: "sales/daily", folder: "sales", writeMode: "replace", inputs: [read("orders")] },
      ],
      edges: [],
      order: ["sales/feed", "sales/daily"],
    },
  });
  expect(pipeline.nodes.get("sales/feed")).toMatchObject({
    kind: "model",
    code: true,
    reads: ["orders"],
  });
  expect(pipeline.nodes.get("sales/daily")?.code).toBeUndefined();
});

test("an extract reads its data source's table, an input node marked as a data source (#527)", () => {
  const pipeline = buildPipeline({
    deployed: {
      models: [
        {
          path: "old/visits",
          folder: "old",
          writeMode: "merge",
          inputs: [],
          source: { path: "old-records", table: "visit" },
        },
        { path: "old/daily", folder: "old", writeMode: "replace", inputs: [read("old/visits")] },
      ],
      edges: [{ from: "old/visits", to: "old/daily" }],
      order: ["old/visits", "old/daily"],
    },
  });
  expect(pipeline.nodes.get("old-records.visit")).toMatchObject({
    kind: "input",
    dataSource: { path: "old-records", table: "visit" },
    readBy: ["old/visits"],
  });
  // A data source's table is not a table missing from the workspace.
  expect(pipeline.nodes.get("old-records.visit")?.missing).toBeUndefined();
  expect(pipeline.nodes.get("old/visits")).toMatchObject({
    kind: "model",
    dataSource: { path: "old-records", table: "visit" },
    reads: ["old-records.visit"],
  });
  expect(pipeline.edges).toContainEqual({
    from: "old-records.visit",
    to: "old/visits",
    draft: false,
  });
});
