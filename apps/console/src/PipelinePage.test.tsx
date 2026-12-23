// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PipelinePage } from "./pipelines/PipelinePage.tsx";
import { show } from "./testing.tsx";

configure({ asyncUtilTimeout: 15_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

const read = (name: string, kind = "table") => ({ name, line: 1, column: 15, kind });

const DEPLOYED = {
  models: [
    { path: "sales/daily", folder: "sales", writeMode: "replace", inputs: [read("orders")] },
    {
      path: "sales/weekly",
      folder: "sales",
      writeMode: "merge",
      inputs: [read("sales/daily", "model")],
    },
  ],
  edges: [{ from: "sales/daily", to: "sales/weekly" }],
  order: ["sales/daily", "sales/weekly"],
  pipelines: [{ path: "sales", description: "Sales by day", file: true, keptIn: "console" }],
};

/** Whether the window is a tablet's or wider: the columns are the view from there up. */
let wide = false;
let graph: unknown = DEPLOYED;
let status: unknown = { runsAtOnce: 4, pausedFolders: [], models: [] };
let statusFails = false;
/** How a read of one draft is answered: 502 when it fails, 404 when the draft is gone. */
let draftAnswer = 404;
let posted: { path: string; method: string; body: unknown }[] = [];
let plan: unknown;

const fact = (path: string, over: Record<string, unknown> = {}) => ({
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

beforeEach(() => {
  history.replaceState(null, "", "/");
  wide = false;
  graph = DEPLOYED;
  status = { runsAtOnce: 4, pausedFolders: [], models: [] };
  statusFails = false;
  posted = [];
  plan = {
    running: false,
    modelRuns: 2,
    models: [
      {
        path: "sales/daily",
        paused: false,
        whole: true,
        window: null,
        running: null,
        last: null,
      },
      {
        path: "sales/weekly",
        paused: false,
        whole: true,
        window: null,
        running: null,
        last: null,
      },
    ],
  };
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: wide && query.includes("min-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const [path] = address.split("?");
    const method = init?.method ?? "GET";
    const json = (value: unknown, code = 200) =>
      new Response(JSON.stringify(value), { status: code });
    if (method !== "GET") {
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      posted.push({ path: path as string, method, body });
      if (path === `${api}/models/run`)
        return body?.check ? json({ plan }) : json({ pipelineRun: { id: "pr9" } }, 201);
      return json({});
    }
    if (path === `${api}/models/status`)
      return statusFails ? json({ error: { message: "no" } }, 500) : json(status);
    if (path === `${api}/models/graph`) return json(graph);
    if (path?.startsWith(`${api}/drafts/`)) return json({ title: "no" }, draftAnswer);
    if (path === `${api}/move-effects/sales`) {
      const to = new URLSearchParams(address.split("?")[1]).get("to") ?? "";
      const moves = ["sales/daily", "sales/weekly", "sales/folder"].map((one) => ({
        kind: one.endsWith("folder") ? "folder" : "model",
        key: one,
        path: one,
        to: `${to}${one.slice("sales".length)}`,
        title: null,
        ownership: "ui",
        file: null,
        places: [],
      }));
      return json({
        from: "sales",
        to,
        moves,
        kinds: { model: 2, folder: 1 },
        rewrites: [],
        code: [],
        lines: [],
        moreLines: 0,
        beside: [],
        blocked: [],
        changes: 3,
        limit: 500,
        problem: null,
      });
    }
    if (path === `${api}/tables`)
      return json({
        items: [{ name: "orders", managedIn: "ui", rowCount: 1204, status: "active" }],
      });
    if (path === `${api}/resources`)
      return json({
        items: [
          {
            path: "sales/daily",
            ownership: "ui",
            version: 1,
            body: { triggers: [{ type: "schedule", cron: "0 6 * * *" }] },
          },
          {
            path: "sales/weekly",
            ownership: "ui",
            version: 1,
            body: { triggers: [{ type: "inputs" }] },
          },
        ],
      });
    return json({ items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("from a tablet up, its models are columns in run order, between what feeds them and what uses them", async () => {
  wide = true;
  show(<PipelinePage root={root} link={link} path="sales" editable={false} />);
  const columns = await screen.findByRole("heading", { name: "Models, in run order" });
  expect(columns).toBeTruthy();
  expect(screen.getByRole("heading", { name: "From" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Used by" })).toBeTruthy();
  const cards = [...document.querySelectorAll("[data-model-card]")].map((one) =>
    one.getAttribute("data-model-card"),
  );
  expect(cards).toEqual(["sales/daily", "sales/weekly"]);
  // The table it reads is outside the pipeline, a dashed card in From.
  const outside = [...document.querySelectorAll("[data-outside]")].map((one) => one.textContent);
  expect(outside).toEqual(expect.arrayContaining([expect.stringContaining("orders")]));
  // The last model is read by nothing yet: said where its readers would be.
  expect(screen.getByText(/Nothing reads it yet/)).toBeTruthy();
});

test("choosing a card opens its panel in the address, and Esc closes it and gives focus back", async () => {
  wide = true;
  show(<PipelinePage root={root} link={link} path="sales" editable={false} />);
  await screen.findByRole("heading", { name: "Models, in run order" });
  const button = await waitFor(() => {
    const found = document.querySelector('[data-model-card="sales/weekly"] [data-card-button]');
    if (!found) throw new Error("no card");
    return found as HTMLElement;
  });
  button.focus();
  fireEvent.click(button);
  await waitFor(() =>
    expect(new URLSearchParams(location.search).get("model")).toBe("sales/weekly"),
  );
  const panel = await waitFor(() => {
    const found = document.querySelector('[data-model-panel="sales/weekly"]');
    if (!found) throw new Error("no panel");
    return found as HTMLElement;
  });
  expect(within(panel).getByText("How it works")).toBeTruthy();
  // What it reads is a press away, inside the pipeline.
  expect(within(panel).getByRole("button", { name: /sales\/.?daily/ })).toBeTruthy();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await waitFor(() => expect(new URLSearchParams(location.search).get("model")).toBeNull());
  await waitFor(() =>
    expect(
      document.activeElement?.closest("[data-model-card]")?.getAttribute("data-model-card"),
    ).toBe("sales/weekly"),
  );
});

test("on a phone its models are a list in run order, and the statuses that cannot be read are said", async () => {
  statusFails = true;
  show(<PipelinePage root={root} link={link} path="sales" editable={false} />);
  const list = await screen.findByLabelText("Models, in run order");
  const rows = within(list).getAllByRole("row").slice(1);
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("sales/daily"),
    expect.stringContaining("sales/weekly"),
  ]);
  expect(await within(list).findAllByText("Not known")).toHaveLength(2);
});

test("a pipeline no model is in says so, with the way to every pipeline", async () => {
  show(<PipelinePage root={root} link={link} path="nope" editable={false} />);
  expect(await screen.findByText("No pipeline nope")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Every pipeline" }).getAttribute("href")).toContain(
    "/pipelines",
  );
});

test("Run says what the pipeline's run will do before it starts, then starts it", async () => {
  show(<PipelinePage root={root} link={link} path="sales" editable={false} />);
  fireEvent.click(await screen.findByRole("button", { name: "Run the pipeline sales" }));
  const item = await screen.findByRole("menuitem", { name: /Run the pipeline/ });
  await waitFor(() => expect(item.textContent).toContain("2 models, sales/daily first"));
  expect(posted[0]).toMatchObject({
    path: `${api}/models/run`,
    body: { pipeline: "sales", check: true },
  });
  fireEvent.click(item);
  const dialog = await screen.findByRole("dialog", { name: "Run the pipeline" });
  fireEvent.click(await within(dialog).findByRole("button", { name: "Run 2 models" }));
  await waitFor(() =>
    expect(posted.at(-1)).toMatchObject({ path: `${api}/models/run`, body: { pipeline: "sales" } }),
  );
  expect((posted.at(-1)?.body as { check?: boolean } | undefined)?.check).toBeUndefined();
});

test("a change found in a data source, and a source not set up, are said in the list and the panel (#574, #597)", async () => {
  graph = {
    models: [
      {
        path: "vetbase/visits",
        folder: "vetbase",
        writeMode: "merge",
        inputs: [],
        source: { path: "old-records", table: "visit", setUp: false },
        finding: {
          id: "f1",
          source: "old-records",
          table: "visit",
          extract: "vetbase/visits",
          is: "extract",
          headline: "old-records changed on 7 December at 14:20 UTC, and it breaks vetbase/visits.",
          text: "old-records changed. `fee_amt` is now text.",
        },
      },
    ],
    edges: [],
    order: ["vetbase/visits"],
  };
  status = {
    runsAtOnce: 4,
    pausedFolders: [],
    models: [fact("vetbase/visits", { folder: "vetbase" })],
  };
  show(<PipelinePage root={root} link={link} path="vetbase" editable={false} />);
  const list = await screen.findByLabelText("Models, in run order");
  expect(await within(list).findByText(/and it breaks vetbase\/visits/)).toBeTruthy();
  expect(within(list).getByText(/Extract from old-records, not set up here/)).toBeTruthy();
  history.replaceState(null, "", "/?model=vetbase%2Fvisits");
  cleanup();
  show(<PipelinePage root={root} link={link} path="vetbase" editable={false} />);
  const said = await screen.findByText(/old-records changed\./);
  expect(said.querySelector("code")?.textContent).toBe("fee_amt");
  expect(screen.getByText(/old-records is not set up in this workspace/)).toBeTruthy();
});

test("Rename opens the shared folder move: it shows what moves, saves one move, and goes to the new name", async () => {
  show(<PipelinePage root={root} link={link} path="sales" editable />);
  fireEvent.click(await screen.findByRole("button", { name: "More for sales" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /Rename/ }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "revenue" } });
  const go = await within(dialog).findByRole(
    "button",
    { name: "Move 3 resources" },
    { timeout: 3000 },
  );
  expect(within(dialog).getByText("sales/weekly")).toBeTruthy();
  fireEvent.click(go);
  await waitFor(() => expect(posted.some((one) => one.path === `${api}/drafts/batch`)).toBe(true));
  const batch = posted.find((one) => one.path === `${api}/drafts/batch`)?.body;
  expect(batch).toEqual({ move: { from: "sales", to: "revenue" } });
  await waitFor(() => expect(location.pathname).toBe(`${link}/pipelines/p/revenue`));
});

test("Pause this pipeline pauses its folder, and a paused workspace is said as the reason it waits", async () => {
  show(<PipelinePage root={root} link={link} path="sales" editable />);
  fireEvent.click(await screen.findByRole("button", { name: "More for sales" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /Pause this pipeline/ }));
  await waitFor(() =>
    expect(
      posted.some((one) => one.method === "PUT" && one.path === `${api}/models/pauses/sales`),
    ).toBe(true),
  );
  cleanup();
  status = {
    runsAtOnce: 4,
    pausedFolders: [],
    models: [fact("sales/daily", { paused: true, pausedBy: "workspace" })],
  };
  history.replaceState(null, "", "/?tab=settings");
  show(<PipelinePage root={root} link={link} path="sales" editable />);
  expect(await screen.findByText(/It waits now because this workspace is paused/)).toBeTruthy();
});

/** Revenue, with its own models and a sub-pipeline, Forecast, that reads it (#763). */
const PARENT = {
  models: [
    { path: "revenue/daily", folder: "revenue", writeMode: "replace", inputs: [read("orders")] },
    {
      path: "revenue/forecast/next",
      folder: "revenue/forecast",
      writeMode: "replace",
      inputs: [read("revenue/daily", "model")],
    },
    {
      path: "revenue/forecast/base",
      folder: "revenue/forecast",
      writeMode: "replace",
      inputs: [read("orders")],
    },
    {
      path: "revenue/summary",
      folder: "revenue",
      writeMode: "replace",
      inputs: [read("revenue/forecast/next", "model")],
    },
  ],
  edges: [
    { from: "revenue/daily", to: "revenue/forecast/next" },
    { from: "revenue/forecast/next", to: "revenue/summary" },
  ],
  order: ["revenue/daily", "revenue/forecast/base", "revenue/forecast/next", "revenue/summary"],
  pipelines: [
    {
      path: "revenue",
      title: "Revenue",
      description: null,
      file: true,
      keptIn: "console",
      parent: null,
      children: ["revenue/forecast"],
    },
    {
      path: "revenue/forecast",
      title: "Forecast",
      description: null,
      file: true,
      keptIn: "console",
      parent: "revenue",
      children: [],
    },
  ],
};

test("a parent's page shows a sub-pipeline as a group at its first model's place, which opens in place and keeps it in the address", async () => {
  wide = true;
  graph = PARENT;
  show(<PipelinePage root={root} link={link} path="revenue" editable={false} />);
  await screen.findByRole("heading", { name: "Models, in run order" });
  const cards = () =>
    [...document.querySelectorAll("[data-model-card]")].map((one) =>
      one.getAttribute("data-model-card"),
    );
  // Closed: its own models, and the sub-pipeline at the place of its first model in run order.
  expect(cards()).toEqual(["revenue/daily", "group:revenue/forecast", "revenue/summary"]);
  const group = screen.getByRole("article", { name: "Sub-pipeline Forecast" });
  expect(group.textContent).toContain("Sub-pipeline · 2 models");
  expect(group.textContent).toContain("revenue/forecast");
  const open = within(group).getByRole("button", { expanded: false });
  fireEvent.click(open);
  await waitFor(() =>
    expect(cards()).toEqual([
      "revenue/daily",
      "group:revenue/forecast",
      "revenue/forecast/base",
      "revenue/forecast/next",
      "revenue/summary",
    ]),
  );
  expect(location.search).toContain("open=revenue%2Fforecast");
  expect(within(group).getByRole("button", { expanded: true })).toBeTruthy();
});

test("a parent's list view shows the same group as a row that opens", async () => {
  graph = PARENT;
  show(<PipelinePage root={root} link={link} path="revenue" editable={false} />);
  const list = await screen.findByLabelText("Models, in run order");
  expect(within(list).getByText("Forecast")).toBeTruthy();
  // Its own two models and the closed group; opened, the group's two models under it.
  const shown = () => within(list).getAllByRole("row").length;
  const closed = shown();
  expect(within(list).queryByText("revenue/forecast/base")).toBeNull();
  fireEvent.click(within(list).getByText("Forecast"));
  expect(await within(list).findByText("revenue/forecast/base")).toBeTruthy();
  expect(shown()).toBe(closed + 2);
});

test("a parent's run confirmation groups what runs by pipeline and sub-pipeline, says what a pause skips, and names the count", async () => {
  graph = PARENT;
  const one = (path: string, pipeline: string, over: Record<string, unknown> = {}) => ({
    path,
    pipeline,
    paused: false,
    heldBy: null,
    whole: true,
    window: null,
    running: null,
    last: null,
    ...over,
  });
  plan = {
    running: false,
    modelRuns: 2,
    models: [
      one("revenue/daily", "revenue"),
      one("revenue/forecast/base", "revenue/forecast", {
        paused: true,
        heldBy: "revenue/forecast",
      }),
      one("revenue/forecast/next", "revenue/forecast", {
        paused: true,
        heldBy: "revenue/forecast",
      }),
      one("revenue/summary", "revenue"),
    ],
    pipelines: [
      { path: "revenue", title: "Revenue", parent: null },
      { path: "revenue/forecast", title: "Forecast", parent: "revenue" },
    ],
  };
  show(<PipelinePage root={root} link={link} path="revenue" editable={false} />);
  fireEvent.click(await screen.findByRole("button", { name: "Run the pipeline revenue" }));
  const item = await screen.findByRole("menuitem", { name: /Run the pipeline/ });
  await waitFor(() =>
    expect(item.textContent).toContain(
      "4 models with 1 sub-pipeline, revenue/daily first · 2 paused and skipped",
    ),
  );
  fireEvent.click(item);
  const dialog = await screen.findByRole("dialog", { name: "Run the pipeline" });
  const parent = await within(dialog).findByRole("region", { name: "Pipeline Revenue" });
  // Each group counts its own models, its sub-pipelines apart (#817): the groups add up to 4.
  const heading = within(parent).getByRole("heading", { level: 3, name: /Revenue/ });
  expect(heading.textContent).toContain("2 models and 1 sub-pipeline");
  expect(heading.textContent).not.toContain("skipped");
  const sub = within(parent).getByRole("region", { name: "Sub-pipeline Forecast" });
  expect(sub.textContent).toContain("2 models · 2 skipped");
  expect(sub.textContent).toContain("Paused with revenue/forecast, so a run skips it");
  expect(dialog.textContent).toContain("A pause holds 2 other models, so the run skips them.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Run 2 models" }));
  await waitFor(() =>
    expect(posted.at(-1)).toMatchObject({
      path: `${api}/models/run`,
      body: { pipeline: "revenue" },
    }),
  );
});

test("a sub-pipeline whose parent is paused says so, with a link to the parent, and its switch shows it", async () => {
  graph = PARENT;
  status = {
    runsAtOnce: 4,
    pausedFolders: ["revenue"],
    pipelinePauses: [{ path: "revenue", at: "2026-12-12T10:00:00Z", byName: "Ana", reason: "" }],
    models: [
      fact("revenue/forecast/next", {
        folder: "revenue/forecast",
        pausedBy: "folder",
        pausedByFolder: "revenue",
      }),
    ],
  };
  history.replaceState(null, "", "/?tab=settings");
  show(<PipelinePage root={root} link={link} path="revenue/forecast" editable />);
  const said = await screen.findAllByText(/Paused with its parent,/);
  const parentLink = within(said[0] as HTMLElement).getByRole("link", { name: "Revenue" });
  expect(parentLink.getAttribute("href")).toBe(`${link}/pipelines/p/revenue`);
  const toggle = screen.getByRole("switch", { name: /Pause this pipeline/ }) as HTMLInputElement;
  expect(toggle.getAttribute("aria-checked") ?? String(toggle.checked)).toBe("true");
  expect(toggle.disabled || toggle.getAttribute("aria-disabled") === "true").toBe(true);
});

test("a draft that cannot be read is said, not drawn as it is deployed, and Try again reads it (#1222)", async () => {
  graph = {
    ...DEPLOYED,
    models: DEPLOYED.models.map((one, at) => (at === 0 ? { ...one, draft: true } : one)),
  };
  draftAnswer = 502;
  show(<PipelinePage root={root} link={link} path="sales" editable />);
  await screen.findByText(/Could not load the pipeline/);
  expect(screen.queryByText("sales/weekly")).toBeNull();
  draftAnswer = 404;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect((await screen.findAllByText(/weekly/)).length).toBeGreaterThan(0);
  expect(screen.queryByText(/Could not load the pipeline/)).toBeNull();
});
