// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildPipeline, type ModelGraphAnswer } from "./pipelines/graph.ts";
import { Lineage } from "./pipelines/Lineage.tsx";
import { lineageOf, searchMarks, startWords } from "./pipelines/lineage.ts";
import { show } from "./testing.tsx";

configure({ asyncUtilTimeout: 15_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

const read = (name: string, kind: "model" | "table" | "unknown" = "table") => ({
  name,
  line: 1,
  column: 15,
  kind,
});

const GRAPH: ModelGraphAnswer = {
  pipelines: [
    { path: "revenue", description: "Invoices by day and month.", file: true, draft: false },
  ],
  models: [
    {
      path: "revenue/invoice_days",
      folder: "revenue",
      writeMode: "replace",
      inputs: [read("invoices"), read("clinics")],
    },
    {
      path: "revenue/clinic_months",
      folder: "revenue",
      writeMode: "replace",
      inputs: [read("revenue/invoice_days", "model")],
    },
    {
      path: "practice/clinic_hours",
      folder: "practice",
      writeMode: "replace",
      inputs: [read("clinics")],
    },
    {
      path: "vetbase/visits",
      folder: "vetbase",
      writeMode: "merge",
      inputs: [],
      source: { path: "old-records", table: "visit" },
    },
    {
      path: "reports/totals",
      folder: "reports",
      writeMode: "replace",
      inputs: [read("revenue/clinic_months", "model")],
    },
    { path: "loose", folder: "", writeMode: "replace", inputs: [read("clinics")] },
  ],
  edges: [
    { from: "revenue/invoice_days", to: "revenue/clinic_months" },
    { from: "revenue/clinic_months", to: "reports/totals" },
  ],
  order: [
    "revenue/invoice_days",
    "practice/clinic_hours",
    "vetbase/visits",
    "loose",
    "revenue/clinic_months",
    "reports/totals",
  ],
};
const TABLES = [
  { name: "clinics", managedIn: "ui", rowCount: 3, status: "active" },
  { name: "invoices", managedIn: "ui", rowCount: 2774, status: "active" },
];

const fact = (path: string, over: Record<string, unknown> = {}) => ({
  path,
  folder: path.includes("/") ? path.split("/")[0] : "",
  current: null,
  last: {
    id: "r",
    pipelineRunId: null,
    status: "succeeded",
    finishedAt: "2026-12-09T02:00:00Z",
    error: null,
  },
  lastSucceededAt: "2026-12-09T02:00:00Z",
  inputsChanged: false,
  stale: false,
  paused: false,
  pausedBy: null,
  nextRunAt: null,
  ...over,
});

test("each pipeline is a lane in the order of its name, the models in no pipeline last, and a table sits beside the first lane that reads it", () => {
  const pipeline = buildPipeline({ deployed: GRAPH, tables: TABLES });
  const lineage = lineageOf(pipeline, { pipelines: [], paused: ["practice"] });
  expect(lineage.lanes.map((lane) => lane.path)).toEqual([
    "practice",
    "reports",
    "revenue",
    "vetbase",
    "",
  ]);
  const revenue = lineage.lanes.find((lane) => lane.path === "revenue");
  expect(revenue?.models.map((one) => one.id)).toEqual([
    "revenue/invoice_days",
    "revenue/clinic_months",
  ]);
  expect(revenue?.feeds).toEqual(["clinics", "invoices"]);
  expect(lineage.lanes.find((lane) => lane.path === "reports")?.readsLanes).toEqual(["revenue"]);
  expect(lineage.lanes.find((lane) => lane.path === "practice")?.paused).toBe(true);
  // clinics is read by practice first, so it is drawn beside practice; invoices beside revenue.
  expect(lineage.feedsBeside.get("practice")?.map((one) => one.id)).toEqual(["clinics"]);
  expect(lineage.feedsBeside.get("revenue")?.map((one) => one.id)).toEqual(["invoices"]);
  const visit = lineage.feeds.find((one) => one.kind === "source");
  expect(visit).toMatchObject({ name: "visit", source: "old-records", lanes: ["vetbase"] });
  expect(lineage.feeds.find((one) => one.id === "clinics")?.lanes).toEqual([
    "practice",
    "revenue",
    "",
  ]);
  expect(lineage.models).toBe(6);
  const marks = searchMarks(lineage, "CLINIC");
  expect(marks?.has("feed:clinics")).toBe(true);
  expect(marks?.has("revenue/clinic_months")).toBe(true);
  expect(marks?.has("lane:revenue")).toBe(false);
  expect(searchMarks(lineage, " ")).toBeUndefined();
});

test("a model's card says what starts it in the words of what it reads", () => {
  expect(startWords([], [])).toBe("By hand");
  expect(startWords([{ type: "inputs" }], [{ id: "invoices", model: false }])).toBe(
    "When invoices changes",
  );
  expect(startWords([{ type: "inputs" }], [{ id: "revenue/invoice_days", model: true }])).toBe(
    "After revenue/invoice_days",
  );
  expect(startWords([{ type: "schedule", cron: "0 2 * * *" }], [])).toBe("Every day at 02:00");
});

let status: unknown;
let statusFails = false;
/** How a read of one draft is answered: 502 when it fails, 404 when the draft is gone. */
let draftAnswer = 404;
let graph: ModelGraphAnswer = GRAPH;

beforeEach(() => {
  history.replaceState(null, "", "/");
  status = {
    runsAtOnce: 2,
    pausedFolders: [],
    models: [
      fact("revenue/invoice_days"),
      fact("revenue/clinic_months", {
        last: { id: "r2", pipelineRunId: null, status: "failed", finishedAt: null, error: null },
      }),
      fact("practice/clinic_hours"),
    ],
  };
  statusFails = false;
  graph = GRAPH;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string) => {
    const path = address.split("?")[0] as string;
    const json = (value: unknown, code = 200) =>
      new Response(JSON.stringify(value), { status: code });
    if (path === `${api}/models/graph`) return json(graph);
    if (path === `${api}/models/status`)
      return statusFails ? json({ title: "no" }, 500) : json(status);
    if (path.startsWith(`${api}/drafts/`)) return json({ title: "no" }, draftAnswer);
    if (path === `${api}/tables`) return json({ items: TABLES });
    if (path === `${api}/resources`)
      return json({
        items: [
          {
            path: "revenue/invoice_days",
            ownership: "ui",
            body: {
              triggers: [{ type: "inputs" }],
              tests: [{ type: "not_null", column: "day" }],
            },
          },
        ],
      });
    if (path.endsWith("/allowed")) return json({ allowed: ["resource:write"] });
    return json({ items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a closed lane lists every model as a chip, a failing one says so in a word, and opening it shows the cards", async () => {
  show(<Lineage root={root} link={link} editable={false} view="lineage" onView={() => {}} />);
  const revenue = await screen.findByRole("region", { name: "Pipeline revenue" });
  expect(within(revenue).getByText("Invoices by day and month.")).toBeTruthy();
  const chip = within(revenue).getByRole("link", { name: /revenue\/clinic_months, Failed/ });
  expect(within(chip).getByText("Failed")).toBeTruthy();
  expect(chip.getAttribute("href")).toBe(
    `${link}/pipelines/p/revenue?model=revenue%2Fclinic_months`,
  );
  expect(within(revenue).getByRole("link", { name: "Open pipeline" }).getAttribute("href")).toBe(
    `${link}/pipelines/p/revenue`,
  );
  const opener = within(revenue).getByRole("button", { expanded: false });
  fireEvent.click(opener);
  expect(opener.getAttribute("aria-expanded")).toBe("true");
  expect(new URLSearchParams(location.search).get("open")).toBe("revenue");
  const cards = within(revenue).getByRole("list", { name: /in run order/ });
  expect(
    [...cards.querySelectorAll("[data-model-card]")].map((one) =>
      one.getAttribute("data-model-card"),
    ),
  ).toEqual(["revenue/invoice_days", "revenue/clinic_months"]);
  expect(within(cards).getByText("When invoices and clinics change")).toBeTruthy();
  // The facts say the worst status of the workspace, with how many have it.
  const facts = document.querySelector("[data-lineage-facts]") as HTMLElement;
  expect(within(facts).getByText("Failed")).toBeTruthy();
  expect(within(facts).getByText(/1 of 6/)).toBeTruthy();
  // A table opens its page; a data source's table, its source.
  expect(screen.getByRole("link", { name: /invoices/ }).getAttribute("href")).toBe(
    `${link}/tables/invoices`,
  );
  expect(screen.getByRole("link", { name: /^visit/ }).getAttribute("href")).toBe(
    `${link}/sources/old-records?item=visit`,
  );
  // The models in no pipeline have no page.
  const loose = screen.getByRole("region", { name: "Pipeline Not in a pipeline" });
  expect(within(loose).queryByRole("link", { name: "Open pipeline" })).toBeNull();
  expect(
    within(loose)
      .getByRole("link", { name: /^loose/ })
      .getAttribute("href"),
  ).toBe(`${link}/pipelines/edit/loose`);
  expect(document.body.textContent).not.toMatch(/folder/i);
});

test("when the runs cannot be read no status is drawn, and it says why", async () => {
  statusFails = true;
  show(<Lineage root={root} link={link} editable={false} view="lineage" onView={() => {}} />);
  await screen.findByRole("region", { name: "Pipeline revenue" });
  expect(await screen.findByText(/statuses are not known/)).toBeTruthy();
  expect(screen.queryByText("Never built")).toBeNull();
  expect(screen.queryByText("Fresh")).toBeNull();
});

test("a search marks the lanes, chips and tables it finds, and says when nothing is found", async () => {
  history.replaceState(null, "", "/?q=hours");
  show(<Lineage root={root} link={link} editable={false} view="lineage" onView={() => {}} />);
  const chip = await screen.findByRole("link", { name: /practice\/clinic_hours/ });
  expect(chip.className).toContain("ring-action");
  cleanup();
  history.replaceState(null, "", "/?q=nothing-like-it");
  show(<Lineage root={root} link={link} editable={false} view="lineage" onView={() => {}} />);
  expect(await screen.findByText(/No pipeline, model or table here has a name near/)).toBeTruthy();
});

test("with no models, it says what a pipeline is and how to make one", async () => {
  graph = { models: [], edges: [], order: [] };
  show(<Lineage root={root} link={link} editable view="lineage" onView={() => {}} />);
  expect(await screen.findByText("No pipelines yet")).toBeTruthy();
});

test("at a tablet's width the tables are a row of chips above the lanes, and each lane says what it reads", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  show(<Lineage root={root} link={link} editable={false} view="lineage" onView={() => {}} />);
  const revenue = await screen.findByRole("region", { name: "Pipeline revenue" });
  expect(within(revenue).getByText(/^Reads/)).toBeTruthy();
  const tables = screen.getByRole("region", { name: "Tables and sources" });
  expect(tables.querySelector('[data-feed="invoices"]')).toBeTruthy();
  // No line is drawn when the tables are not beside the lanes.
  expect(document.querySelector("[data-lineage] svg.absolute")).toBeNull();
});

test("a draft that cannot be read is said, not drawn as it is deployed, and Try again reads it (#1222)", async () => {
  graph = {
    ...GRAPH,
    models: GRAPH.models.map((one, at) => (at === 0 ? { ...one, draft: true } : one)),
  };
  draftAnswer = 502;
  show(<Lineage root={root} link={link} editable view="lineage" onView={() => {}} />);
  await screen.findByText(/Could not load the pipelines' lineage/);
  expect(screen.queryByRole("region", { name: "Pipeline revenue" })).toBeNull();
  // Deployed or deleted since: there is no draft, and that is no failure.
  draftAnswer = 404;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("region", { name: "Pipeline revenue" })).toBeTruthy();
});
