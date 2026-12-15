// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { soonWords } from "./kit/format.ts";
import { pipelineStatusOf } from "./kit/pipelines.tsx";
import {
  type GraphModel,
  graphAddressNow,
  modelStartWords,
  pipelineHref,
  pipelineRows,
} from "./pipelines/pipelineRows.ts";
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
const vetbase = {
  path: "vetbase",
  description: "VetBase visits copied from old-records",
  file: true,
  keptIn: "repository" as const,
  draft: false,
};

let graph: GraphModel[] = [];
let order: string[] = [];
let resources: ReturnType<typeof deployed>[] = [];
let pipelines: (typeof vetbase & { title?: string; parent?: string; children?: string[] })[] = [];
let status: unknown = { runsAtOnce: 2, pausedFolders: [], models: [] };
const asked: string[] = [];
const sent: { address: string; body: unknown }[] = [];

beforeEach(() => {
  history.replaceState(null, "", "/");
  asked.length = 0;
  sent.length = 0;
  graph = [
    model("sales/daily_revenue"),
    model("sales/by_region", { draft: true }),
    model("sales/new_one", { draft: true }),
    model("top_customers"),
  ];
  order = [];
  pipelines = [];
  status = { runsAtOnce: 2, pausedFolders: [], models: [] };
  resources = [
    deployed("sales/daily_revenue", {
      body: { triggers: [{ type: "schedule", cron: "0 6 * * *" }, { type: "inputs" }] },
    }),
    deployed("sales/by_region", { ownership: "code" }),
    deployed("sales/gone"),
    deployed("top_customers"),
  ];
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    asked.push(address);
    if (init?.method === "PUT") {
      sent.push({ address, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({}), { status: 200 });
    }
    const path = address.split("?")[0] as string;
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (path === `${api}/models/graph`) {
      return json({ models: graph, edges: [], order, pipelines });
    }
    if (path === `${api}/resources`) return json({ items: resources });
    if (path === `${api}/models/status`) return json(status);
    return json({ items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("models are put in their pipelines, with what a draft adds, changes and removes", () => {
  const rows = pipelineRows({ models: graph }, resources);
  expect(rows.map((row) => row.folder)).toEqual(["", "sales"]);
  const sales = rows[1];
  expect(sales?.models.map((one) => [one.name, one.draft])).toEqual([
    ["by_region", "changed"],
    ["daily_revenue", null],
    ["new_one", "new"],
    // A model a draft removes comes last.
    ["gone", "removed"],
  ]);
  expect(sales?.drafted).toBe(3);
  // A model a draft removes is still kept until the deploy; one only a draft has is the console's.
  expect(sales?.places).toEqual({ console: 3, repository: 1 });
  expect(sales?.livesIn).toBe("both");
  // No run is recorded: every model is Never built.
  expect(sales?.health).toEqual({ status: "never_built", count: 3 });
  expect(sales?.lastAt).toBeNull();
});

test("a pipeline's models are in the order they run, and it starts as its first model does", () => {
  const rows = pipelineRows(
    {
      models: [
        model("vetbase/daily_visits", {
          inputs: [{ name: "vetbase/visits", kind: "model" }],
        }),
        model("vetbase/visits", { source: { path: "old-records", table: "visit" }, inputs: [] }),
      ],
      order: ["vetbase/visits", "vetbase/daily_visits"],
    },
    [
      deployed("vetbase/visits", {
        body: { triggers: [{ type: "schedule", cron: "0 2 * * *" }], mergeKey: ["visit_no"] },
      }),
      deployed("vetbase/daily_visits", { body: { triggers: [{ type: "inputs" }] } }),
    ],
  );
  const row = rows[0];
  expect(row?.models.map((one) => one.name)).toEqual(["visits", "daily_visits"]);
  expect(row?.starts).toEqual(["Every day at 02:00"]);
  expect(row?.models[0]?.mergeKey).toEqual(["visit_no"]);
  expect(modelStartWords(row?.models[1] as never)).toEqual(["After vetbase/visits"]);
  expect(
    modelStartWords({
      triggers: [{ type: "inputs" }],
      after: [],
      reads: ["invoices"],
      copies: null,
    }),
  ).toEqual(["When invoices change"]);
  expect(
    modelStartWords({
      triggers: [{ type: "schedule", cron: "0 * * * *", timezone: "Europe/Paris" }],
      after: [],
      reads: [],
      copies: null,
    }),
  ).toEqual(["Every hour at :00, Central European"]);
  expect(modelStartWords({ triggers: [], after: [], reads: [], copies: null })).toEqual([
    "By hand",
  ]);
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

test("where a pipeline lives counts its folder.yaml as well as its models (#668's walk)", () => {
  const rows = pipelineRows(
    {
      models: [model("vetbase/visits")],
      pipelines: [{ ...vetbase, keptIn: "console" }],
    },
    [deployed("vetbase/visits", { keptIn: "repository" })],
  );
  expect(rows[0]?.places).toEqual({ console: 1, repository: 1 });
  expect(rows[0]?.livesIn).toBe("both");
  const one = pipelineRows({ models: [model("vetbase/visits")], pipelines: [vetbase] }, [
    deployed("vetbase/visits", { keptIn: "repository" }),
  ]);
  expect(one[0]?.livesIn).toBe("repository");
});

test("a pipeline says what its folder.yaml says it is for; the models in none and a folder with no file say nothing (#668)", () => {
  const rows = pipelineRows(
    {
      models: [model("vetbase/visits"), model("lab/results"), model("loose")],
      pipelines: [
        { path: "lab", description: null, file: false, keptIn: null, draft: false },
        vetbase,
      ],
    },
    [],
  );
  expect(rows.map((row) => [row.folder, row.description])).toEqual([
    ["", ""],
    ["lab", ""],
    ["vetbase", "VetBase visits copied from old-records"],
  ]);
});

test("a new pipeline's draft file is listed with no models, as a draft never deployed", () => {
  const rows = pipelineRows(
    {
      models: [],
      pipelines: [{ ...vetbase, keptIn: "console", draft: true }],
    },
    [],
    {},
    { deployedFiles: [] },
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]?.models).toEqual([]);
  expect(rows[0]?.fileDraft).toBe("new");
  expect(rows[0]?.health).toBeNull();
});

test("a pipeline's health is its worst model's, and its next run the soonest of its models'", () => {
  const rows = pipelineRows(
    { models: graph },
    resources,
    {
      "sales/daily_revenue": {
        last: { status: "succeeded" },
        built: true,
        lastFinishedAt: "2026-12-01T10:00:00Z",
        nextRuns: ["2026-12-03T06:00:00Z", "2026-12-04T06:00:00Z"],
      },
      "sales/by_region": {
        last: { status: "failed" },
        lastFinishedAt: "2026-12-02T10:00:00Z",
        nextRuns: ["2026-12-02T23:00:00Z"],
      },
    },
    { pausedFolders: [] },
  );
  expect(rows[1]?.health).toEqual({ status: "failed", count: 1 });
  expect(rows[1]?.lastAt).toBe("2026-12-02T10:00:00Z");
  expect(rows[1]?.next).toEqual({ at: "2026-12-02T23:00:00Z" });
  // Paused as a whole, it has no next run.
  const paused = pipelineRows({ models: graph }, resources, {}, { pausedFolders: ["sales"] });
  expect(paused[1]?.paused).toBe(true);
  expect(paused[1]?.next).toBeNull();
  expect(pipelineStatusOf(["fresh", "stale", "never_built"])).toEqual({
    status: "stale",
    count: 1,
  });
  expect(pipelineStatusOf(["fresh", "fresh"])).toEqual({ status: "fresh", count: 2 });
  expect(pipelineStatusOf([])).toBeUndefined();
});

test("a time near now is said by its day: today's by the clock, then Tomorrow, a weekday, a date", () => {
  const now = new Date(2026, 11, 9, 12, 0);
  expect(soonWords(new Date(2026, 11, 9, 21, 0), now)).toBe("21:00");
  expect(soonWords(new Date(2026, 11, 10, 2, 0), now)).toBe("Tomorrow 02:00");
  expect(soonWords(new Date(2026, 11, 8, 20, 0), now)).toBe("Yesterday 20:00");
  expect(soonWords(new Date(2026, 11, 12, 5, 0), now)).toBe("Sat 05:00");
  expect(soonWords(new Date(2026, 11, 25, 5, 0), now)).toBe("Dec 25, 05:00");
});

test("a pipeline opens its page; the models in no pipeline open lineage, or their editor (#677)", () => {
  expect(pipelineHref(link, "sales/eu")).toBe(`${link}/pipelines/p/sales/eu`);
  expect(pipelineHref(link, "new")).toBe(`${link}/pipelines/p/new`);
  expect(pipelineHref(link, "")).toBe(`${link}/pipelines?view=lineage`);
  expect(pipelineHref(link, "", "orders")).toBe(`${link}/pipelines/edit/orders`);
  expect(pipelineHref(link, "sales", "sales/daily")).toBe(
    `${link}/pipelines/p/sales?model=sales%2Fdaily`,
  );
});

test("every old address of the pipeline graph has a place now (#677)", () => {
  expect(graphAddressNow(link, "?view=list&model=sales/daily")).toBe(
    `${link}/pipelines/p/sales?model=sales%2Fdaily`,
  );
  expect(graphAddressNow(link, "?model=sales%2Fdaily&focus=sales%2Fdaily&up=1&down=all")).toBe(
    `${link}/pipelines/p/sales?model=sales%2Fdaily`,
  );
  expect(graphAddressNow(link, "?focus=orders")).toBe(`${link}/pipelines/edit/orders`);
  expect(graphAddressNow(link, "?folder=vetbase")).toBe(`${link}/pipelines/p/vetbase`);
  expect(graphAddressNow(link, "?view=list")).toBe(`${link}/pipelines?view=list`);
  expect(graphAddressNow(link, "")).toBe(`${link}/pipelines?view=lineage`);
});

/** A pipeline's folder row in the shared list: its button opens and closes it in place. */
const folderButton = (name: RegExp | string) =>
  screen.findByRole("button", {
    name: typeof name === "string" ? new RegExp(`^${name}, folder`) : name,
  });

test("each pipeline is a folder row of the shared list, with its models' count and what starts it (#872)", async () => {
  show(<Pipelines root={root} link={link} editable />);
  const list = await screen.findByRole("treegrid", { name: "Pipelines" });
  const sales = await folderButton("sales");
  expect(sales.getAttribute("aria-label")).toBe("sales, folder, 4 models");
  const row = sales.closest("tr") as HTMLElement;
  expect(within(row).getByText(/^4 models · 3 drafts$/)).toBeTruthy();
  expect(screen.getAllByText(/Every day at 06:00/).length).toBeGreaterThan(0);
  // Its page is a button away, and in its menu.
  fireEvent.click(within(row).getByRole("button", { name: "Open sales" }));
  expect(location.pathname).toBe(`${link}/pipelines/p/sales`);
  // The models in no pipeline are at the top, after the folders, as every list's are.
  expect(within(list).getByRole("link", { name: "top_customers" })).toBeTruthy();
  // In a dev workspace the graph is asked for as the drafts will make it.
  expect(asked).toContain(`${api}/models/graph?drafts=true`);
  expect(asked).toContain(`${api}/resources?kind=model`);
});

test("a pipeline's ⋯ has the folder's actions in #859's order, with Open pipeline after New model in it", async () => {
  show(<Pipelines root={root} link={link} editable />);
  await folderButton("sales");
  fireEvent.click(screen.getByRole("button", { name: "Actions for the folder sales" }));
  const items = (await screen.findAllByRole("menuitem")).map((one) =>
    (one.textContent ?? "").replace(/(…|Title|sales\/).*$/, "$1"),
  );
  expect(items.slice(0, 3)).toEqual(["Open folder", "New model in sales", "Open pipeline"]);
  const edits = items.slice(3);
  if (edits.length) expect(edits[0]).toMatch(/^Edit folder…/);
  fireEvent.click(screen.getByRole("menuitem", { name: /^Open pipeline/ }));
  expect(location.pathname).toBe(`${link}/pipelines/p/sales`);
});

test("a pipeline opens in place to its models, each by its own name, and closes as every folder does", async () => {
  show(<Pipelines root={root} link={link} editable />);
  const sales = await folderButton("sales");
  expect(sales.getAttribute("aria-expanded")).toBe("true");
  const list = screen.getByRole("treegrid", { name: "Pipelines" });
  const daily = within(list).getByRole("link", { name: "daily_revenue" });
  expect(daily.getAttribute("href")).toBe(`${link}/pipelines/edit/sales/daily_revenue`);
  expect(daily.closest("tr")?.getAttribute("aria-level")).toBe("2");
  expect(within(list).getByRole("button", { name: "Edit sales/daily_revenue" })).toBeTruthy();
  // A model a draft removes has no editor to open: it opens on its pipeline's page.
  expect(within(list).getByRole("link", { name: "gone" }).getAttribute("href")).toBe(
    `${link}/pipelines/p/sales?model=sales%2Fgone`,
  );
  expect(within(list).getByText("Removing")).toBeTruthy();
  expect(within(list).getByText("Draft, never deployed")).toBeTruthy();
  fireEvent.click(sales);
  await waitFor(() =>
    expect(within(list).queryByRole("link", { name: "daily_revenue" })).toBeNull(),
  );
  expect(sales.getAttribute("aria-expanded")).toBe("false");
  // The folders closed are kept for the session, as on every list, not in the address.
  expect(location.search).toBe("");
  cleanup();
  show(<Pipelines root={root} link={link} editable />);
  expect((await folderButton("sales")).getAttribute("aria-expanded")).toBe("false");
  // Expand all opens it again.
  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  expect(await screen.findByRole("link", { name: "daily_revenue" })).toBeTruthy();
});

test("a search opens the pipeline a model or table is found in, and shows only what it finds", async () => {
  history.replaceState(null, "", "/?q=new_one");
  show(<Pipelines root={root} link={link} editable />);
  expect(await screen.findByRole("link", { name: "new_one" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "daily_revenue" })).toBeNull();
  expect(screen.queryByRole("link", { name: "top_customers" })).toBeNull();
  const sales = await folderButton("sales");
  expect(sales.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(sales);
  await waitFor(() => expect(sales.getAttribute("aria-expanded")).toBe("false"));
});

test("the list finds a pipeline by its description, and says where it lives", async () => {
  graph = [model("vetbase/visits"), model("lab/results")];
  resources = [deployed("vetbase/visits", { keptIn: "repository" }), deployed("lab/results")];
  pipelines = [vetbase];
  show(<Pipelines root={root} link={link} />);
  expect(await screen.findByText("VetBase visits copied from old-records")).toBeTruthy();
  expect(screen.getAllByText("In the repository").length).toBeGreaterThan(0);
  fireEvent.change(screen.getByPlaceholderText("Find a pipeline, model or table"), {
    target: { value: "old-records" },
  });
  expect(await screen.findByText("VetBase visits copied from old-records")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "lab" })).toBeNull();
});

test("Needs attention counts the pipelines with a model failing or behind, and opens them on it", async () => {
  status = {
    runsAtOnce: 2,
    pausedFolders: [],
    models: [
      {
        path: "sales/daily_revenue",
        folder: "sales",
        current: null,
        last: {
          id: "r1",
          pipelineRunId: null,
          status: "failed",
          finishedAt: "2026-12-01T10:00:00Z",
          error: null,
        },
        lastSucceededAt: null,
        inputsChanged: false,
        stale: false,
        paused: false,
        pausedBy: null,
        nextRunAt: null,
        nextRuns: [],
        waitsForInputs: true,
      },
    ],
  };
  show(<Pipelines root={root} link={link} editable />);
  const chip = await screen.findByRole("radio", { name: /Needs attention/ });
  await vi.waitFor(() => expect(chip.textContent).toContain("1"));
  fireEvent.click(chip);
  // The pipeline, opened on the model that needs attention, and nothing else.
  expect(await screen.findByRole("link", { name: "daily_revenue" })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("link", { name: "by_region" })).toBeNull());
  expect(screen.queryByRole("link", { name: "top_customers" })).toBeNull();
});

test("a paused pipeline says Paused for its last run and its next", async () => {
  status = { runsAtOnce: 2, pausedFolders: ["sales"], models: [] };
  show(<Pipelines root={root} link={link} editable />);
  const row = (await folderButton("sales")).closest("tr") as HTMLElement;
  await waitFor(() => expect(within(row).getAllByText("Paused").length).toBe(2));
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
  await folderButton("sales");
  expect(await screen.findByText(/Each model's status and last run are not shown/)).toBeTruthy();
  expect(screen.queryByText("Never built")).toBeNull();
  expect(screen.getAllByText("Not known").length).toBeGreaterThan(0);
  expect(screen.queryByRole("radio", { name: /Needs attention/ })).toBeNull();
});

test("New pipeline saves the draft of its folder.yaml and lists it, with its first model to add", async () => {
  show(<Pipelines root={root} link={link} editable />);
  fireEvent.click(await screen.findByRole("button", { name: "New pipeline" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Sales" } });
  expect(within(dialog).getByText(/Lowercase letters/)).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "sales" } });
  expect(within(dialog).getByText("There is a pipeline sales already.")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "lab" } });
  fireEvent.change(within(dialog).getByLabelText(/What it is for/), {
    target: { value: "Lab results by clinic" },
  });
  pipelines = [
    {
      path: "lab",
      description: "Lab results by clinic",
      file: true,
      keptIn: "console",
      draft: true,
    },
  ] as never;
  fireEvent.click(within(dialog).getByRole("button", { name: "Create draft and open" }));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({
    address: `${api}/drafts/lab/folder`,
    body: {
      kind: "folder",
      schemaVersion: 1,
      body: { description: "Lab results by clinic" },
      create: true,
    },
  });
  // Listed at once, empty, with the way to its first model.
  const lab = await folderButton("lab");
  const row = lab.closest("tr") as HTMLElement;
  expect(within(row).getByText(/No models/)).toBeTruthy();
  expect(within(row).getByRole("button", { name: "New model in lab" })).toBeTruthy();
});

test("without resource:write nothing offers a new model or pipeline (#494)", async () => {
  const served = globalThis.fetch;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if ((address.split("?")[0] ?? "").endsWith("/allowed")) {
      return new Response(JSON.stringify({ allowed: [] }), { status: 200 });
    }
    return served(address, init);
  });
  show(<Pipelines root={root} link={link} editable />);
  await folderButton("sales");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(
    screen.queryByRole("button", { name: "Edit sales/daily_revenue", hidden: true }),
  ).toBeNull();
  for (const name of ["New model", "New pipeline"]) {
    const button = screen.queryByRole("button", { name });
    expect(button === null || button.closest("fieldset[disabled]") !== null).toBe(true);
  }
});

test("with no models, the empty state offers both ways in, and the repository's in one line", async () => {
  graph = [];
  resources = [];
  show(<Pipelines root={root} link={link} editable />);
  expect(await screen.findByText("No pipelines yet")).toBeTruthy();
  expect(screen.getByText("<pipeline>/<model>.model.yaml")).toBeTruthy();
  expect(screen.getByRole("link", { name: "How to write a model" })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "New model" }).length).toBeGreaterThan(0);
  expect(screen.getAllByRole("button", { name: "New pipeline" }).length).toBeGreaterThan(0);
});

test("a production workspace reads its pipelines as deployed, and offers no New model", async () => {
  graph = [];
  resources = [];
  show(<Pipelines root={root} link={link} />);
  expect(await screen.findByText(/by promotion from its dev workspace/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New model" })).toBeNull();
  expect(asked).toContain(`${api}/models/graph`);
});

test("a sub-pipeline is a folder in its parent's, which opens in place; a search opens both (#764)", async () => {
  graph = [model("sales/daily_revenue"), model("sales/forecast/next_month")];
  resources = [deployed("sales/daily_revenue"), deployed("sales/forecast/next_month")];
  pipelines = [
    { ...vetbase, path: "sales", description: "", children: ["sales/forecast"] },
    { ...vetbase, path: "sales/forecast", description: "", parent: "sales", title: "Forecast" },
  ];
  show(<Pipelines root={root} link={link} editable />);
  const sales = await folderButton("sales");
  const row = sales.closest("tr") as HTMLElement;
  expect(within(row).getAllByText(/1 sub-pipeline/).length).toBeGreaterThan(0);
  const forecast = await folderButton(/^forecast, folder|^Forecast, folder/);
  expect(forecast.closest("tr")?.getAttribute("aria-level")).toBe("2");
  // Closing the parent hides it with its models.
  fireEvent.click(sales);
  await waitFor(() => expect(screen.queryByRole("link", { name: "next_month" })).toBeNull());
  expect(screen.queryByRole("button", { name: /^forecast, folder|^Forecast, folder/ })).toBeNull();
  cleanup();
  history.replaceState(null, "", "/?q=next_month");
  show(<Pipelines root={root} link={link} editable />);
  expect(await screen.findByRole("link", { name: "next_month" })).toBeTruthy();
  expect((await folderButton("sales")).getAttribute("aria-expanded")).toBe("true");
});
