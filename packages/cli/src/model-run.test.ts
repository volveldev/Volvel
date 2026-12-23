import { afterEach, beforeEach, expect, test } from "vitest";
import { run } from "./cli.js";
import { windowLine } from "./model-run.js";

interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

let calls: Call[];
let pipelineReads: unknown[];
let peeked: boolean;
let startReply: { status: number; body: unknown };
/** What a check answers before a full refresh: by default, that it replaces no rows of an append. */
let replaced: { path: string; rowsReplaced?: number | null }[];
const realFetch = globalThis.fetch;

const pipelineRun = (over: Record<string, unknown> = {}) => ({
  id: "pr1",
  status: "running",
  model: "orders",
  models: ["orders", "daily"],
  error: null,
  ...over,
});
const modelRun = (
  id: string,
  path: string,
  status: string,
  over: Record<string, unknown> = {},
) => ({ id, path, status, rows: null, error: null, ...over });

beforeEach(() => {
  calls = [];
  pipelineReads = [];
  peeked = false;
  startReply = { status: 201, body: { pipelineRun: pipelineRun() } };
  replaced = [{ path: "orders" }];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).replace("http://x.test/api/v1", "");
    calls.push({
      method: init?.method ?? "GET",
      path,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    let status = 200;
    let body: unknown;
    if (path.startsWith("/tenants?")) body = { items: [{ id: "t1", slug: "acme", name: "Acme" }] };
    else if (path === "/tenants/t1/workspaces")
      body = { items: [{ id: "w1", slug: "dev", type: "dev" }] };
    else if (path.endsWith("/models/run")) {
      const { check, full } = JSON.parse(String(init?.body));
      if (check && full && startReply.status < 300) body = { plan: { models: replaced } };
      else ({ status, body } = startReply);
    }
    // The first read says what the run runs; following it reads again from the same answer.
    else if (path.includes("/pipeline-runs/") && !peeked) {
      peeked = true;
      body = pipelineReads[0] ?? { modelRuns: [] };
    } else if (path.includes("/pipeline-runs/")) body = pipelineReads.shift();
    else {
      status = 404;
      body = { code: "not_found" };
    }
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function cli(args: string[], confirm?: (question: string) => Promise<boolean>) {
  peeked = false;
  const out: string[] = [];
  const err: string[] = [];
  const code = await run([...args, "--tenant", "acme", "--workspace", "dev"], {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env: { VOLVEL_URL: "http://x.test", VOLVEL_TOKEN: "vxk_a", XDG_CONFIG_HOME: "/nonexistent" },
    sleep: async () => {},
    ...(confirm ? { confirm } : {}),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const start = () => calls.find((call) => call.path.endsWith("/models/run"));
/** What was sent to start a run; a check starts none. */
const begun = () =>
  calls
    .filter((call) => call.path.endsWith("/models/run"))
    .map((call) => call.body as { check?: boolean })
    .filter((body) => !body.check);

test("run <model> starts the run, says what it runs, and follows each model to the end", async () => {
  const orders = modelRun("m1", "orders", "succeeded", {
    rows: { inserted: 5, updated: 1, deleted: 0 },
  });
  pipelineReads = [
    {
      pipelineRun: pipelineRun(),
      modelRuns: [modelRun("m1", "orders", "running"), modelRun("m2", "daily", "waiting")],
    },
    { pipelineRun: pipelineRun(), modelRuns: [orders, modelRun("m2", "daily", "running")] },
    {
      pipelineRun: pipelineRun({ status: "succeeded" }),
      modelRuns: [
        orders,
        modelRun("m2", "daily", "succeeded", { rows: { inserted: 2, updated: 0, deleted: 3 } }),
      ],
    },
  ];
  const result = await cli(["run", "orders", "--downstream"]);
  expect(result.code).toBe(0);
  expect(start()).toMatchObject({
    method: "POST",
    path: "/tenants/t1/workspaces/w1/models/run",
    body: { model: "orders", downstream: true },
  });
  expect(result.out).toBe(
    [
      "Pipeline run pr1: 2 models: orders, daily.",
      "orders: running",
      "orders: succeeded. 5 inserted, 1 updated, 0 deleted.",
      "daily: running",
      "daily: succeeded. 2 inserted, 0 updated, 3 deleted.",
      "Succeeded.",
    ].join("\n"),
  );
});

/** A person at the terminal who gives this answer, and the questions put to them. */
function person(answer: boolean) {
  const questions: string[] = [];
  const confirm = async (question: string) => {
    questions.push(question);
    return answer;
  };
  return { questions, confirm };
}
const APPENDS = [
  { path: "sales/log", rowsReplaced: 1204 },
  { path: "sales/daily", rowsReplaced: null },
  { path: "sales/empty", rowsReplaced: 0 },
  { path: "sales/visits", rowsReplaced: 25_000 },
];
const APPENDS_SAID = [
  "This full refresh replaces every row of 2 models that add rows on each run:",
  "  sales/log: 1,204 rows now",
  "  sales/visits: about 25,000 rows now",
  "Rows that the models no longer give are deleted, and you cannot get them back.",
].join("\n");

test("a full refresh that replaces the rows of a model that adds rows asks first, and no starts nothing", async () => {
  replaced = APPENDS;
  const { questions, confirm } = person(false);
  const result = await cli(
    ["run", "--pipeline", "sales", "--full-refresh", "--downstream"],
    confirm,
  );
  expect(questions).toEqual(["Run the full refresh?"]);
  expect(result).toEqual({ code: 1, out: "", err: `${APPENDS_SAID}\nNothing was started.` });
  // The check is of the same run, and nothing else was sent.
  expect(calls.at(-1)?.body).toEqual({
    pipeline: "sales",
    downstream: true,
    full: true,
    check: true,
  });
  expect(begun()).toEqual([]);
});

test("a yes to the question starts the full refresh, and one model is said as one", async () => {
  replaced = [{ path: "orders", rowsReplaced: 1 }];
  const { questions, confirm } = person(true);
  const result = await cli(["run", "orders", "--full-refresh", "--no-wait"], confirm);
  expect(result.code).toBe(0);
  expect(questions).toHaveLength(1);
  expect(result.err).toBe(
    [
      "This full refresh replaces every row of a model that adds rows on each run:",
      "  orders: 1 row now",
      "Rows that the model no longer gives are deleted, and you cannot get them back.",
    ].join("\n"),
  );
  expect(begun()).toEqual([{ model: "orders", full: true }]);
});

test("--yes skips the question of a full refresh, and nothing is checked first", async () => {
  replaced = APPENDS;
  const { questions, confirm } = person(false);
  const args = ["run", "orders", "--full-refresh", "--yes", "--no-wait"];
  const result = await cli(args, confirm);
  expect(result).toMatchObject({ code: 0, err: "" });
  expect(questions).toEqual([]);
  expect(calls.filter((call) => call.path.endsWith("/models/run"))).toHaveLength(1);
  expect(begun()).toEqual([{ model: "orders", full: true }]);
});

test("with no terminal a full refresh warns with the same list and starts, and --json stays JSON", async () => {
  replaced = APPENDS;
  const result = await cli(["run", "orders", "--full-refresh", "--no-wait", "--json"]);
  expect(result).toMatchObject({ code: 0, err: APPENDS_SAID });
  expect(JSON.parse(result.out)).toMatchObject({ pipelineRun: { id: "pr1" } });
  expect(begun()).toEqual([{ model: "orders", full: true }]);
});

test("a run that replaces no rows of a model that adds rows asks nothing", async () => {
  const { questions, confirm } = person(false);
  // A full refresh of other models, and an append that has no rows yet.
  replaced = [
    { path: "orders", rowsReplaced: null },
    { path: "daily", rowsReplaced: 0 },
  ];
  expect(await cli(["run", "orders", "--full-refresh", "--no-wait"], confirm)).toMatchObject({
    code: 0,
    err: "",
  });
  // A run that is not a full refresh adds its rows: it is not even checked.
  calls = [];
  replaced = APPENDS;
  expect((await cli(["run", "orders", "--no-wait"], confirm)).code).toBe(0);
  expect(calls.filter((call) => call.path.endsWith("/models/run"))).toHaveLength(1);
  expect(questions).toEqual([]);
});

test("a full refresh the instance refuses is refused before any question", async () => {
  startReply = {
    status: 404,
    body: { code: "not_found", detail: 'The model "orders" was not found.' },
  };
  const { questions, confirm } = person(true);
  const result = await cli(["run", "orders", "--full-refresh"], confirm);
  expect(result.code).toBe(1);
  expect(result.err).toContain('There is no deployed model "orders" in dev.');
  expect(questions).toEqual([]);
  expect(begun()).toEqual([]);
});

test("--full-refresh asks for one, and an incremental model says which rows it read (#522)", async () => {
  const window = { by: "changed_at", from: null, to: null, watermark: "2026-12-05 19:58:00+00" };
  pipelineReads = [
    {
      pipelineRun: pipelineRun({ status: "succeeded", models: ["orders"], fullRefresh: true }),
      modelRuns: [
        modelRun("m1", "orders", "succeeded", {
          rows: { inserted: 5, updated: 0, deleted: 4 },
          window,
        }),
      ],
    },
  ];
  const result = await cli(["run", "orders", "--full-refresh"]);
  expect(result.code).toBe(0);
  expect(begun()).toEqual([{ model: "orders", full: true }]);
  expect(result.out).toContain(
    "orders: succeeded. 5 inserted, 0 updated, 4 deleted. Read every row: a full refresh. Highest kept: 2026-12-05 19:58:00+00.",
  );
  peeked = true;
  pipelineReads = [
    {
      pipelineRun: pipelineRun({ status: "succeeded", models: ["orders"] }),
      modelRuns: [
        modelRun("m1", "orders", "succeeded", {
          rows: { inserted: 1, updated: 2, deleted: 0 },
          window: { ...window, from: "2026-12-04 19:58:00+00", to: "2026-12-05 20:00:00+00" },
        }),
      ],
    },
  ];
  const json = await cli(["run", "orders", "--json"]);
  expect(JSON.parse(json.out.split("\n").at(-1) as string).modelRuns[0].window).toMatchObject({
    by: "changed_at",
    from: "2026-12-04 19:58:00+00",
  });
});

test("--from and --until backfill a range in slices, each said by its days, and the exit code says how it ended (#524)", async () => {
  const range = { from: "2026-03-01", to: "2026-03-03", slice: "day" };
  const slice = (at: number) => ({ at, from: `2026-03-0${at + 1}`, to: `2026-03-0${at + 1}` });
  const runs = (third: string) => [
    modelRun("s0", "daily", "succeeded", {
      slice: slice(0),
      rows: { inserted: 1, updated: 0, deleted: 0 },
      window: { by: "day", from: "2026-03-01", to: "2026-03-02", watermark: "2026-03-01" },
    }),
    modelRun("s1", "daily", "succeeded", {
      slice: slice(1),
      rows: { inserted: 1, updated: 0, deleted: 1 },
    }),
    modelRun("s2", "daily", third, {
      slice: slice(2),
      ...(third === "failed" ? { error: { code: "x", message: "It failed." } } : {}),
    }),
  ];
  startReply = { status: 201, body: { pipelineRun: pipelineRun({ models: ["daily"], range }) } };
  pipelineReads = [
    {
      pipelineRun: pipelineRun({ status: "succeeded", models: ["daily"], range }),
      modelRuns: runs("succeeded"),
    },
  ];
  const result = await cli([
    "run",
    "daily",
    "--from",
    "2026-03-01",
    "--until",
    "2026-03-03",
    "--downstream",
  ]);
  expect(result.code).toBe(0);
  // No --slice: the instance cuts a partitioned model by its partitions, any other by day (#525).
  expect(start()?.body).toEqual({
    model: "daily",
    downstream: true,
    range: { from: "2026-03-01", to: "2026-03-03" },
  });
  expect(result.out).toContain(
    "Pipeline run pr1: a backfill, 1 to 3 March 2026, by day: 1 model: daily, 3 runs.",
  );
  // A slice is named by its days, which say its window.
  expect(result.out).toContain("daily 2026-03-01: succeeded. 1 inserted, 0 updated, 0 deleted.");
  expect(result.out).not.toContain("Read day from");

  peeked = true;
  pipelineReads = [
    {
      pipelineRun: pipelineRun({ status: "failed", models: ["daily"], range, error: "It failed." }),
      modelRuns: runs("failed"),
    },
  ];
  const failed = await cli([
    "run",
    "daily",
    "--from",
    "2026-03-01",
    "--until",
    "2026-03-03",
    "--slice",
    "week",
    "--json",
  ]);
  expect(failed.code).toBe(1);
  expect(calls.filter((call) => call.path.endsWith("/models/run")).at(-1)?.body).toMatchObject({
    slice: "week",
  });
  expect(JSON.parse(failed.out.split("\n").at(-1) as string).pipelineRun.range).toEqual(range);
});

test("--check says what a backfill would run, and starts nothing", async () => {
  startReply = {
    status: 200,
    body: {
      plan: {
        range: { from: "2026-03-01", to: "2026-03-31", slice: "day" },
        slices: 31,
        most: 366,
        modelRuns: 32,
        models: [
          {
            path: "daily",
            slices: 31,
            paused: false,
            last: { written: 4, slice: { from: "2026-02-28", to: "2026-02-28" } },
          },
          { path: "summary", slices: null, paused: false, last: null },
          { path: "log", slices: null, paused: false, skips: "Its table had rows.", last: null },
        ],
      },
    },
  };
  const result = await cli([
    "run",
    "daily",
    "--from",
    "2026-03-01",
    "--until",
    "2026-03-31",
    "--downstream",
    "--check",
  ]);
  expect(result.code).toBe(0);
  expect(start()?.body).toMatchObject({ check: true, downstream: true });
  expect(result.out.split("\n")).toEqual([
    "Would backfill 1 to 31 March 2026, by day: 31 slices (at most 366), 32 model runs. Nothing was started.",
    "  daily: 31 slices. Its last slice, 2026-02-28, wrote 4 rows.",
    "  summary: once, after what it reads.",
    "  log: not run. Its table had rows.",
  ]);
  // Nothing to follow.
  expect(calls.filter((call) => call.path.includes("/pipeline-runs/"))).toHaveLength(0);
});

test("a backfill's flags are checked before anything is sent", async () => {
  const said = async (args: string[]) => {
    const result = await cli(["run", "daily", ...args]);
    expect(result.code).toBe(1);
    expect(start()).toBeUndefined();
    return result.err;
  };
  expect(await said(["--from", "2026-03-01"])).toContain("A backfill needs its last day too");
  expect(await said(["--until", "2026-03-31"])).toContain("A backfill needs its first day too");
  expect(await said(["--from", "2026-03-01", "--until", "31 March"])).toContain(
    '--until takes a day, written YYYY-MM-DD: "31 March" is not.',
  );
  expect(await said(["--from", "March", "--until", "2026-03-31"])).toContain(
    '--from takes a day, written YYYY-MM-DD: "March" is not.',
  );
  expect(
    await said(["--from", "2026-03-01", "--until", "2026-03-31", "--slice", "year"]),
  ).toContain('--slice is day, week or month: "year" is not.');
  expect(await said(["--from", "2026-03-01", "--until", "2026-03-31", "--full-refresh"])).toContain(
    "--full-refresh and --from cannot be used together",
  );
  // `--to` names models, so a backfill cannot also run to some.
  expect(
    await said(["--from", "2026-03-01", "--until", "2026-03-31", "--to", "sales/summary"]),
  ).toContain("--to and --from cannot be used together");
  expect(await said(["--slice", "day"])).toContain("--slice is for a backfill");
});

test("runs <id> of a pipeline names it by its title and path, not its first model (#812)", async () => {
  pipelineReads = [
    {
      pipelineRun: pipelineRun({
        status: "succeeded",
        model: "sales/clinics/daily_by_clinic",
        pipeline: "sales",
        pipelineTitle: "Sales",
      }),
      modelRuns: [modelRun("m1", "sales/clinics/daily_by_clinic", "succeeded")],
    },
  ];
  const result = await cli(["runs", "pr1"]);
  expect(result.out.split("\n")[0]).toBe("Pipeline run of the pipeline Sales (sales): succeeded");
});

test("runs <id> of a backfill says its range", async () => {
  pipelineReads = [
    {
      pipelineRun: pipelineRun({
        status: "succeeded",
        range: { from: "2026-03-01", to: "2026-03-31", slice: "week" },
      }),
      modelRuns: [
        modelRun("s0", "daily", "succeeded", {
          slice: { at: 0, from: "2026-03-01", to: "2026-03-01" },
          rows: { inserted: 1, updated: 0, deleted: 0 },
        }),
      ],
    },
  ];
  const result = await cli(["runs", "pr1"]);
  expect(result.out).toContain(
    "Pipeline run of orders, a backfill, 1 to 31 March 2026, by week: succeeded",
  );
  expect(result.out).toContain("daily 2026-03-01: succeeded.");
});

test("every request carries x-volvel-client: cli", async () => {
  await cli(["run", "orders", "--no-wait"]);
  expect(calls.length).toBeGreaterThan(1);
  for (const call of calls) expect(call.headers["x-volvel-client"], call.path).toBe("cli");
});

test("--to takes repeated and comma-separated models; --no-wait returns at once", async () => {
  const result = await cli(["run", "orders", "--to", "a,b", "--to", "c", "--no-wait"]);
  expect(result.code).toBe(0);
  expect(start()?.body).toEqual({ model: "orders", to: ["a", "b", "c"] });
  // One read to say what it runs, and no following.
  expect(calls.filter((call) => call.path.includes("/pipeline-runs/"))).toHaveLength(1);
  expect(result.out).toContain("Pipeline run pr1");
});

test("--downstream and --to together are refused before anything is sent", async () => {
  const result = await cli(["run", "orders", "--downstream", "--to", "a"]);
  expect(result).toMatchObject({
    code: 1,
    err: expect.stringContaining("cannot be used together"),
  });
  expect(start()).toBeUndefined();
});

test("a failed run exits 1 and says why; a canceled one exits 3", async () => {
  pipelineReads = [
    {
      pipelineRun: pipelineRun({ status: "failed", error: "orders failed" }),
      modelRuns: [
        modelRun("m1", "orders", "failed", { error: { code: "sql", message: "no such column" } }),
      ],
    },
  ];
  const failed = await cli(["run", "orders"]);
  expect(failed.code).toBe(1);
  expect(failed.out).toContain("orders: failed. no such column");
  expect(failed.out).toContain("Failed. orders failed");

  pipelineReads = [
    {
      pipelineRun: pipelineRun({ status: "cancelled" }),
      modelRuns: [modelRun("m1", "orders", "cancelled")],
    },
  ];
  const canceled = await cli(["run", "orders"]);
  expect(canceled.code).toBe(3);
  expect(canceled.out).toContain("Canceled.");
});

test("a run canceled too late is followed until its models end, and says how it ended", async () => {
  const late = "The cancel came too late: the rows were already being saved.";
  pipelineReads = [
    {
      pipelineRun: pipelineRun({ status: "cancelled", finishedAt: null }),
      modelRuns: [modelRun("m1", "orders", "running")],
    },
    {
      pipelineRun: pipelineRun({
        status: "succeeded",
        finishedAt: "2026-12-23T00:00:00.000Z",
        error: late,
      }),
      modelRuns: [modelRun("m1", "orders", "succeeded")],
    },
  ];
  const result = await cli(["run", "orders"]);
  expect(result.code).toBe(0);
  expect(result.out).not.toContain("Canceled.");
  expect(result.out).toContain("Succeeded.");
});

test("--json prints the final run only", async () => {
  const final = {
    pipelineRun: pipelineRun({ status: "succeeded" }),
    modelRuns: [modelRun("m1", "orders", "succeeded")],
  };
  pipelineReads = [final];
  const result = await cli(["run", "orders", "--json"]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toEqual(final);
});

test("a --to model that is not deployed is the one named (#494)", async () => {
  startReply = {
    status: 404,
    body: { code: "not_found", detail: 'The model "sales/nope" was not found.' },
  };
  const result = await cli(["run", "orders", "--to", "sales/nope"]);
  expect(result.code).toBe(1);
  expect(result.err).toContain('no deployed model "sales/nope"');
  expect(result.err).not.toContain('"orders"');
});

test("runs <id> of a pipeline run shows how each model ended (#494)", async () => {
  pipelineReads = [
    {
      pipelineRun: pipelineRun({ status: "succeeded" }),
      modelRuns: [
        modelRun("m1", "orders", "succeeded", {
          rows: { given: 3, inserted: 3, updated: 0, deleted: 0, read: {} },
        }),
        modelRun("m2", "daily", "tests_failed", {
          error: { code: "tests_failed", message: "A test of the rows failed." },
        }),
      ],
    },
  ];
  const result = await cli(["runs", "pr1"]);
  expect(result.code).toBe(0);
  expect(result.out).toBe(
    [
      "Pipeline run of orders: succeeded",
      "  orders: succeeded. 3 inserted, 0 updated, 0 deleted.",
      "  daily: tests failed. A test of the rows failed.",
    ].join("\n"),
  );
});

test("a path that is no deployed model is said plainly", async () => {
  startReply = { status: 404, body: { code: "not_found", detail: "No such model." } };
  const result = await cli(["run", "nope"]);
  expect(result).toMatchObject({
    code: 1,
    err: expect.stringContaining('no deployed model "nope"'),
  });
});

test("a rule in SQL that failed is said with its name, what it means, the count and its first rows (#629)", async () => {
  const sample = Array.from({ length: 20 }, (_, at) => ({
    day: `2026-03-${String(at + 1).padStart(2, "0")}`,
    visits: 3,
    completed: 4,
  }));
  pipelineReads = [
    {
      pipelineRun: pipelineRun({ status: "failed", error: "daily failed its tests" }),
      modelRuns: [
        modelRun("m1", "daily", "tests_failed", {
          rows: { inserted: null, updated: null, deleted: null },
          error: {
            code: "tests_failed",
            message:
              'A test of the rows failed, so they were not kept: the table holds the rows it had. The test "completed_not_over_visits" found 31 rows that break its rule: Completed visits are never more than visits.',
          },
          tests: [
            { test: { type: "not_null", column: "day" }, passed: true, failing: 0, sample: [] },
            {
              test: {
                type: "sql",
                name: "completed_not_over_visits",
                description: "Completed visits are never more than visits.",
                sql: "select day, visits, completed from this where completed > visits",
              },
              passed: false,
              failing: 31,
              sample,
              columns: ["day", "visits", "completed"],
            },
          ],
        }),
      ],
    },
  ];
  const failed = await cli(["run", "daily"]);
  expect(failed.code).toBe(1);
  const lines = failed.out.split("\n");
  const at = lines.indexOf(
    "  completed_not_over_visits: 31 rows break it. Completed visits are never more than visits. The first 20:",
  );
  expect(at).toBeGreaterThan(0);
  expect(lines[at - 1]).toMatch(/^daily: tests failed\. A test of the rows failed/);
  expect(lines[at + 1]).toBe("    day=2026-03-01  visits=3  completed=4");
  expect(lines[at + 20]).toBe("    day=2026-03-20  visits=3  completed=4");
  expect(lines[at + 21]).toBe("Failed. daily failed its tests");
});

test("a run's window line says the lookback and the key the run kept, not today's (#625)", () => {
  const window = {
    by: "changed_at",
    from: "2026-12-04 02:00:00+00",
    to: "2026-12-05 02:00:00+00",
    watermark: "2026-12-05 01:58:00+00",
  };
  const reads = { key: ["visit_no"], by: "changed_at", lookback: "1 day" };
  expect(windowLine(window, false, { reads, writeMode: "merge" })).toBe(
    "Read changed_at from 2026-12-04 02:00:00+00 to 2026-12-05 02:00:00+00, looking back 1 day. Merged on visit_no. Highest kept: 2026-12-05 01:58:00+00.",
  );
  expect(windowLine({ ...window, from: null, to: null }, true, { reads, writeMode: "merge" })).toBe(
    "Read every row: a full refresh. Merged on visit_no. Highest kept: 2026-12-05 01:58:00+00.",
  );
  // A run made before 0.12 kept neither.
  expect(windowLine(window, false, { reads: null, writeMode: "merge" })).toBe(
    "Read changed_at from 2026-12-04 02:00:00+00 to 2026-12-05 02:00:00+00. Highest kept: 2026-12-05 01:58:00+00.",
  );
});

test("--upstream asks for what the model reads to run first (#673)", async () => {
  const result = await cli(["run", "vetbase/daily_visits", "--upstream", "--no-wait"]);
  expect(result.code).toBe(0);
  expect(start()?.body).toEqual({ model: "vetbase/daily_visits", upstream: true });
});

test("--pipeline runs every model of a pipeline, and says it is the pipeline's run (#673)", async () => {
  startReply = {
    status: 201,
    body: {
      pipelineRun: pipelineRun({
        model: "revenue/daily_by_clinic",
        models: ["revenue/daily_by_clinic", "revenue/clinic_summary"],
        pipeline: "revenue",
      }),
    },
  };
  pipelineReads = [
    {
      modelRuns: [
        modelRun("m1", "revenue/daily_by_clinic", "waiting"),
        modelRun("m2", "revenue/clinic_summary", "waiting"),
      ],
    },
  ];
  const result = await cli(["run", "--pipeline", "revenue/", "--downstream", "--no-wait"]);
  expect(result.code).toBe(0);
  expect(start()?.body).toEqual({ pipeline: "revenue", downstream: true });
  expect(result.out).toBe(
    "Pipeline run pr1: the pipeline revenue, 2 models: revenue/daily_by_clinic, revenue/clinic_summary.",
  );
});

test("--pipeline with --from backfills the pipeline and its sub-pipelines, and names them (#797)", async () => {
  const range = { from: "2026-03-01", to: "2026-03-02", slice: "day" };
  startReply = {
    status: 201,
    body: {
      pipelineRun: pipelineRun({
        model: "revenue/daily",
        models: ["revenue/daily", "revenue/forecast/next"],
        pipeline: "revenue",
        // Named by its title, with its path (#812).
        pipelineTitle: "Revenue",
        range,
      }),
    },
  };
  const slice = (at: number) => ({ at, from: `2026-03-0${at + 1}`, to: `2026-03-0${at + 1}` });
  pipelineReads = [
    {
      modelRuns: [
        modelRun("m1", "revenue/daily", "waiting", { slice: slice(0) }),
        modelRun("m2", "revenue/daily", "waiting", { slice: slice(1) }),
        modelRun("m3", "revenue/forecast/next", "waiting", { slice: slice(0) }),
        modelRun("m4", "revenue/forecast/next", "waiting", { slice: slice(1) }),
      ],
    },
  ];
  const result = await cli([
    "run",
    "--pipeline",
    "revenue",
    "--from",
    "2026-03-01",
    "--until",
    "2026-03-02",
    "--no-wait",
  ]);
  expect(result.code).toBe(0);
  expect(start()?.body).toEqual({
    pipeline: "revenue",
    range: { from: "2026-03-01", to: "2026-03-02" },
  });
  expect(result.out).toBe(
    "Pipeline run pr1: a backfill of the pipeline Revenue (revenue) and its sub-pipeline revenue/forecast, 1 to 2 March 2026, by day: 2 models: revenue/daily, revenue/forecast/next, 4 runs.",
  );
});

test("--pipeline with --check names the sub-pipelines the backfill covers (#797)", async () => {
  startReply = {
    status: 200,
    body: {
      plan: {
        range: { from: "2026-03-01", to: "2026-03-02", slice: "day" },
        slices: 2,
        most: 366,
        modelRuns: 4,
        models: [
          { path: "revenue/daily", pipeline: "revenue", slices: 2, paused: false, last: null },
          {
            path: "revenue/forecast/next",
            pipeline: "revenue/forecast",
            slices: 2,
            paused: true,
            last: null,
          },
        ],
        pipelines: [
          { path: "revenue", title: "Revenue" },
          { path: "revenue/forecast", title: "Forecast" },
        ],
      },
    },
  };
  const result = await cli([
    "run",
    "--pipeline",
    "revenue",
    "--from",
    "2026-03-01",
    "--until",
    "2026-03-02",
    "--check",
  ]);
  expect(result.code).toBe(0);
  expect(result.out.split("\n")[0]).toBe(
    "Would backfill the pipeline Revenue (revenue) and its sub-pipeline revenue/forecast, 1 to 2 March 2026, by day: 2 slices (at most 366), 4 model runs. Nothing was started.",
  );
  expect(result.out).toContain("revenue/forecast/next: 2 slices, paused, so skipped.");
});

test("--upstream and --pipeline are refused, in words, where they cannot go (#673)", async () => {
  const said = async (args: string[]) => {
    const result = await cli(["run", ...args]);
    expect(result.code).toBe(1);
    expect(start()).toBeUndefined();
    return result.err;
  };
  expect(await said(["daily", "--upstream", "--to", "summary"])).toContain(
    "--upstream and --to cannot be used together",
  );
  expect(
    await said(["daily", "--upstream", "--from", "2026-03-01", "--until", "2026-03-31"]),
  ).toContain("--upstream and --from cannot be used together");
  expect(await said(["daily", "--pipeline", "revenue"])).toContain(
    "Run a model or a pipeline, not both",
  );
  expect(await said(["--pipeline", "revenue", "--upstream"])).toContain(
    "--pipeline and --upstream cannot be used together",
  );
  expect(await said(["--pipeline", "revenue", "--to", "a"])).toContain(
    "--pipeline and --to cannot be used together",
  );
  expect(await said(["--pipeline", "/"])).toContain("--pipeline needs the pipeline's path");
});

test("--check says what each model would rewrite, and one that is running (#673)", async () => {
  startReply = {
    status: 200,
    body: {
      plan: {
        range: null,
        slices: 0,
        most: 366,
        modelRuns: 3,
        running: false,
        runningRun: null,
        models: [
          {
            path: "vetbase/visits",
            slices: null,
            paused: false,
            window: { by: "changed_at", from: "2026-12-06 00:00:00+00", to: null },
            whole: false,
            running: { pipelineRunId: "pr0", since: "2026-12-09T02:00:00.000Z" },
            last: null,
          },
          {
            path: "vetbase/daily_visits",
            slices: null,
            paused: false,
            window: { by: "day", from: "2026-12-01", to: "2026-12-10" },
            whole: false,
            running: null,
            last: { written: 40, slice: null },
          },
          {
            path: "vetbase/summary",
            slices: null,
            paused: false,
            window: null,
            whole: true,
            running: null,
            last: null,
          },
        ],
      },
    },
  };
  const result = await cli(["run", "vetbase/daily_visits", "--upstream", "--check"]);
  expect(result.code).toBe(0);
  expect(start()?.body).toMatchObject({ upstream: true, check: true });
  expect(result.out.split("\n")).toEqual([
    "Would run 3 model runs. Nothing was started.",
    "  vetbase/visits: once, after what it reads. Rewrites changed_at from 2026-12-06 00:00:00+00 on. A run of it is running since 2026-12-09T02:00:00.000Z (pipeline run pr0): this one would wait for it.",
    "  vetbase/daily_visits: once, after what it reads. Rewrites day from 2026-12-01 to 2026-12-10. Its last run wrote 40 rows.",
    "  vetbase/summary: once, after what it reads. Rewrites its table whole.",
  ]);
});
