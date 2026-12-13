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

test("Rename moves each model and the file to the new name in one draft", async () => {
  show(<PipelinePage root={root} link={link} path="sales" editable />);
  fireEvent.click(await screen.findByRole("button", { name: "More for sales" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /Rename/ }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("New name"), { target: { value: "revenue" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rename in a draft" }));
  await waitFor(() => expect(posted.some((one) => one.path === `${api}/drafts/batch`)).toBe(true));
  const batch = posted.find((one) => one.path === `${api}/drafts/batch`)?.body as {
    changes: { path: string; to?: string; kind: string }[];
  };
  expect(batch.changes.map((one) => [one.path, one.to, one.kind])).toEqual(
    expect.arrayContaining([
      ["sales/daily", "revenue/daily", "model"],
      ["sales/weekly", "revenue/weekly", "model"],
      ["sales/folder", "revenue/folder", "folder"],
    ]),
  );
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
