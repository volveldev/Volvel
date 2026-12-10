// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { pipelineStatusOf } from "./kit/pipelines.tsx";
import { type GraphModel, pipelineHref, pipelineRows } from "./pipelines/pipelineRows.ts";
import { Pipelines } from "./screens/Pipelines.tsx";
import { show } from "./testing.tsx";

configure({ asyncUtilTimeout: 15_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

const model = (path: string, extra: Partial<GraphModel> = {}): GraphModel => ({
  path,
  folder: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
  writeMode: "replace",
  inputs: [{ name: "orders", kind: "table" }],
  draft: false,
  ...extra,
});
const deployed = (path: string, extra: Record<string, unknown> = {}) => ({
  path,
  ownership: "ui",
  version: 1,
  body: {},
  ...extra,
});

let graph: GraphModel[] = [];
let resources: ReturnType<typeof deployed>[] = [];
const asked: string[] = [];

beforeEach(() => {
  history.replaceState(null, "", "/");
  asked.length = 0;
  graph = [
    model("sales/daily_revenue"),
    model("sales/by_region", { draft: true }),
    model("sales/new_one", { draft: true }),
    model("top_customers"),
  ];
  resources = [
    deployed("sales/daily_revenue", {
      body: { triggers: [{ type: "schedule", cron: "0 6 * * *" }, { type: "inputs" }] },
    }),
    deployed("sales/by_region", { ownership: "code" }),
    deployed("sales/gone"),
    deployed("top_customers"),
  ];
  vi.stubGlobal("fetch", async (address: string) => {
    asked.push(address);
    const path = address.split("?")[0] as string;
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (path === `${api}/models/graph`) return json({ models: graph, edges: [], order: [] });
    if (path === `${api}/resources`) return json({ items: resources });
    return json({ items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("models are put in their folders, with what a draft adds, changes and removes", () => {
  const rows = pipelineRows({ models: graph }, resources);
  expect(rows.map((row) => row.folder)).toEqual(["", "sales"]);
  const sales = rows[1];
  expect(sales?.models.map((one) => [one.name, one.draft])).toEqual([
    ["by_region", "changed"],
    ["daily_revenue", null],
    ["gone", "removed"],
    ["new_one", "new"],
  ]);
  expect(sales?.drafted).toBe(3);
  // A model a draft removes is still kept until the deploy; one only a draft has is the console's.
  expect(sales?.places).toEqual({ console: 3, repository: 1 });
  expect(sales?.starts).toEqual([
    { type: "schedule", detail: "0 6 * * *" },
    { type: "inputs", detail: null },
  ]);
  // No run is recorded yet (#401): every model is Never built, and no cascade has run.
  expect(sales?.health).toEqual({ status: "never_built", count: 3 });
  expect(sales?.lastCascade).toBeNull();
});

test("a model last deployed from the repository is kept there; one made in the console is the console's (#485)", () => {
  const rows = pipelineRows({ models: [model("ops/a"), model("ops/b")] }, [
    deployed("ops/a", { keptIn: "repository" }),
    deployed("ops/b", { keptIn: "console" }),
  ]);
  expect(rows[0]?.models.map((one) => [one.name, one.place])).toEqual([
    ["a", "repository"],
    ["b", "console"],
  ]);
  expect(rows[0]?.places).toEqual({ console: 1, repository: 1 });
});

test("a pipeline says what its pipeline.yaml says it is for; the top level and a folder with no file say nothing (#668)", () => {
  const rows = pipelineRows(
    {
      models: [model("vetbase/visits"), model("lab/results"), model("loose")],
      pipelines: [
        { path: "lab", description: null, file: false, keptIn: null, draft: false },
        {
          path: "vetbase",
          description: "Copies VetBase visits each night.",
          file: true,
          keptIn: "repository",
          draft: false,
        },
      ],
    },
    [],
  );
  expect(rows.map((row) => [row.folder, row.description])).toEqual([
    ["", ""],
    ["lab", ""],
    ["vetbase", "Copies VetBase visits each night."],
  ]);
});

test("the list shows a pipeline's description under its name, and finds it by it", async () => {
  graph = [model("vetbase/visits"), model("lab/results")];
  resources = [deployed("vetbase/visits"), deployed("lab/results")];
  vi.stubGlobal("fetch", async (address: string) => {
    const path = address.split("?")[0] as string;
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (path === `${api}/models/graph`) {
      return json({
        models: graph,
        edges: [],
        order: [],
        pipelines: [
          { path: "lab", description: null, file: false, keptIn: null, draft: false },
          {
            path: "vetbase",
            description: "Copies VetBase visits each night.",
            file: true,
            keptIn: "console",
            draft: false,
          },
        ],
      });
    }
    if (path === `${api}/resources`) return json({ items: resources });
    return json({ items: [] });
  });
  show(<Pipelines root={root} link={link} />);
  expect(await screen.findByText("Copies VetBase visits each night.")).toBeTruthy();
  fireEvent.change(screen.getByPlaceholderText("Find by folder or model"), {
    target: { value: "each night" },
  });
  expect(await screen.findByText("Copies VetBase visits each night.")).toBeTruthy();
  expect(screen.queryByText("lab")).toBeNull();
});

test("a pipeline's health is its worst model's, once runs say how each went", () => {
  const rows = pipelineRows({ models: graph }, resources, {
    "sales/daily_revenue": { last: { status: "succeeded" }, built: true, cascadeAt: "2026-12-01" },
    "sales/by_region": { last: { status: "failed" }, cascadeAt: "2026-12-02" },
  });
  expect(rows[1]?.health).toEqual({ status: "failed", count: 1 });
  expect(rows[1]?.lastCascade).toBe("2026-12-02");
  expect(pipelineStatusOf(["fresh", "stale", "never_built"])).toEqual({
    status: "stale",
    count: 1,
  });
  expect(pipelineStatusOf(["fresh", "fresh"])).toEqual({ status: "fresh", count: 2 });
  expect(pipelineStatusOf([])).toBeUndefined();
});

test("a pipeline's graph is the workspace's graph opened on its folder, and the top level's the whole graph", () => {
  expect(pipelineHref(link, "sales/eu")).toBe(`${link}/pipelines/graph?folder=sales%2Feu`);
  expect(pipelineHref(link, "")).toBe(`${link}/pipelines/graph`);
  expect(pipelineHref(link, "sales", "sales/daily")).toBe(
    `${link}/pipelines/graph?folder=sales&model=sales%2Fdaily`,
  );
});

test("the list has one row per folder, each linking to its graph, with its health in words", async () => {
  show(<Pipelines root={root} link={link} editable />);
  const sales = await screen.findByRole("link", { name: "sales" });
  expect(sales.getAttribute("href")).toBe(`${link}/pipelines/graph?folder=sales`);
  expect(screen.getByRole("link", { name: "Top level" }).getAttribute("href")).toBe(
    `${link}/pipelines/graph`,
  );
  expect(screen.getAllByText("Never built").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Never").length).toBe(2);
  expect(screen.getByText(/every day at 06:00/)).toBeTruthy();
  expect(screen.getByText("Inputs changed")).toBeTruthy();
  expect(screen.getByText("4 models · 3 in a draft")).toBeTruthy();
  // In a dev workspace the graph is asked for as the drafts will make it.
  expect(asked).toContain(`${api}/models/graph?drafts=true`);
  expect(asked).toContain(`${api}/resources?kind=model`);
});

test("without the permission to read model runs, no status is shown, rather than Never built (#494)", async () => {
  vi.stubGlobal("fetch", async (address: string) => {
    const path = address.split("?")[0] as string;
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (path === `${api}/models/graph`) return json({ models: graph, edges: [], order: [] });
    if (path === `${api}/resources`) return json({ items: resources });
    if (path === `${api}/models/status`) {
      return json(
        {
          code: "forbidden",
          title: "Forbidden",
          status: 403,
          detail: "This needs the model_run:read permission.",
        },
        403,
      );
    }
    return json({ items: [] });
  });
  show(<Pipelines root={root} link={link} editable />);
  await screen.findByRole("link", { name: "sales" });
  expect(await screen.findByText(/Each model's status and last run are not shown/)).toBeTruthy();
  expect(screen.getByText("model_run:read")).toBeTruthy();
  expect(screen.queryByText("Never built")).toBeNull();
  expect(screen.getAllByText("Not known").length).toBe(4);
  expect(screen.queryByRole("button", { name: /Failing/ })).toBeNull();
});

test("without resource:write nothing offers a new model, and the empty state says who adds one (#494)", async () => {
  const served = globalThis.fetch;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if ((address.split("?")[0] ?? "").endsWith("/allowed")) {
      return new Response(JSON.stringify({ allowed: [] }), { status: 200 });
    }
    return served(address, init);
  });
  show(<Pipelines root={root} link={link} editable />);
  fireEvent.click(await screen.findByText("4 models · 3 in a draft"));
  await screen.findByRole("list", { name: "Its models" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole("button", { name: "New model" })).toBeNull();
  expect(screen.queryByRole("button", { name: "New model here" })).toBeNull();
  cleanup();
  graph = [];
  resources = [];
  show(<Pipelines root={root} link={link} editable />);
  expect(
    await screen.findByText(/here by someone who may change this workspace's resources/),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New model" })).toBeNull();
});

test("choosing a pipeline opens its models, with the graph and a new model in its folder", async () => {
  show(<Pipelines root={root} link={link} editable />);
  fireEvent.click(await screen.findByText("4 models · 3 in a draft"));
  const models = await screen.findByRole("list", { name: "Its models" });
  expect(within(models).getAllByRole("listitem")).toHaveLength(4);
  expect(within(models).getByRole("link", { name: "daily_revenue" }).getAttribute("href")).toBe(
    `${link}/pipelines/edit/sales/daily_revenue`,
  );
  // A model a draft removes has no editor to open: it opens on the graph.
  expect(within(models).getByRole("link", { name: "gone" }).getAttribute("href")).toBe(
    `${link}/pipelines/graph?folder=sales&model=sales%2Fgone`,
  );
  expect(within(models).getByText("Removing")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "New model here" }));
  expect(location.pathname + location.search).toBe(`${link}/pipelines/new?folder=sales`);
});

test("with no models, the empty state says what pipelines are for and how to add one", async () => {
  graph = [];
  resources = [];
  show(<Pipelines root={root} link={link} editable />);
  expect(await screen.findByText("No pipelines yet")).toBeTruthy();
  expect(
    screen.getByText(
      /Apps, scripts and flows write the sources of truth; models write derived tables/,
    ),
  ).toBeTruthy();
  expect(screen.getByText("<path>.model.yaml")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "New model" }).length).toBeGreaterThan(0);
});

test("a production workspace reads its pipelines as deployed, and offers no New model", async () => {
  graph = [];
  resources = [];
  show(<Pipelines root={root} link={link} />);
  expect(await screen.findByText(/by promotion from its dev workspace/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New model" })).toBeNull();
  expect(asked).toContain(`${api}/models/graph`);
});
