// @vitest-environment happy-dom
import { cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PipelineRunPage } from "./pipelines/PipelineRunPage.tsx";
import { askedFor, rangeWords, sliceCounts, sliceCountWords } from "./pipelines/runs.ts";
import { answer, show } from "./testing.tsx";

/**
 * A pipeline run's page (#406): the cascade as a list, the model run chosen with its rows, tests,
 * failing rows and statement, and retry of what failed, of one model, and from one model down.
 */

configure({ asyncUtilTimeout: 5000 });

const root = "/tenants/t1/workspaces/w1";
const link = "/t/t1/workspaces/w1";
let routes: Record<string, (body: unknown) => [number, unknown]>;
let calls: { method: string; url: string; body: unknown }[];

const pipelineRun = {
  id: "p1",
  status: "failed",
  model: "sales/by-region",
  models: ["sales/by-region"],
  downstream: true,
  to: [],
  trigger: "manual",
  triggerDetail: {},
  startedBy: { type: "member", id: "m1" },
  from: "cli",
  retryOf: null,
  error: "sales/top failed its tests.",
  bundleVersion: 7,
  counts: { succeeded: 1, tests_failed: 1, blocked: 1 },
  createdAt: "2026-12-04T10:00:00.000Z",
  finishedAt: "2026-12-04T10:00:09.000Z",
};

const modelRun = (over: object) => ({
  pipelineRunId: "p1",
  table: "",
  position: 0,
  status: "succeeded",
  after: [],
  waitingFor: null,
  writeMode: "replace",
  statement: null,
  rows: null,
  tests: null,
  inputMarks: null,
  error: null,
  createdAt: "2026-12-04T10:00:00.000Z",
  startedAt: "2026-12-04T10:00:01.000Z",
  finishedAt: "2026-12-04T10:00:03.000Z",
  ...over,
});

const modelRuns = [
  modelRun({
    id: "m1",
    path: "sales/by-region",
    table: "sales/by-region",
    statement: 'INSERT INTO "t_1" ("region") SELECT region FROM orders',
    rows: { given: 2, inserted: 2, updated: 0, deleted: 1, read: { orders: 200 } },
  }),
  modelRun({
    id: "m2",
    path: "sales/top",
    table: "sales/top",
    position: 1,
    status: "tests_failed",
    after: ["m1"],
    statement: 'INSERT INTO "t_2" SELECT * FROM "t_1"',
    // What the runner keeps for a run whose tests failed: the plan's counts, nothing written (#494).
    rows: {
      given: 2,
      inserted: null,
      updated: null,
      deleted: null,
      read: { "sales/by-region": 2 },
    },
    tests: [
      {
        test: { type: "accepted_values", column: "region", values: ["east"] },
        passed: false,
        failing: 2,
        sample: [{ region: "north" }, { region: "south" }],
      },
    ],
    error: {
      code: "tests_failed",
      message: "A test of the rows failed, so they were not kept: the table holds the rows it had.",
    },
  }),
  modelRun({
    id: "m3",
    path: "sales/report",
    table: "sales/report",
    position: 2,
    status: "blocked",
    after: ["m2"],
    startedAt: null,
    error: {
      code: "blocked",
      message:
        '"sales/top", which it reads, did not succeed, so it was not run. Its table keeps the rows it had.',
    },
  }),
];

beforeEach(() => {
  calls = [];
  routes = {
    [`GET ${root}/pipeline-runs/p1`]: () => [200, { pipelineRun, modelRuns }],
    [`POST ${root}/pipeline-runs/p1/retry`]: () => [201, { pipelineRun: { id: "p2" } }],
    [`POST ${root}/pipeline-runs/p1/cancel`]: () => [200, { pipelineRun }],
    [`GET ${root}/pipeline-runs/nope`]: () => [404, { status: 404, detail: "Not found." }],
  };
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, url: address, body });
    const path = address.replace("/api/v1", "").split("?")[0] as string;
    const handler = routes[`${method} ${path}`];
    const [status, value] = handler
      ? handler(body)
      : [404, { status: 404, detail: `No mock for ${method} ${path}` }];
    return new Response(JSON.stringify(value), { status });
  });
  history.replaceState(null, "", `${link}/pipeline-runs/p1`);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const posted = () => calls.filter((one) => one.method === "POST");

test("what a run asked for, in words", () => {
  const run = { model: "a", models: ["a"], downstream: false, to: [] as string[] };
  expect(askedFor(run)).toBe("a");
  expect(askedFor({ ...run, downstream: true })).toBe("a, and every model that reads it");
  expect(askedFor({ ...run, to: ["c"] })).toBe("a, to c");
  expect(askedFor({ ...run, models: ["a", "b"] })).toBe("a and b");
  expect(askedFor({ ...run, fullRefresh: true })).toBe("a, as a full refresh");
  // A run of a whole pipeline names it, and its sub-pipelines when it ran them (#763).
  const whole = { ...run, model: "revenue/a", pipeline: "revenue" };
  expect(askedFor({ ...whole, models: ["revenue/a", "revenue/b"] })).toBe("the pipeline revenue");
  expect(askedFor({ ...whole, models: ["revenue/a", "revenue/forecast/b"] })).toBe(
    "the pipeline revenue and its sub-pipelines",
  );
  // A backfill of a pipeline names it first, and its sub-pipelines when it ran them (#797).
  expect(
    askedFor({
      ...whole,
      models: ["revenue/a", "revenue/forecast/b"],
      range: { from: "2026-03-01", to: "2026-03-31", slice: "day" },
    }),
  ).toBe("a backfill of the pipeline revenue and its sub-pipelines, 1 to 31 March 2026, by day");
  // A backfill says its range as the run log does (decision 0019 §7).
  expect(askedFor({ ...run, range: { from: "2026-03-01", to: "2026-03-31", slice: "day" } })).toBe(
    "a, as a backfill, 1 to 31 March 2026, by day",
  );
  expect(rangeWords({ from: "2026-01-05", to: "2026-03-31", slice: "week" })).toBe(
    "5 January to 31 March 2026, by week",
  );
  expect(rangeWords({ from: "2025-12-01", to: "2026-01-31", slice: "month" })).toBe(
    "1 December 2025 to 31 January 2026, by month",
  );
  expect(rangeWords({ from: "2026-03-04", to: "2026-03-04", slice: "day" })).toBe(
    "4 March 2026, by day",
  );
});

test("a backfill lists each slice by its days, draws a model once, and retries one slice", async () => {
  const slice = (at: number) => ({
    at,
    from: `2026-03-0${at + 1}`,
    to: `2026-03-0${at + 1}`,
  });
  routes[`GET ${root}/pipeline-runs/p1`] = () => [
    200,
    {
      pipelineRun: {
        ...pipelineRun,
        model: "sales/daily",
        models: ["sales/daily"],
        downstream: false,
        range: { from: "2026-03-01", to: "2026-03-03", slice: "day" },
        error: '2 model runs did not succeed. "sales/daily", 2026-03-02: It failed.',
      },
      modelRuns: [
        modelRun({ id: "s0", path: "sales/daily", slice: slice(0) }),
        modelRun({
          id: "s1",
          path: "sales/daily",
          position: 1,
          slice: slice(1),
          status: "failed",
          after: ["s0"],
          error: { code: "internal", message: "It failed." },
        }),
        modelRun({
          id: "s2",
          path: "sales/daily",
          position: 2,
          slice: slice(2),
          status: "blocked",
          after: ["s1"],
          startedAt: null,
          error: {
            code: "blocked",
            message:
              "The slice before it, 2026-03-02, did not succeed, so it was not run. Its rows are as they were. A retry of what failed runs it.",
          },
        }),
      ],
    },
  ];
  show(<PipelineRunPage root={root} link={link} id="p1" />);
  expect(
    await screen.findByText("Asked for sales/daily, as a backfill, 1 to 3 March 2026, by day"),
  ).toBeTruthy();
  const list = screen.getByRole("grid", { name: "Model runs in run order" });
  expect(within(list).getByText("sales/daily 2026-03-01")).toBeTruthy();
  expect(within(list).getByText("After sales/daily 2026-03-02")).toBeTruthy();
  // The failed slice is shown, named by its days.
  const panel = screen.getByRole("region", { name: /sales\/daily 2026-03-02/ });
  expect(within(panel).getByText("2026-03-02: it reads and writes this day alone")).toBeTruthy();
  fireEvent.click(within(panel).getByRole("button", { name: /Retry this slice/ }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Retry sales/daily 2026-03-02?")).toBeTruthy();
  await answer("Retry");
  await waitFor(() => expect(posted()).toHaveLength(1));
  expect(posted()[0]?.body).toEqual({ model: "sales/daily", slice: 1 });

  // Its progress (#530): the range and the slices counted; the slices are drawn in Slices (#529).
  const progress = screen.getByRole("region", { name: "Backfill, 1 to 3 March 2026, by day" });
  expect(within(progress).getByText("1 of 3 slices done, 1 failed, 1 not run")).toBeTruthy();
  fireEvent.click(within(progress).getByRole("button", { name: "Show the slices" }));
  expect(
    await screen.findByRole("grid", { name: "The slices of this backfill, by model" }),
  ).toBeTruthy();
  expect(within(progress).queryByRole("button", { name: "Show the slices" })).toBeNull();
  // Re-run says the slices a retry of what failed runs.
  fireEvent.click(screen.getByRole("button", { name: /Re-run/ }));
  expect(
    await screen.findByRole("menuitem", {
      name: "Retry the slices that did not succeed (2 slices)…",
    }),
  ).toBeTruthy();
});

test("a backfill's slices counted as they stand", () => {
  const one = (status: string, at: number | null = 0) => ({
    status,
    slice: at === null ? null : { at, from: "2026-03-01", to: "2026-03-01" },
  });
  const counts = sliceCounts([
    one("succeeded"),
    one("succeeded"),
    one("tests_failed"),
    one("running"),
    one("queued"),
    one("waiting"),
    one("cancelled"),
    // A model run whole, after the last slice, is not a slice.
    one("waiting", null),
  ]);
  expect(counts).toEqual({ total: 7, done: 2, failed: 1, running: 1, waiting: 2, notRun: 1 });
  expect(sliceCountWords(counts)).toBe(
    "2 of 7 slices done, 1 failed, 1 running, 2 waiting, 1 not run",
  );
  expect(sliceCountWords(sliceCounts([one("succeeded")]))).toBe("1 of 1 slice done");
});

test("an incremental model's run says which rows it read and the highest value it kept (#522)", async () => {
  routes[`GET ${root}/pipeline-runs/p1`] = () => [
    200,
    {
      pipelineRun,
      modelRuns: [
        modelRun({
          id: "m1",
          path: "sales/rows",
          table: "sales/rows",
          writeMode: "merge",
          reads: { key: ["order_id"], by: "changed_at", lookback: "2 days", partition: null },
          rows: { given: 3, inserted: 1, updated: 1, deleted: 0, read: { orders: 3 } },
          window: {
            by: "changed_at",
            from: "2026-12-03 19:00:00+00",
            to: "2026-12-05 20:00:00.5+00",
            watermark: "2026-12-05 19:58:00+00",
          },
        }),
        modelRun({
          id: "m2",
          path: "sales/daily",
          table: "sales/daily",
          position: 1,
          rows: { given: 3, inserted: 3, updated: 0, deleted: 0, read: { orders: 3 } },
          window: { by: "day", from: null, to: null, watermark: "2026-12-05" },
        }),
      ],
    },
  ];
  show(<PipelineRunPage root={root} link={link} id="p1" modelRunId="m1" />);
  const panel = await screen.findByRole("region", { name: /sales\/rows/ });
  expect(within(panel).getByText("Rows read")).toBeTruthy();
  // Its sentence says how this run read, with the key and lookback it kept (#625).
  expect(panel.querySelector("[data-run-read]")?.textContent).toBe(
    "Updates rows by order_id. Reads rows newer than its newest changed_at, less 2 days.",
  );
  expect(within(panel).getAllByText("changed_at")).toHaveLength(2);
  // Times are shown in the reader's zone, from the instant Postgres wrote.
  const times = within(panel)
    .getAllByRole("time")
    .map((one) => one.getAttribute("datetime"));
  expect(times).toContain("2026-12-03T19:00:00.000Z");
  expect(times).toContain("2026-12-05T20:00:00.500Z");
  expect(times).toContain("2026-12-05T19:58:00.000Z");
  cleanup();

  show(<PipelineRunPage root={root} link={link} id="p1" modelRunId="m2" />);
  const daily = await screen.findByRole("region", { name: /sales\/daily/ });
  expect(
    within(daily).getByText("Every row: its table held no value of day to start from"),
  ).toBeTruthy();
  expect(within(daily).getByText("2026-12-05")).toBeTruthy();
});

test("an extract's run says the source table it read and the moment of its snapshot, or that it waits for a worker (#521)", async () => {
  const snapshot = { source: "old-records", table: "visit", at: null, rows: null };
  routes[`GET ${root}/pipeline-runs/p1`] = () => [
    200,
    {
      pipelineRun: { ...pipelineRun, status: "running", finishedAt: null },
      modelRuns: [
        modelRun({
          id: "m1",
          path: "old_records_reader",
          table: "old_records_reader",
          writeMode: "merge",
          rows: { given: 63, inserted: 1, updated: 1, deleted: 0, read: {} },
          snapshot: { ...snapshot, at: "2026-12-06 10:00:00.123456+00", rows: 63 },
          window: {
            by: "changed_at",
            from: "2026-01-01 04:00:00+00",
            to: "2026-01-02 00:30:00+00",
            watermark: "2026-01-02 00:30:00+00",
          },
        }),
        modelRun({
          id: "m2",
          path: "old_records_copy",
          table: "old_records_copy",
          position: 1,
          status: "queued",
          startedAt: null,
          finishedAt: null,
          snapshot,
        }),
      ],
    },
  ];
  show(<PipelineRunPage root={root} link={link} id="p1" modelRunId="m1" />);
  const panel = await screen.findByRole("region", { name: /old_records_reader/ });
  expect(within(panel).getByText("Snapshot")).toBeTruthy();
  expect(within(panel).getAllByText("old-records.visit")).toHaveLength(2);
  expect(within(panel).getAllByText("63 rows")).toHaveLength(2);
  expect(within(panel).getByText("Its worker landed")).toBeTruthy();
  const times = within(panel)
    .getAllByRole("time")
    .map((one) => one.getAttribute("datetime"));
  expect(times).toContain("2026-12-06T10:00:00.123Z");
  cleanup();

  show(<PipelineRunPage root={root} link={link} id="p1" modelRunId="m2" />);
  const waiting = await screen.findByRole("region", { name: /old_records_copy/ });
  expect(within(waiting).getByText(/Waiting for a worker to read/)).toBeTruthy();
  expect(within(waiting).getByText(/, not read yet/)).toBeTruthy();
});

test("an extract from a database without snapshot reads says its copy may mix rows (#591)", async () => {
  const note =
    "This database does not allow snapshot reads, so a copy may mix rows changed during it. Ask its administrator to allow them: ALTER DATABASE [ledger] SET ALLOW_SNAPSHOT_ISOLATION ON.";
  routes[`GET ${root}/pipeline-runs/p1`] = () => [
    200,
    {
      pipelineRun,
      modelRuns: [
        modelRun({
          id: "m1",
          path: "ledger_visits",
          table: "ledger_visits",
          writeMode: "merge",
          rows: { given: 300, inserted: 300, updated: 0, deleted: 0, read: {} },
          snapshot: {
            source: "ledger",
            table: "visit",
            at: "2026-12-06 10:00:00+00",
            rows: 300,
            isolation: "read committed",
            note,
          },
        }),
      ],
    },
  ];
  show(<PipelineRunPage root={root} link={link} id="p1" modelRunId="m1" />);
  const panel = await screen.findByRole("region", { name: /ledger_visits/ });
  expect(within(panel).getByText("(row by row: read committed)")).toBeTruthy();
  expect(within(panel).getByText(note)).toBeTruthy();
});

test("a failed cascade opens on the model that failed: its tests, failing rows and statement", async () => {
  show(<PipelineRunPage root={root} link={link} id="p1" />);
  // Said above the cascade, as a flow run's failed step is.
  expect(await screen.findByText(/Failed at/)).toBeTruthy();
  const list = screen.getByRole("grid", { name: "Model runs in run order" });
  expect(within(list).getByText("sales/report")).toBeTruthy();
  expect(within(list).getByText("After sales/top")).toBeTruthy();
  // Where it came from, and what it was asked.
  expect(screen.getByText("By hand, from the CLI")).toBeTruthy();
  expect(screen.getByText("Asked for sales/by-region, and every model that reads it")).toBeTruthy();
  // The model run shown is the one whose tests failed.
  const panel = screen.getByRole("region", { name: /sales\/top/ });
  expect(within(panel).getByText("Why its rows were not kept")).toBeTruthy();
  expect(within(panel).getByText("Failed")).toBeTruthy();
  expect(within(panel).getByText("north")).toBeTruthy();
  expect(within(panel).getByText('INSERT INTO "t_2" SELECT * FROM "t_1"')).toBeTruthy();
  expect(within(panel).getByText("sales/by-region").closest("a")?.getAttribute("href")).toBe(
    `${link}/tables/sales/by-region`,
  );
  // What its SELECT gave is kept; what it wrote was not (#494).
  expect(within(panel).getAllByText("2 rows").length).toBeGreaterThan(0);
  expect(
    within(panel).getByText(
      "Nothing was kept: its tests failed, and its table holds the rows it had.",
    ),
  ).toBeTruthy();
  expect(within(list).getByText("Nothing was kept")).toBeTruthy();
});

test("the address chooses a model run: a blocked one says why, and wrote nothing", async () => {
  show(<PipelineRunPage root={root} link={link} id="p1" modelRunId="m3" />);
  const panel = await screen.findByRole("region", { name: /sales\/report/ });
  expect(within(panel).getByText(/which it reads, did not succeed/)).toBeTruthy();
  expect(
    within(panel).getByText("Nothing was written: its table keeps the rows it had."),
  ).toBeTruthy();
  expect(within(panel).getByText("None: it did not get as far as writing.")).toBeTruthy();
  // The last model of the run: nothing reads it, so only "Retry this model".
  expect(within(panel).getByRole("button", { name: /Retry this model/ })).toBeTruthy();
  expect(within(panel).queryByRole("button", { name: /Retry from here/ })).toBeNull();
});

test("a model run's address that is not in the run says so and shows another", async () => {
  show(<PipelineRunPage root={root} link={link} id="p1" modelRunId="m9" />);
  expect(await screen.findByText(/not part of this run/)).toBeTruthy();
  expect(screen.getByText(/Showing sales\/top instead/)).toBeTruthy();
});

test("retry from here runs the model and what reads it in the run; retry this model, it alone", async () => {
  show(<PipelineRunPage root={root} link={link} id="p1" modelRunId="m2" />);
  const panel = await screen.findByRole("region", { name: /sales\/top/ });
  fireEvent.click(within(panel).getByRole("button", { name: /Retry from here/ }));
  const said = await answer("Retry");
  expect(said).toContain("Runs again: sales/top, sales/report.");
  await waitFor(() =>
    expect(posted().at(-1)?.body).toEqual({ model: "sales/top", downstream: true }),
  );
  await waitFor(() => expect(location.pathname).toBe(`${link}/pipeline-runs/p2`));
  fireEvent.click(within(panel).getByRole("button", { name: /Retry this model/ }));
  await answer("Retry");
  await waitFor(() => expect(posted().at(-1)?.body).toEqual({ model: "sales/top" }));
});

test("Re-run offers what failed, named, and the same request again", async () => {
  show(<PipelineRunPage root={root} link={link} id="p1" />);
  await screen.findByText(/Failed at/);
  fireEvent.click(screen.getByRole("button", { name: /Re-run/ }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /Retry what failed \(2 models\)/ }));
  const said = await answer("Retry");
  expect(said).toContain("Runs again: sales/top, sales/report.");
  await waitFor(() => expect(posted().at(-1)?.body).toEqual({ only: "failed" }));
});

test("a run that goes on can be canceled, and says what that does", async () => {
  routes[`GET ${root}/pipeline-runs/p1`] = () => [
    200,
    {
      pipelineRun: { ...pipelineRun, status: "running", error: null, finishedAt: null },
      modelRuns: [
        modelRun({ id: "m1", path: "sales/by-region", status: "running", finishedAt: null }),
        modelRun({
          id: "m2",
          path: "sales/top",
          status: "waiting",
          after: ["m1"],
          startedAt: null,
          finishedAt: null,
        }),
      ],
    },
  ];
  show(<PipelineRunPage root={root} link={link} id="p1" modelRunId="m2" />);
  const panel = await screen.findByRole("region", { name: /sales\/top/ });
  expect(
    within(panel).getByText(/It starts when sales\/by-region, which it reads, has succeeded/),
  ).toBeTruthy();
  // Nothing to retry while it goes.
  expect(within(panel).queryByRole("button", { name: /Retry/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel run" }));
  const said = await answer("Cancel run");
  expect(said).toContain("Models still waiting do not run.");
  await waitFor(() => expect(posted().at(-1)?.url).toContain("/pipeline-runs/p1/cancel"));
});

test("a run that is not there says so, with the way to the runs of models", async () => {
  show(<PipelineRunPage root={root} link={link} id="nope" />);
  expect(await screen.findByText("Nothing here")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Go to the runs of models" }).getAttribute("href")).toBe(
    `${link}/runs?kind=model`,
  );
});

test("a run of a parent groups its model runs by pipeline, a sub-pipeline under its parent, each with its title (#763)", async () => {
  const runs = [
    modelRun({ id: "r1", path: "revenue/daily", table: "revenue/daily" }),
    modelRun({
      id: "r2",
      path: "revenue/forecast/next",
      table: "revenue/forecast/next",
      position: 1,
      after: ["r1"],
    }),
    modelRun({
      id: "r3",
      path: "revenue/summary",
      table: "revenue/summary",
      position: 2,
      after: ["r2"],
    }),
  ];
  routes[`GET ${root}/pipeline-runs/p1`] = () => [
    200,
    {
      pipelineRun: { ...pipelineRun, status: "succeeded", error: null, pipeline: "revenue" },
      modelRuns: runs,
    },
  ];
  routes[`GET ${root}/models/graph`] = () => [
    200,
    {
      models: [],
      edges: [],
      order: [],
      pipelines: [
        { path: "revenue", title: "Revenue", parent: null, file: true, description: null },
        {
          path: "revenue/forecast",
          title: "Forecast",
          parent: "revenue",
          file: true,
          description: null,
        },
      ],
    },
  ];
  show(<PipelineRunPage root={root} link={link} id="p1" />);
  const parent = await screen.findByRole("region", { name: "Pipeline Revenue" });
  // Its own models, with the sub-pipeline counted apart (#817).
  expect(within(parent).getByRole("heading", { level: 3, name: /Revenue/ }).textContent).toContain(
    "2 models and 1 sub-pipeline",
  );
  const own = within(parent).getByRole("grid", { name: "Model runs of Revenue, in run order" });
  expect(within(own).getByText("revenue/daily")).toBeTruthy();
  expect(within(own).getByText("revenue/summary")).toBeTruthy();
  const sub = within(parent).getByRole("region", { name: "Sub-pipeline Forecast" });
  expect(within(sub).getByText("revenue/forecast/next")).toBeTruthy();
  expect(within(sub).getByRole("heading", { level: 3 }).textContent).toContain("1 model");
});

test("a run of a pipeline is titled by the pipeline's title, with its path, and leads to it (#812)", async () => {
  routes[`GET ${root}/pipeline-runs/p1`] = () => [
    200,
    {
      pipelineRun: {
        ...pipelineRun,
        status: "succeeded",
        error: null,
        // Its first model is a sub-pipeline's: it is not what names the run.
        model: "sales/clinics/daily_by_clinic",
        pipeline: "sales",
        pipelineTitle: "Sales",
      },
      modelRuns: [modelRun({ id: "m1", path: "sales/clinics/daily_by_clinic" })],
    },
  ];
  show(<PipelineRunPage root={root} link={link} id="p1" />);
  const title = await screen.findByRole("heading", { level: 1 });
  expect(title.textContent).toBe("Sales sales");
  expect(within(title).getByText("sales").className).toContain("text-code");
  expect(within(title).getByRole("link").getAttribute("href")).toBe(`${link}/pipelines/p/sales`);
  expect(screen.getByText(/Asked for the pipeline sales/)).toBeTruthy();
});

test("a run of a pipeline with no title is titled by its path; a run of one model by the model (#812)", async () => {
  routes[`GET ${root}/pipeline-runs/p1`] = () => [
    200,
    {
      pipelineRun: {
        ...pipelineRun,
        model: "sales/by-region",
        pipeline: "sales",
        pipelineTitle: null,
      },
      modelRuns,
    },
  ];
  show(<PipelineRunPage root={root} link={link} id="p1" />);
  expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("sales");
  cleanup();
  routes[`GET ${root}/pipeline-runs/p1`] = () => [200, { pipelineRun, modelRuns }];
  show(<PipelineRunPage root={root} link={link} id="p1" />);
  const title = await screen.findByRole("heading", { level: 1 });
  expect(title.textContent).toBe("sales/by-region");
  expect(within(title).getByRole("link").getAttribute("href")).toContain("sales/by-region");
});
