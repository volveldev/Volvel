// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PipelineGraph } from "./pipelines/PipelineGraph.tsx";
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
};

const DRAFTED = {
  models: [
    { ...DEPLOYED.models[0], draft: false },
    { ...DEPLOYED.models[1], draft: false },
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

/** Whether the window is a tablet's or wider: running is offered from there up. */
let wide = false;
/** What `GET /models/status` answers, and the writes the test saw. */
let status: unknown = { runsAtOnce: 4, pausedFolders: [], models: [] };
let statusFails = false;
let posted: { path: string; method: string; body: unknown }[] = [];
let runRefusal: { status: number; message: string } | undefined;
/** The deployed body of sales/daily beyond its triggers and tests, and what a check answers. */
let dailyBody: Record<string, unknown> = {};
let checkAnswer: { status: number; body: unknown } | undefined;
/** The deployed graph `GET /models/graph` answers. */
let deployedGraph: unknown = DEPLOYED;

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
const ended = (status: string, over: Record<string, unknown> = {}) => ({
  id: "mr1",
  pipelineRunId: "pr1",
  status,
  finishedAt: "2026-12-04T10:00:00Z",
  error: null,
  rows: null,
  ...over,
});

beforeEach(() => {
  // The list view: a phone has the graph too, and opens on it (#506).
  history.replaceState(null, "", "/?view=list");
  wide = false;
  status = { runsAtOnce: 4, pausedFolders: [], models: [] };
  statusFails = false;
  posted = [];
  runRefusal = undefined;
  dailyBody = {};
  checkAnswer = undefined;
  deployedGraph = DEPLOYED;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: wide && query.includes("min-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const [path, query] = address.split("?");
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      posted.push({
        path: path as string,
        method,
        body: init?.body ? JSON.parse(init.body as string) : undefined,
      });
      const asked = init?.body ? JSON.parse(init.body as string) : {};
      if (path === `${api}/models/run` && asked.check && checkAnswer)
        return new Response(JSON.stringify(checkAnswer.body), { status: checkAnswer.status });
      if (path === `${api}/models/run` && runRefusal)
        return new Response(JSON.stringify({ code: "refused", title: runRefusal.message }), {
          status: runRefusal.status,
        });
      if (path === `${api}/models/run`)
        return new Response(JSON.stringify({ pipelineRun: { id: "pr9" } }), { status: 201 });
      return new Response(null, { status: 204 });
    }
    if (path === `${api}/models/status`)
      return statusFails
        ? new Response(JSON.stringify({ error: { message: "no" } }), { status: 500 })
        : new Response(JSON.stringify(status), { status: 200 });
    const body =
      path === `${api}/models/graph`
        ? query?.includes("drafts")
          ? DRAFTED
          : deployedGraph
        : path === `${api}/tables`
          ? { items: [{ name: "orders", managedIn: "ui", rowCount: 1204, status: "active" }] }
          : path === `${api}/resources`
            ? {
                items: [
                  {
                    path: "sales/daily",
                    ownership: "code",
                    body: {
                      triggers: [{ type: "inputs" }],
                      tests: [{ type: "not_null", column: "day" }],
                      ...dailyBody,
                    },
                  },
                ],
              }
            : path === `${api}/drafts/sales/monthly`
              ? { body: { triggers: [{ type: "schedule", cron: "0 6 * * *" }] } }
              : { items: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("on a phone, the list is in run order, each model with its status, and says it shows status only", async () => {
  show(<PipelineGraph root={root} path="sales" link={link} editable />);
  const list = await screen.findByLabelText("Models in run order");
  const rows = within(list).getAllByRole("row").slice(1);
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("sales/daily"),
    expect.stringContaining("sales/weekly"),
  ]);
  // No run has been recorded for either.
  expect(within(list).getAllByText("Never built")).toHaveLength(2);
  // The runner answered: the filter for what needs attention is offered.
  expect(screen.getByText(/Only failing or stale/)).toBeTruthy();
  fireEvent.click(within(list).getAllByText("sales/daily")[0] as HTMLElement);
  const drawer = await screen.findByRole("dialog");
  expect(within(drawer).getByText("In the repository")).toBeTruthy();
  expect(within(drawer).getByText("When its inputs change")).toBeTruthy();
  expect(within(drawer).getByRole("button", { name: /Open editor/ })).toBeTruthy();
  expect(within(drawer).queryByRole("button", { name: /^Run/ })).toBeNull();
  // Status only on purpose (#404, #506), and said so.
  expect(within(drawer).getByText(/On a phone the graph shows status only/)).toBeTruthy();
});

test("an extract whose data source is not set up here says so in the list and its sheet (#574)", async () => {
  deployedGraph = {
    models: [
      {
        path: "vetbase/visits",
        folder: "vetbase",
        writeMode: "merge",
        inputs: [],
        source: { path: "old-records", table: "visit", setUp: false },
      },
    ],
    edges: [],
    order: ["vetbase/visits"],
  };
  show(<PipelineGraph root={root} path="vetbase" link={link} editable />);
  const list = await screen.findByLabelText("Models in run order");
  expect(await within(list).findByText(/Extract from old-records, not set up here/)).toBeTruthy();
  fireEvent.click(within(list).getAllByText("vetbase/visits")[0] as HTMLElement);
  const drawer = await screen.findByRole("dialog");
  expect(
    within(drawer).getByText(
      /old-records is not set up in this workspace, so a worker has nothing/,
    ),
  ).toBeTruthy();
  expect(within(drawer).getByRole("link", { name: "Data sources" }).getAttribute("href")).toBe(
    // It opens the one Connect form there, with the source in (kit/SourceForm.tsx).
    `${link}/sources?setup=old-records`,
  );
});

test("a change found in a data source marks the extract and the model it breaks, in the list, the card and the sheet (#597)", async () => {
  const mark = (is: "extract" | "breaks", text: string) => ({
    id: "f1",
    source: "old-records",
    table: "visit",
    extract: "vetbase/visits",
    is,
    headline: "old-records changed on 7 December at 14:20 UTC, and it breaks vetbase/visits.",
    text,
  });
  deployedGraph = {
    models: [
      {
        path: "vetbase/visits",
        folder: "vetbase",
        writeMode: "merge",
        inputs: [],
        source: { path: "old-records", table: "visit" },
        finding: mark("extract", "old-records changed. `fee_amt` is now text."),
      },
      {
        path: "vetbase/daily",
        folder: "vetbase",
        writeMode: "replace",
        inputs: [{ name: "vetbase/visits", line: 1, column: 1, kind: "model" }],
        finding: mark("breaks", "A change in old-records breaks this model: `text * integer`"),
      },
    ],
    edges: [{ from: "vetbase/visits", to: "vetbase/daily" }],
    order: ["vetbase/visits", "vetbase/daily"],
  };
  history.replaceState(null, "", "/?view=list");
  show(<PipelineGraph root={root} path="vetbase" link={link} editable />);
  const list = await screen.findByLabelText("Models in run order");
  await waitFor(() =>
    expect(within(list).getAllByText(/and it breaks vetbase\/visits/)).toHaveLength(2),
  );
  fireEvent.click(within(list).getAllByText("vetbase/visits")[0] as HTMLElement);
  const drawer = await screen.findByRole("dialog");
  // Said as the editors say it, its names as code.
  const said = within(drawer).getByText(/old-records changed\./);
  expect(said.textContent).toBe("old-records changed. fee_amt is now text.");
  expect(said.querySelector("code")?.textContent).toBe("fee_amt");
  expect(
    within(drawer).getByRole("link", { name: "Open old-records.visit" }).getAttribute("href"),
  ).toBe(`${link}/sources/old-records?item=visit`);
});

test("on a phone the graph is offered beside the list, opens first, and a card's details are a sheet over it", async () => {
  history.replaceState(null, "", "/?model=sales/daily");
  show(<PipelineGraph root={root} path="sales" link={link} editable />);
  const views = await screen.findByRole("radiogroup", { name: "View" });
  expect(within(views).getByRole("radio", { name: "Graph" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  // Not a dialog over the screen: a sheet over the graph's foot, the graph above it in use.
  const sheet = await screen.findByRole("region", { name: "The model chosen" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(within(sheet).getByText("In the repository")).toBeTruthy();
  expect(within(sheet).getByText(/On a phone the graph shows status only/)).toBeTruthy();
  expect(within(sheet).queryByRole("button", { name: /^Run/ })).toBeNull();
  expect(within(sheet).getByRole("button", { name: /Open editor/ })).toBeTruthy();
  fireEvent.click(within(sheet).getByRole("button", { name: "Close the details" }));
  await waitFor(() => expect(location.search).not.toContain("model="));
});

test("with drafts, a model only a draft makes is marked, with what starts it as drafted", async () => {
  history.replaceState(null, "", "/?show=drafts&view=list");
  show(<PipelineGraph root={root} path="sales" link={link} editable />);
  const list = await screen.findByLabelText("Models in run order");
  await waitFor(() => expect(within(list).getAllByRole("row")).toHaveLength(4));
  const monthly = within(list).getAllByRole("row")[3] as HTMLElement;
  expect(monthly.textContent).toContain("sales/monthly");
  expect(monthly.textContent).toContain("Draft, never deployed");
});

test("each model shows the status the runner gives it, a paused one as paused", async () => {
  status = {
    runsAtOnce: 4,
    pausedFolders: [],
    models: [
      fact("sales/daily", { last: ended("succeeded"), lastSucceededAt: "2026-12-04T10:00:00Z" }),
      fact("sales/weekly", { last: ended("succeeded"), paused: true, pausedBy: "model" }),
    ],
  };
  show(<PipelineGraph root={root} path="sales" link={link} editable />);
  const list = await screen.findByLabelText("Models in run order");
  await waitFor(() => expect(within(list).getByText("Paused")).toBeTruthy());
  expect(within(list).getByText("Fresh")).toBeTruthy();
});

test("a failed run shows as failed, and one whose input moved on as stale", async () => {
  status = {
    runsAtOnce: 4,
    pausedFolders: [],
    models: [
      fact("sales/daily", {
        last: ended("failed", { error: { code: "x", message: "No column day." } }),
      }),
      fact("sales/weekly", { last: ended("succeeded"), inputsChanged: true }),
    ],
  };
  show(<PipelineGraph root={root} path="sales" link={link} editable />);
  const list = await screen.findByLabelText("Models in run order");
  await waitFor(() => expect(within(list).getByText("Failed")).toBeTruthy());
  expect(within(list).getByText("Stale")).toBeTruthy();
});

test("when the runs cannot be read, it says the statuses are not known", async () => {
  statusFails = true;
  show(<PipelineGraph root={root} path="sales" link={link} editable />);
  expect(await screen.findByText(/their statuses are not known/)).toBeTruthy();
  // No status is shown rather than an untrue one (#494).
  expect(screen.queryByText("Never built")).toBeNull();
  // Nothing is known to be failing or stale, so that filter is not offered (#494).
  expect(screen.queryByText(/Only failing or stale/)).toBeNull();
});

test("from a tablet up, a run shows what it changes first, then starts and says where to follow it", async () => {
  wide = true;
  history.replaceState(null, "", "/?view=list&model=sales/daily");
  show(<PipelineGraph root={root} path="sales" link={link} editable />);
  // Wide enough, the drawer is docked beside the list.
  const drawer = await screen.findByRole("complementary", { name: "The model chosen" });
  fireEvent.click(await within(drawer).findByRole("button", { name: "Run with what reads it…" }));
  const sheet = await screen.findByRole("dialog", { name: "Run with what reads it" });
  const impact = within(sheet).getByRole("region", { name: "What this changes" });
  expect(impact.textContent).toContain("This run and the models after it change 2 tables");
  fireEvent.click(within(sheet).getByRole("button", { name: /Run 2 models/ }));
  await waitFor(() =>
    expect(posted).toContainEqual({
      path: `${api}/models/run`,
      method: "POST",
      body: { model: "sales/daily", downstream: true },
    }),
  );
  expect(await screen.findByText("Started a run of 2 models.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open the run" }).getAttribute("href")).toBe(
    `${link}/pipeline-runs/pr9`,
  );
});

test("running one model alone asks for that model only, and a refusal is said in the sheet", async () => {
  wide = true;
  runRefusal = { status: 409, message: "This model is paused by its workspace." };
  history.replaceState(null, "", "/?view=list&model=sales/daily");
  show(<PipelineGraph root={root} path="sales" link={link} editable />);
  const drawer = await screen.findByRole("complementary", { name: "The model chosen" });
  fireEvent.click(await within(drawer).findByRole("button", { name: "Run…" }));
  const sheet = await screen.findByRole("dialog", { name: "Run this model" });
  fireEvent.click(within(sheet).getByRole("button", { name: "Run" }));
  expect(await within(sheet).findByText(/paused by its workspace/)).toBeTruthy();
  expect(posted[0]?.body).toEqual({ model: "sales/daily" });
});

test("a backfill says what it would run before it starts, refuses in the instance's words, and keeps what was typed (#530)", async () => {
  wide = true;
  dailyBody = { incremental: { by: "day" } };
  const plan = (slices: number, slice = "day") => ({
    status: 200,
    body: {
      plan: {
        range: { from: "2026-03-01", to: "2026-03-31", slice },
        slices,
        most: 366,
        modelRuns: slices + 1,
        words: `Backfill the model \`sales/daily\` from 2026-03-01 to 2026-03-31: ${slices} slices of a ${slice}, each a run of its own, oldest first, that writes the rows of its days again. Then \`sales/weekly\` runs once, after the last slice. ${slices + 1} model runs in all.`,
        models: [
          {
            path: "sales/daily",
            slices,
            paused: false,
            last: {
              written: 40,
              given: 40,
              slice: { from: "2026-02-28", to: "2026-02-28" },
              grain: "day",
              finishedAt: "2026-12-04T10:00:00Z",
            },
          },
          { path: "sales/weekly", slices: null, paused: false, last: null },
        ],
      },
    },
  });
  checkAnswer = plan(31);
  history.replaceState(null, "", "/?view=list&model=sales/daily");
  show(<PipelineGraph root={root} path="sales" link={link} editable />);
  const drawer = await screen.findByRole("complementary", { name: "The model chosen" });
  // Only an incremental model has days to backfill.
  fireEvent.click(await within(drawer).findByRole("button", { name: "Backfill…" }));
  const sheet = await screen.findByRole("dialog", { name: "Backfill sales/daily" });
  // The focus starts on its first day (POLISH-007).
  await waitFor(() => expect(document.activeElement).toBe(within(sheet).getByLabelText("From")));
  // What it would run is the instance's answer to a check, said before it starts.
  // In the words the assistant's card says (#531), paths set as code.
  const summary = await waitFor(() => {
    const found = sheet.querySelector("[data-backfill-summary]");
    if (!found?.textContent?.includes("31 slices of a day")) throw new Error("not yet");
    return found;
  });
  expect(summary.textContent).toBe(
    "Backfill the model sales/daily from 2026-03-01 to 2026-03-31: 31 slices of a day, each a run of its own, oldest first, that writes the rows of its days again. Then sales/weekly runs once, after the last slice. 32 model runs in all. A slice that does not succeed stops the slices after it, and a retry runs only those.",
  );
  expect(within(summary as HTMLElement).getByText("sales/daily").tagName).toBe("CODE");
  expect(
    within(sheet).getByText("At most 366 slices in one backfill, on this instance."),
  ).toBeTruthy();
  const impact = within(sheet).getByRole("region", { name: "What this changes" });
  expect(impact.textContent).toContain("This backfill changes");
  expect(impact.textContent).toContain("Each slice replaces the rows whose day is in its days");
  expect(impact.textContent).toContain(
    "Its last slice by day, 2026-02-28, wrote 40 rows. As a guide, 31 slices like it write",
  );
  // Its size is the slices' guide, not what the table holds (#572).
  expect(impact.textContent).toContain("This backfill changes 2 tables, at least 1,200 rows.");
  const checks = () => posted.filter((one) => (one.body as { check?: boolean }).check);
  expect(checks().at(-1)?.body).toMatchObject({ model: "sales/daily", slice: "day", check: true });

  // Downstream and another slice are checked again.
  checkAnswer = plan(5, "week");
  fireEvent.click(within(sheet).getByRole("checkbox", { name: "With what reads it" }));
  fireEvent.change(within(sheet).getByRole("combobox", { name: /Slice/ }), {
    target: { value: "week" },
  });
  await waitFor(() =>
    expect(checks().at(-1)?.body).toMatchObject({ downstream: true, slice: "week" }),
  );
  await waitFor(() =>
    expect(sheet.querySelector("[data-backfill-summary]")?.textContent).toContain(
      "5 slices of a week",
    ),
  );
  // A slice by day is no guide to a week's: no number is said (#572).
  expect(within(sheet).getByRole("region", { name: "What this changes" }).textContent).not.toMatch(
    /Its last slice|rows\./,
  );

  // A range past the limit is refused there, the limit named, and nothing can start.
  checkAnswer = {
    status: 400,
    body: {
      status: 400,
      detail:
        "From 2026-01-01 to 2027-12-31 by week is 400 slices, more than the 366 one backfill may have (BACKFILL_SLICES_MOST).",
    },
  };
  fireEvent.click(within(sheet).getByRole("button", { name: "Last month" }));
  expect(await within(sheet).findByText(/more than the 366 one backfill may have/)).toBeTruthy();
  expect(
    (within(sheet).getByRole("button", { name: "Backfill" }) as HTMLButtonElement).disabled,
  ).toBe(true);

  // A start refused keeps the choices made and says why in the sheet.
  checkAnswer = plan(5, "week");
  fireEvent.click(within(sheet).getByRole("button", { name: "Last 7 days" }));
  const start = await within(sheet).findByRole("button", { name: /Backfill 5 slices/ });
  runRefusal = { status: 409, message: "A run of the model is already waiting to start." };
  fireEvent.click(start);
  expect(await within(sheet).findByText(/already waiting to start/)).toBeTruthy();
  const last = posted.filter((one) => !(one.body as { check?: boolean }).check).at(-1);
  expect(last?.body).toMatchObject({ model: "sales/daily", downstream: true, slice: "week" });
  expect((last?.body as { check?: boolean } | undefined)?.check).toBeUndefined();
  expect(
    (within(sheet).getByRole("checkbox", { name: "With what reads it" }) as HTMLInputElement)
      .checked,
  ).toBe(true);

  // Started, it opens the backfill's run, where its slices are followed.
  runRefusal = undefined;
  fireEvent.click(within(sheet).getByRole("button", { name: /Backfill 5 slices/ }));
  await waitFor(() => expect(location.pathname).toBe(`${link}/pipeline-runs/pr9`));
});

test("a model that does not read new rows offers no backfill", async () => {
  wide = true;
  history.replaceState(null, "", "/?view=list&model=sales/daily");
  show(<PipelineGraph root={root} path="sales" link={link} editable />);
  const drawer = await screen.findByRole("complementary", { name: "The model chosen" });
  await within(drawer).findByRole("button", { name: "Run…" });
  expect(within(drawer).queryByRole("button", { name: "Backfill…" })).toBeNull();
});

test("a model held by its pipeline says so, and the pipeline is resumed by its own switch (#677)", async () => {
  wide = true;
  status = {
    runsAtOnce: 4,
    pausedFolders: ["sales"],
    models: [fact("sales/daily", { last: ended("succeeded"), paused: true, pausedBy: "folder" })],
  };
  history.replaceState(null, "", "/?view=list&model=sales/daily");
  show(<PipelineGraph root={root} path="sales" link={link} editable />);
  const drawer = await screen.findByRole("complementary", { name: "The model chosen" });
  expect(await within(drawer).findByText(/Its pipeline is paused/)).toBeTruthy();
  expect(within(drawer).queryByRole("button", { name: /folder/ })).toBeNull();
  const pause = await screen.findByRole("switch", { name: /Pause this pipeline/ });
  expect(pause.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(pause);
  await waitFor(() =>
    expect(posted).toContainEqual({
      path: `${api}/models/pauses/sales`,
      method: "DELETE",
      body: undefined,
    }),
  );
});

test("only the pipeline's models are drawn, with what they read, and no pipeline is a node (#677)", async () => {
  deployedGraph = {
    models: [
      ...DEPLOYED.models,
      { path: "stock/levels", folder: "stock", writeMode: "replace", inputs: [read("stock")] },
    ],
    edges: DEPLOYED.edges,
    order: [...DEPLOYED.order, "stock/levels"],
  };
  show(<PipelineGraph root={root} path="sales" link={link} editable />);
  await screen.findAllByText("sales/weekly");
  expect(screen.queryByText("stock/levels")).toBeNull();
  expect(screen.getAllByText("orders").length).toBeGreaterThan(0);
  expect(document.body.textContent).not.toMatch(/folder/i);
});

test("a pipeline no model is in says so, with the way to every pipeline", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(JSON.stringify({ models: [], edges: [], order: [], items: [] }), {
        status: 200,
      }),
  );
  show(<PipelineGraph root={root} path="sales" link={link} editable={false} />);
  expect(await screen.findByText("No pipeline sales")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Every pipeline" })).toBeTruthy();
  expect(screen.queryByRole("radiogroup", { name: "What the graph shows" })).toBeNull();
});
