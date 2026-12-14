// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BackfillSheet } from "./pipelines/Backfill.tsx";
import { buildPipeline } from "./pipelines/graph.ts";
import { BackfillButton, useModelBackfill, usePartitionRuns } from "./pipelines/ModelBackfill.tsx";
import { show } from "./testing.tsx";

configure({ asyncUtilTimeout: 15_000 });

const root = "/tenants/t1/workspaces/w1";
const api = `/api/v1${root}`;
const link = "/t/t1/workspaces/w1";

const GRAPH = {
  models: [
    {
      path: "sales/daily",
      folder: "sales",
      writeMode: "replace",
      inputs: [{ name: "orders", line: 1, column: 15, kind: "table" }],
    },
    {
      path: "sales/top",
      folder: "sales",
      writeMode: "replace",
      inputs: [{ name: "sales/daily", line: 1, column: 15, kind: "model" }],
    },
  ],
  edges: [{ from: "sales/daily", to: "sales/top" }],
  order: ["sales/daily", "sales/top"],
};

let wide = true;
let incremental = true;
let partition: string | undefined;
let refuse: string | undefined;
let runningRun: { id: string; since: string } | null = null;
let checks: Record<string, unknown>[] = [];
let starts: Record<string, unknown>[] = [];

/** November 2026 has rows; the last backfill wrote May 2023; nothing before 2023. */
const PARTITIONS = {
  model: "sales/daily",
  grain: "month",
  keep: "24 months",
  firstKept: "2025-01-01",
  from: "1997-01-01",
  to: "2026-12-10",
  inputsChanged: [],
  partitions: [
    {
      starts: "2026-12-01",
      last: "2026-12-31",
      state: "succeeded",
      rows: 106,
      modelRunId: "m2",
      pipelineRunId: "p2",
    },
    {
      starts: "2026-11-01",
      last: "2026-11-30",
      state: "succeeded",
      rows: 360,
      modelRunId: "m1",
      pipelineRunId: "p1",
    },
    {
      starts: "2023-05-01",
      last: "2023-05-31",
      state: "succeeded",
      rows: 106,
      modelRunId: "m0",
      pipelineRunId: "bf",
    },
  ],
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
  wide = true;
  incremental = true;
  partition = undefined;
  refuse = undefined;
  runningRun = null;
  checks = [];
  starts = [];
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: wide && query.includes("min-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const [path, query] = address.split("?");
    if ((init?.method ?? "GET") !== "GET") {
      const asked = JSON.parse(init?.body as string);
      if (!asked.check) {
        starts.push(asked);
        return new Response(JSON.stringify({ pipelineRun: { id: `run-${starts.length}` } }), {
          status: 201,
        });
      }
      checks.push(asked);
      if (asked.pipeline) {
        // A pipeline's backfill (#797): its models and its sub-pipeline's, one paused.
        return new Response(
          JSON.stringify({
            plan: {
              range: asked.range ? { ...asked.range, slice: "day" } : null,
              slices: 2,
              most: 366,
              modelRuns: 5,
              words: null,
              models: [
                { path: "sales/daily", pipeline: "sales", slices: 2, paused: false, last: null },
                {
                  path: "sales/eu/daily",
                  pipeline: "sales/eu",
                  slices: 2,
                  paused: true,
                  heldBy: "sales/eu",
                  last: null,
                },
                { path: "sales/top", pipeline: "sales", slices: null, paused: false, last: null },
              ],
              pipelines: [
                { path: "sales", title: "Sales", parent: null },
                { path: "sales/eu", title: "Europe", parent: "sales" },
              ],
              runningRun: null,
            },
          }),
          { status: 200 },
        );
      }
      if (refuse && asked.range) {
        return new Response(JSON.stringify({ status: 400, title: "Bad", detail: refuse }), {
          status: 400,
          headers: { "content-type": "application/problem+json" },
        });
      }
      return new Response(
        JSON.stringify({
          plan: {
            range: asked.range ? { ...asked.range, slice: "day" } : null,
            slices: 3,
            most: 366,
            modelRuns: 3,
            words: null,
            models: [
              { path: "sales/daily", slices: 3, paused: false, last: null },
              ...(asked.downstream
                ? [{ path: "sales/top", slices: null, paused: false, last: null }]
                : []),
            ],
            runningRun,
          },
        }),
        { status: 200 },
      );
    }
    const body =
      path === `${api}/models/graph`
        ? GRAPH
        : path === `${api}/resources`
          ? {
              items: [
                {
                  path: "sales/daily",
                  ownership: "ui",
                  body: incremental
                    ? { incremental: { by: "day" }, ...(partition ? { partition } : {}) }
                    : {},
                },
                { path: "sales/top", ownership: "ui", body: {} },
              ],
            }
          : path === `${api}/models/status`
            ? { runsAtOnce: 4, pausedFolders: [], models: [] }
            : path === `${api}/models/sales/daily/partitions`
              ? PARTITIONS
              : path === `${api}/pipeline-runs` && query?.includes("backfill=true")
                ? {
                    items: [{ id: "bf", range: { from: "2023-05-01", to: "2023-05-31" } }],
                    nextCursor: null,
                  }
                : { items: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const openSheet = async () => {
  show(<BackfillButton root={root} link={link} path="sales/daily" />);
  fireEvent.click(await screen.findByRole("button", { name: "Backfill…" }));
  return screen.findByRole("dialog", { name: "Backfill sales/daily" });
};

test("opens with nothing picked, asks whether a run is going, and plans what is picked (#685)", async () => {
  const sheet = await openSheet();
  // Not stored by a grain: a calendar month of days, this one, in UTC.
  const grid = await within(sheet).findByRole("grid", { name: "The days of sales/daily" });
  expect(within(sheet).getByText("Pick the days to rebuild.")).toBeTruthy();
  expect(sheet.textContent).toContain("Days are in UTC.");
  await waitFor(() => expect(checks).toEqual([{ model: "sales/daily", check: true }]));
  expect(within(sheet).getByRole("button", { name: "Backfill" })).toHaveProperty("disabled", true);

  fireEvent.click(within(grid).getByRole("gridcell", { name: /^3 December 2026/ }));
  fireEvent.click(within(grid).getByRole("gridcell", { name: /^4 December 2026/ }));
  await waitFor(() =>
    expect(checks.at(-1)).toEqual({
      model: "sales/daily",
      range: { from: "2026-12-03", to: "2026-12-04" },
      slice: "day",
      check: true,
    }),
  );
  const plan = within(sheet).getByRole("region", { name: "What it will do" });
  await waitFor(() =>
    expect(
      within(plan)
        .getAllByRole("listitem")
        .map((one) => one.textContent),
    ).toEqual(["13 December 2026", "24 December 2026"]),
  );
  // Today and after are not yet.
  const today = within(grid).getByRole("gridcell", { name: /^10 December 2026, so far/ });
  expect(today.getAttribute("aria-disabled")).toBeNull();
  const tomorrow = within(grid).getByRole("gridcell", { name: /^11 December 2026: Not yet/ });
  expect(tomorrow.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(tomorrow);
  expect(within(sheet).getByText("2 picked")).toBeTruthy();

  // Cut by week, nothing is widened: one slice per week, cut to the days picked.
  fireEvent.click(within(sheet).getByRole("radio", { name: "A week" }));
  await waitFor(() => expect(checks.at(-1)).toMatchObject({ slice: "week" }));
  const button = await within(sheet).findByRole("button", { name: "Backfill 1 week" });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
  await waitFor(() =>
    expect(starts).toEqual([
      { model: "sales/daily", range: { from: "2026-12-03", to: "2026-12-04" }, slice: "week" },
    ]),
  );
});

test("by keyboard: arrows move, Space picks, Shift with an arrow picks on the way", async () => {
  const sheet = await openSheet();
  const grid = await within(sheet).findByRole("grid", { name: "The days of sales/daily" });
  const first = within(grid).getByRole("gridcell", { name: /^1 December 2026/ });
  first.focus();
  fireEvent.keyDown(first, { key: " " });
  fireEvent.keyDown(first, { key: "ArrowRight", shiftKey: true });
  const second = within(grid).getByRole("gridcell", { name: /^2 December 2026/ });
  fireEvent.keyDown(second, { key: "ArrowRight", shiftKey: true });
  await waitFor(() =>
    expect(
      within(grid)
        .getAllByRole("gridcell", { selected: true })
        .map((one) => one.getAttribute("data-pick")),
    ).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]),
  );
  // Picks that do not follow one another are backfills of their own, each its own lines.
  fireEvent.click(within(grid).getByRole("gridcell", { name: /^7 December 2026/ }));
  await waitFor(() => expect(checks.filter((one) => one.range).length).toBeGreaterThanOrEqual(2));
  expect(await within(sheet).findByText("Backfill 1 of 2")).toBeTruthy();
  expect(within(sheet).getByText("Backfill 2 of 2")).toBeTruthy();
});

test("stored by month: years of months, rows or none, what it keeps greyed, the last backfill ringed", async () => {
  partition = "month";
  const sheet = await openSheet();
  const grid = await within(sheet).findByRole("grid", { name: "The months of sales/daily" });
  // From the first year with rows to this one.
  expect(
    within(grid)
      .getAllByRole("rowheader")
      .map((one) => one.textContent),
  ).toEqual(["2023", "2024", "2025", "2026"]);
  expect(within(grid).getByRole("gridcell", { name: "November 2026: 360 rows" })).toBeTruthy();
  expect(
    within(grid).getByRole("gridcell", {
      name: "May 2023: Older than it keeps (24 months), last backfill",
    }),
  ).toBeTruthy();
  expect(sheet.textContent).toContain("Months are in UTC.");
  // The rows the last backfill wrote: its partitions' rows, where it is still their last run.
  expect(within(sheet).getByText(/^Last backfill: /).textContent).toBe(
    "Last backfill: May 2023, 106 rows",
  );

  fireEvent.click(within(sheet).getByRole("button", { name: "Last 3 months" }));
  const plan = within(sheet).getByRole("region", { name: "What it will do" });
  await waitFor(() =>
    expect(
      within(plan)
        .getAllByRole("listitem")
        .map((one) => one.textContent),
    ).toEqual(["1October 2026", "2November 2026≈ 360 rows", "3December 2026, so far≈ 106 rows"]),
  );
  expect(plan.textContent).toContain("Each month is rewritten whole; other months aren't touched.");
  // A partitioned model's slice is its grain: no slice is sent.
  await waitFor(() =>
    expect(checks.at(-1)).toEqual({
      model: "sales/daily",
      range: { from: "2026-10-01", to: "2026-12-31" },
      check: true,
    }),
  );
  // What reads it: a line for each model, named.
  fireEvent.click(within(sheet).getByRole("checkbox", { name: /Rebuild what reads it, after/ }));
  await waitFor(() => expect(plan.textContent).toContain("sales/top, once, after the last"));
  expect(await within(sheet).findByRole("button", { name: "Backfill 3 months" })).toBeTruthy();
});

test("a refusal is said at the plan, and a model running holds the button", async () => {
  refuse =
    "From 1990-01-01 to 2026-12-04 is 13,488 slices, more than the 366 one backfill may have.";
  runningRun = { id: "going", since: "2026-12-10T11:00:00Z" };
  const sheet = await openSheet();
  expect(await within(sheet).findByText(/is running/)).toBeTruthy();
  expect(within(sheet).getByRole("link", { name: "Open the run" }).getAttribute("href")).toBe(
    `${link}/pipeline-runs/going`,
  );
  const grid = within(sheet).getByRole("grid");
  fireEvent.click(within(grid).getByRole("gridcell", { name: /^3 December 2026/ }));
  expect(await within(sheet).findByText(/more than the 366 one backfill may have/)).toBeTruthy();
});

test("a model that does not read only new rows offers no backfill", async () => {
  incremental = false;
  const { container } = show(<BackfillButton root={root} link={link} path="sales/daily" />);
  await new Promise((done) => setTimeout(done, 50));
  expect(screen.queryByRole("button", { name: "Backfill…" })).toBeNull();
  expect(container.textContent).toBe("");
});

test("on a phone it is offered too: the sheet is the screen", async () => {
  wide = false;
  show(<BackfillButton root={root} link={link} path="sales/daily" />);
  fireEvent.click(await screen.findByRole("button", { name: "Backfill…" }));
  expect(await screen.findByRole("dialog", { name: "Backfill sales/daily" })).toBeTruthy();
});

function FromGrid() {
  const backfill = useModelBackfill(root, link, "sales/daily");
  return (
    <>
      <button
        type="button"
        onClick={() => backfill.open({ from: "2026-02-01", to: "2026-02-03", downstream: true })}
      >
        Run these days
      </button>
      {backfill.sheet}
    </>
  );
}

test("the partition grid opens it with the cells picked, with what reads it when asked", async () => {
  show(<FromGrid />);
  await new Promise((done) => setTimeout(done, 50));
  fireEvent.click(screen.getByRole("button", { name: "Run these days" }));
  const sheet = await screen.findByRole("dialog", { name: "Backfill sales/daily" });
  // It opens on the month of the cells.
  expect(await within(sheet).findByText("February 2026")).toBeTruthy();
  await waitFor(() =>
    expect(checks.at(-1)).toMatchObject({
      range: { from: "2026-02-01", to: "2026-02-03" },
      downstream: true,
    }),
  );
});

function Grid() {
  const runs = usePartitionRuns(root, link, "sales/daily");
  return (
    <>
      <button
        type="button"
        onClick={() =>
          runs.onRun({
            model: "sales/daily",
            from: "2026-02-01",
            to: "2026-02-01",
            grain: "day",
            partitions: 1,
            words: "1 February 2026",
            downstream: false,
          })
        }
      >
        Backfill it…
      </button>
      {runs.sheets}
    </>
  );
}

test("one cell of the grid opens the same sheet, with it picked (POLISH-013)", async () => {
  show(<Grid />);
  await new Promise((done) => setTimeout(done, 50));
  fireEvent.click(screen.getByRole("button", { name: "Backfill it…" }));
  expect(await screen.findByRole("dialog", { name: "Backfill sales/daily" })).toBeTruthy();
  await waitFor(() =>
    expect(checks.at(-1)).toMatchObject({ range: { from: "2026-02-01", to: "2026-02-01" } }),
  );
});

function ForPipeline() {
  const backfill = useModelBackfill(root, link, "sales/daily");
  return (
    <>
      <button type="button" onClick={() => backfill.open({ downstream: true })}>
        Backfill the pipeline
      </button>
      {backfill.sheet}
    </>
  );
}

test("a pipeline's Backfill… opens on nothing picked, with what reads it ticked (#676)", async () => {
  show(<ForPipeline />);
  await new Promise((done) => setTimeout(done, 50));
  fireEvent.click(screen.getByRole("button", { name: "Backfill the pipeline" }));
  const sheet = await screen.findByRole("dialog", { name: "Backfill sales/daily" });
  await within(sheet).findByRole("grid", { name: "The days of sales/daily" });
  expect(within(sheet).queryAllByRole("gridcell", { selected: true })).toHaveLength(0);
  expect(
    await within(sheet).findByRole("checkbox", { name: /Rebuild what reads it/ }),
  ).toHaveProperty("checked", true);
  // The cell the keyboard starts on is today, the newest that can be picked.
  expect(
    within(sheet)
      .getByRole("gridcell", { name: /^10 December 2026/ })
      .getAttribute("tabindex"),
  ).toBe("0");
});

test("a pipeline's Backfill… backfills it and its sub-pipelines, its models grouped by pipeline (#797)", async () => {
  const pipeline = buildPipeline({
    deployed: {
      ...GRAPH,
      models: [
        ...GRAPH.models,
        {
          path: "sales/eu/daily",
          folder: "sales/eu",
          writeMode: "replace",
          inputs: [{ name: "orders", line: 1, column: 15, kind: "table" }],
        },
      ],
      order: ["sales/daily", "sales/eu/daily", "sales/top"],
    } as never,
    resources: [
      { path: "sales/daily", ownership: "ui", body: { incremental: { by: "day" } } },
      { path: "sales/eu/daily", ownership: "ui", body: { incremental: { by: "day" } } },
      { path: "sales/top", ownership: "ui", body: {} },
    ] as never,
  });
  show(
    <BackfillSheet
      root={root}
      link={link}
      pipeline={pipeline}
      model="sales/daily"
      of="sales"
      open
      onClose={() => {}}
      drafts={false}
      mayRun
    />,
  );
  const sheet = await screen.findByRole("dialog", { name: "Backfill the pipeline sales" });
  expect(sheet.textContent).toContain(
    "Runs each model of the pipeline and its sub-pipelines again",
  );
  await waitFor(() => expect(checks).toEqual([{ pipeline: "sales", check: true }]));
  const grid = await within(sheet).findByRole("grid", { name: "The days of sales/daily" });
  fireEvent.click(within(grid).getByRole("gridcell", { name: /^3 December 2026/ }));
  fireEvent.click(within(grid).getByRole("gridcell", { name: /^4 December 2026/ }));
  await waitFor(() =>
    expect(checks.at(-1)).toEqual({
      pipeline: "sales",
      range: { from: "2026-12-03", to: "2026-12-04" },
      slice: "day",
      check: true,
    }),
  );
  const plan = within(sheet).getByRole("region", { name: "What it will do" });
  // The models, grouped as a run's confirmation groups them: the sub-pipeline in its parent.
  const parent = await within(plan).findByRole("region", { name: "Pipeline Sales" });
  const child = within(parent).getByRole("region", { name: "Sub-pipeline Europe" });
  expect(child.textContent).toContain("1 model · 1 skipped");
  expect(child.textContent).toContain("Paused with sales/eu, so the backfill skips it.");
  expect(parent.textContent).toContain("sales/daily Each day, 2 runs.");
  expect(parent.textContent).toContain("sales/top Once, after the last slice of what it reads.");
  expect(plan.textContent).toContain(
    "It backfills 2 models in 3 model runs. Each runs after the models it reads. A pause holds 1 other model, so the backfill skips it.",
  );
  const button = await within(sheet).findByRole("button", { name: "Backfill 2 days" });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
  await waitFor(() =>
    expect(starts).toEqual([
      { pipeline: "sales", range: { from: "2026-12-03", to: "2026-12-04" }, slice: "day" },
    ]),
  );
});
