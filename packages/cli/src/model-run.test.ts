import { afterEach, beforeEach, expect, test } from "vitest";
import { run } from "./cli.js";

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
    else if (path.endsWith("/models/run")) ({ status, body } = startReply);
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

async function cli(args: string[]) {
  peeked = false;
  const out: string[] = [];
  const err: string[] = [];
  const code = await run([...args, "--tenant", "acme", "--workspace", "dev"], {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env: { VOLVEL_URL: "http://x.test", VOLVEL_TOKEN: "vxk_a", XDG_CONFIG_HOME: "/nonexistent" },
    sleep: async () => {},
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const start = () => calls.find((call) => call.path.endsWith("/models/run"));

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
  expect(start()?.body).toEqual({ model: "orders", full: true });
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
