import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { advancePipelineRun, runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Backfill (#524, decision 0019 §6): one pipeline run over a range of days, cut into slices. Each
 * slice of an incremental model is a model run whose window is the slice, oldest first, one after
 * another; a failed slice blocks the slices after it, and a retry runs only those. Downstream, an
 * incremental model runs the same slices, any other once after the last.
 */

const PASSWORD = "a-good-long-password";
let t: TestApp;
let alice: Client;
let tenant: string;
let dev: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = () => `/tenants/${tenant}/workspaces/${dev}`;

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});

const MANIFESTS = [
  manifest("table", "events", {
    columns: {
      ref: { type: "text" },
      amount: { type: "integer" },
      day: { type: "date" },
      happened: { type: "timestamp" },
      seq: { type: "integer" },
      note: { type: "text" },
    },
  }),
  // Daily totals, replaced by window: a slice replaces its own day.
  manifest("model", "bf/daily", {
    sql: "select day, sum(amount) as total, count(*) as n from events where note = 'bf' group by day",
    incremental: { by: "day" },
    tests: [{ type: "not_null", column: "total" }],
  }),
  // Incremental on its own column, downstream: it runs the same slices.
  manifest("model", "bf/doubled", {
    sql: 'select day, total * 2 as doubled from "bf/daily"',
    writeMode: "merge",
    mergeKey: ["day"],
    incremental: { by: "day" },
  }),
  // Not incremental: it runs once, after the last slice.
  manifest("model", "bf/all", { sql: 'select sum(total) as total from "bf/daily"' }),
  // Rows by a timestamp.
  manifest("model", "bf/stamped", {
    sql: "select ref, happened, amount from events where note = 'bf'",
    writeMode: "merge",
    mergeKey: ["ref"],
    incremental: { by: "happened", lookback: "1 hour" },
  }),
  // By an integer: no days to cut.
  manifest("model", "bf/sequenced", {
    sql: "select ref, seq from events where note = 'bf'",
    writeMode: "merge",
    mergeKey: ["ref"],
    incremental: { by: "seq", lookback: 10 },
  }),
];

async function deploy() {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: MANIFESTS,
    code: "",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  expect(stored.status, JSON.stringify(stored.body)).toBe(201);
  const deployed = await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
}

/** Runs the `models` step until nothing is queued or running, as the background loop would. */
async function drain() {
  for (let i = 0; i < 500; i += 1) {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const going = await t.db
      .selectFrom("model_run")
      .select("id")
      .where("workspace_id", "=", dev)
      .where("status", "in", ["waiting", "queued", "running"])
      .executeTakeFirst();
    if (!going) return;
  }
  throw new Error("the model runs did not end");
}

async function detail(id: string) {
  const read = await alice.get(`${ws()}/pipeline-runs/${id}`);
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  return read.body as { pipelineRun: Any; modelRuns: Any[] };
}

async function rowsOf(path: string, order: string): Promise<Any[]> {
  const page = await alice.get(`${ws()}/rows/${path}?limit=1000`);
  expect(page.status, JSON.stringify(page.body)).toBe(200);
  return (page.body.items as Any[]).sort((a, b) =>
    String(a[order]).localeCompare(String(b[order])),
  );
}

const MARCH = { from: "2026-03-01", to: "2026-03-31" };
const day = (n: number) => `2026-03-${String(n).padStart(2, "0")}`;
let rowIds: Map<string, string>;

beforeAll(async () => {
  t = await startTestApp();
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "acme", name: "acme" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const admin = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: admin.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  await deploy();
  // One row a day in March, and one either side of it that no backfill of March reads.
  const rows = [
    ...Array.from({ length: 31 }, (_, at) => ({
      ref: `m${at + 1}`,
      amount: 1,
      day: day(at + 1),
      happened: `${day(at + 1)}T12:00:00Z`,
      seq: at + 1,
      note: "bf",
    })),
    {
      ref: "feb",
      amount: 100,
      day: "2026-02-28",
      happened: "2026-02-28T23:59:59Z",
      seq: 0,
      note: "bf",
    },
    {
      ref: "apr",
      amount: 100,
      day: "2026-04-01",
      happened: "2026-04-01T00:00:00Z",
      seq: 99,
      note: "bf",
    },
  ];
  const made = await alice.post(`${ws()}/rows/events`, { rows });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  rowIds = new Map((made.body.items as Any[]).map((one) => [one.ref, one.id]));
});

afterAll(async () => {
  await t?.stop();
});

describe("what a backfill may be", () => {
  test("refuses, in words, a model that is not incremental or reads by an integer, and a range that is not one", async () => {
    const start = (body: Record<string, unknown>) => alice.post(`${ws()}/models/run`, body);
    const said = async (body: Record<string, unknown>) => {
      const answer = await start(body);
      expect(answer.status, JSON.stringify(answer.body)).toBe(400);
      return String(answer.body.detail ?? answer.body.message ?? JSON.stringify(answer.body));
    };
    expect(await said({ model: "bf/all", range: MARCH })).toContain(
      '"bf/all" is not incremental: each run reads every row, so it has no range to backfill.',
    );
    expect(await said({ model: "bf/sequenced", range: MARCH })).toContain(
      'reads new rows by "seq", an integer, which has no days to cut a range into',
    );
    expect(
      await said({ model: "bf/daily", range: { from: "2026-03-31", to: "2026-03-01" } }),
    ).toContain("The range ends on 2026-03-01, before it starts on 2026-03-31.");
    expect(
      await said({ model: "bf/daily", range: { from: "2026-02-30", to: "2026-03-01" } }),
    ).toContain(`The range's from must be a day written YYYY-MM-DD: "2026-02-30" is not.`);
    expect(await said({ model: "bf/daily", range: { from: "2026-01-01", to: "2027-12-31" } })).toBe(
      "From 2026-01-01 to 2027-12-31 by day is 730 slices, more than the 366 one backfill may have (BACKFILL_SLICES_MOST). Backfill a shorter range, or by week or month.",
    );
    expect(await said({ model: "bf/daily", range: MARCH, full: true })).toContain(
      "A backfill reads each slice of its range, and a full refresh reads every row",
    );
    // A range needs both its days; `to` names models only, so a day there is a model not found.
    expect((await start({ model: "bf/daily", range: { from: "2026-03-01" } })).status).toBe(400);
    expect((await start({ model: "bf/daily", to: "2026-03-01" })).status).toBe(404);
    expect(await said({ model: "bf/daily", range: MARCH, to: ["bf/doubled"] })).toContain(
      "A backfill runs the model alone or with every model that reads it.",
    );
    expect(await said({ model: "bf/daily", slice: "week" })).toContain("`slice` is for a backfill");
    expect((await start({ model: "bf/daily", range: MARCH, slice: "year" })).status).toBe(400);
    // A check is refused in the same words as the start (#530).
    expect(await said({ model: "bf/sequenced", range: MARCH, check: true })).toContain(
      'reads new rows by "seq", an integer, which has no days to cut a range into',
    );
    expect(
      await said({
        model: "bf/daily",
        range: { from: "2026-01-01", to: "2027-12-31" },
        check: true,
      }),
    ).toContain("730 slices, more than the 366 one backfill may have");
    // A check of a backfill before any run: what it would run, and no guide yet.
    const checked = await start({ model: "bf/daily", range: MARCH, check: true });
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    expect(checked.body.plan).toEqual({
      range: { ...MARCH, slice: "day" },
      slices: 31,
      most: 366,
      modelRuns: 31,
      words:
        "Backfill the model `bf/daily` from 2026-03-01 to 2026-03-31: 31 slices of a day, each a run of its own, oldest first, that writes the rows of its days again. 31 model runs in all.",
      models: [
        {
          path: "bf/daily",
          slices: 31,
          pipeline: "bf",
          paused: false,
          heldBy: null,
          skips: null,
          window: null,
          whole: false,
          // A backfill replaces no table whole.
          rowsReplaced: null,
          running: null,
          last: null,
        },
      ],
      running: false,
      runningRun: null,
      pipelines: [{ path: "bf", title: null, parent: null }],
    });
    // Nothing was started by any of them.
    expect(
      await t.db.selectFrom("pipeline_run").select("id").where("workspace_id", "=", dev).execute(),
    ).toEqual([]);
  });
});

describe("a backfill of March by day", () => {
  let first: string;

  test("runs 31 slices oldest first, the incremental model downstream in the same slices, and the other once after", async () => {
    const started = await alice.post(`${ws()}/models/run`, {
      model: "bf/daily",
      range: MARCH,
      downstream: true,
    });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    first = started.body.pipelineRun.id;
    expect(started.body.pipelineRun.range).toEqual({ ...MARCH, slice: "day" });

    const before = await detail(first);
    const of = (path: string) => before.modelRuns.filter((one) => one.path === path);
    expect(of("bf/daily")).toHaveLength(31);
    expect(of("bf/doubled")).toHaveLength(31);
    expect(of("bf/all")).toHaveLength(1);
    // Each slice waits for its own slice before; downstream, for the same slice of what it reads.
    const daily = of("bf/daily");
    const doubled = of("bf/doubled");
    expect(daily[0].after).toEqual([]);
    expect(daily[5].after).toEqual([daily[4].id]);
    expect(daily[5].slice).toEqual({ at: 5, from: day(6), to: day(6) });
    expect(new Set(doubled[5].after)).toEqual(new Set([daily[5].id, doubled[4].id]));
    expect(of("bf/all")[0].after).toEqual([daily[30].id]);
    expect(of("bf/all")[0].slice).toBeNull();
    // One run of a model at a time: only the first slice is queued.
    expect(before.modelRuns.filter((one) => one.status === "queued").map((one) => one.id)).toEqual([
      daily[0].id,
    ]);

    await drain();
    const after = await detail(first);
    expect(after.pipelineRun.status).toBe("succeeded");
    const ran = after.modelRuns.filter((one) => one.path === "bf/daily");
    // Oldest first, one after another.
    for (let at = 1; at < ran.length; at += 1) {
      expect(new Date(ran[at].startedAt).getTime()).toBeGreaterThanOrEqual(
        new Date(ran[at - 1].finishedAt).getTime(),
      );
    }
    // Each slice's window is its day, with no lookback, bound and not written in.
    expect(ran[9].window).toMatchObject({ by: "day", from: day(10), to: day(11) });
    expect(ran[9].statement).toContain(`"day" >= $1::date and "day" < $2::date`);
    expect(ran[9].rows).toMatchObject({ given: 1, inserted: 1, deleted: 0 });
    // The days of the range, and none either side of it.
    const totals = await rowsOf("bf/daily", "day");
    expect(totals.map((one) => one.day)).toEqual(
      Array.from({ length: 31 }, (_, at) => day(at + 1)),
    );
    expect((await rowsOf("bf/doubled", "day")).every((one) => one.doubled === 2)).toBe(true);
    expect((await rowsOf("bf/all", "total"))[0].total).toBe(31);

    // The run log has one row for it, with its range.
    const log = await alice.get(`${ws()}/activity?kind=model&limit=50`);
    expect(log.status, JSON.stringify(log.body)).toBe(200);
    const rows = (log.body.items as Any[]).filter((one) => one.id === first);
    expect(rows).toHaveLength(1);
    expect(rows[0].range).toEqual({ ...MARCH, slice: "day" });

    // The backfill sheet's last backfill: only runs with a range, newest first.
    const backfills = await alice.get(`${ws()}/pipeline-runs?model=bf/daily&backfill=true`);
    expect(backfills.status, JSON.stringify(backfills.body)).toBe(200);
    expect(backfills.body.items[0].id).toBe(first);
    expect((backfills.body.items as Any[]).every((one) => one.range !== null)).toBe(true);
  });

  test("a check says the slices, the models downstream and what a slice of the same grain wrote", async () => {
    const checked = await alice.post(`${ws()}/models/run`, {
      model: "bf/daily",
      range: { from: "2026-03-01", to: "2026-03-14" },
      slice: "week",
      downstream: true,
      check: true,
    });
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    const plan = checked.body.plan;
    // 1 March 2026 is a Sunday: its week is cut to it, then two whole weeks.
    expect(plan.range).toEqual({ from: "2026-03-01", to: "2026-03-14", slice: "week" });
    expect(plan.slices).toBe(3);
    expect(plan.modelRuns).toBe(7);
    // In the order they run: each after what it reads.
    expect(plan.models.map((one: Any) => [one.path, one.slices])).toEqual([
      ["bf/daily", 3],
      ["bf/all", null],
      ["bf/doubled", 3],
    ]);
    // No week was cut before: the guide is the last run that succeeded, March's last day.
    expect(plan.models[0].last).toMatchObject({
      written: 1,
      given: 1,
      slice: { from: day(31), to: day(31) },
      grain: "day",
    });
    // A model run whole: its last run.
    expect(plan.models[1].last).toMatchObject({ slice: null, grain: null });
    // By day, the last slice by day.
    const byDay = await alice.post(`${ws()}/models/run`, {
      model: "bf/daily",
      range: MARCH,
      check: true,
    });
    expect(byDay.body.plan.models[0].last).toMatchObject({
      written: 1,
      slice: { from: day(31), to: day(31) },
      grain: "day",
    });
    // Still the one run.
    const runs = await t.db
      .selectFrom("pipeline_run")
      .select("id")
      .where("workspace_id", "=", dev)
      .execute();
    expect(runs.map((one) => one.id)).toEqual([first]);
  });

  test("a failed slice keeps its day's rows and blocks the slices after it; a retry runs only those", async () => {
    // The 9th has more; the 10th has no amount, so its total fails its test.
    await alice.patch(`${ws()}/row/${rowIds.get("m9")}/events`, { amount: 5 });
    await alice.patch(`${ws()}/row/${rowIds.get("m10")}/events`, { amount: null });
    const started = await alice.post(`${ws()}/models/run`, {
      model: "bf/daily",
      range: MARCH,
      downstream: true,
    });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const id = started.body.pipelineRun.id;
    await drain();
    const ran = await detail(id);
    expect(ran.pipelineRun.status).toBe("failed");
    const daily = ran.modelRuns.filter((one) => one.path === "bf/daily");
    expect(daily.slice(0, 9).every((one) => one.status === "succeeded")).toBe(true);
    expect(daily[9].status).toBe("tests_failed");
    expect(daily.slice(10).every((one) => one.status === "blocked")).toBe(true);
    expect(daily[10].error.message).toBe(
      "The slice before it, 2026-03-10, did not succeed, so it was not run. Its rows are as they were. A retry of what failed runs it.",
    );
    const doubled = ran.modelRuns.filter((one) => one.path === "bf/doubled");
    expect(doubled[9].status).toBe("blocked");
    expect(doubled[9].error.message).toContain(
      '"bf/daily", which it reads, did not succeed for 2026-03-10',
    );
    expect(ran.modelRuns.find((one) => one.path === "bf/all").status).toBe("blocked");
    expect(ran.pipelineRun.error).toMatch(
      /^45 model runs did not succeed\. "bf\/daily", 2026-03-10: /,
    );
    // The 9th was written; the 10th kept its rows.
    const totals = new Map((await rowsOf("bf/daily", "day")).map((one) => [one.day, one.total]));
    expect(totals.get(day(9))).toBe(5);
    expect(totals.get(day(10))).toBe(1);

    await alice.patch(`${ws()}/row/${rowIds.get("m10")}/events`, { amount: 7 });
    const retried = await alice.post(`${ws()}/pipeline-runs/${id}/retry`, { only: "failed" });
    expect(retried.status, JSON.stringify(retried.body)).toBe(201);
    expect(retried.body.pipelineRun).toMatchObject({
      retryOf: id,
      range: { ...MARCH, slice: "day" },
    });
    const again = await detail(retried.body.pipelineRun.id);
    const slicesOf = (path: string) =>
      again.modelRuns.filter((one) => one.path === path).map((one) => one.slice?.at ?? null);
    const tail = Array.from({ length: 22 }, (_, at) => at + 9);
    expect(slicesOf("bf/daily")).toEqual(tail);
    expect(slicesOf("bf/doubled")).toEqual(tail);
    expect(slicesOf("bf/all")).toEqual([null]);
    // The first slice retried waits for nothing of its own: the ones before it succeeded.
    expect(again.modelRuns[0].after).toEqual([]);
    await drain();
    expect((await detail(retried.body.pipelineRun.id)).pipelineRun.status).toBe("succeeded");
    const fixed = new Map((await rowsOf("bf/daily", "day")).map((one) => [one.day, one.total]));
    expect(fixed.get(day(10))).toBe(7);
    expect((await rowsOf("bf/all", "total"))[0].total).toBe(31 + 4 + 6);
    expect((await rowsOf("bf/doubled", "day")).find((one) => one.day === day(10)).doubled).toBe(14);

    // One slice of one model, and the same slice of what reads it.
    const one = await alice.post(`${ws()}/pipeline-runs/${id}/retry`, {
      model: "bf/daily",
      slice: 3,
      downstream: true,
    });
    expect(one.status, JSON.stringify(one.body)).toBe(201);
    const single = await detail(one.body.pipelineRun.id);
    // In the graph's order; the model run whole runs again for any slice of what it reads.
    expect(single.modelRuns.map((each) => [each.path, each.slice?.at ?? null])).toEqual([
      ["bf/daily", 3],
      ["bf/all", null],
      ["bf/doubled", 3],
    ]);
    await drain();
  });

  test("a slice past the most rows fails in words, as any run would", async () => {
    const limits = t.kernel.config.limits;
    const most = limits.modelRowsMost;
    limits.modelRowsMost = 1;
    try {
      const extra = await alice.post(`${ws()}/rows/events`, {
        rows: [{ ref: "m2b", amount: 1, day: day(2), happened: `${day(2)}T13:00:00Z`, note: "bf" }],
      });
      expect(extra.status).toBe(201);
      const started = await alice.post(`${ws()}/models/run`, {
        model: "bf/stamped",
        range: { from: day(1), to: day(3) },
      });
      expect(started.status, JSON.stringify(started.body)).toBe(201);
      await drain();
      const ran = await detail(started.body.pipelineRun.id);
      expect(ran.modelRuns.map((one) => one.status)).toEqual(["succeeded", "failed", "blocked"]);
      expect(ran.modelRuns[0].window).toMatchObject({
        by: "happened",
        from: "2026-03-01 00:00:00+00",
        to: "2026-03-02 00:00:00+00",
      });
      expect(ran.modelRuns[1].error).toEqual({
        code: "too_many_rows",
        message:
          "Its slice, 2026-03-02, gives more than 1 rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written. Backfill by a shorter slice.",
      });
    } finally {
      limits.modelRowsMost = most;
    }
  });
});

describe("cancel", () => {
  test("cancels the slices that wait, and the run ends canceled", async () => {
    const started = await alice.post(`${ws()}/models/run`, {
      model: "bf/stamped",
      range: MARCH,
      slice: "week",
    });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const id = started.body.pipelineRun.id;
    expect((await detail(id)).modelRuns).toHaveLength(6);
    // The first slice runs; then the run is canceled.
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
    const cancelled = await alice.post(`${ws()}/pipeline-runs/${id}/cancel`);
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    await drain();
    const ended = await detail(id);
    expect(ended.pipelineRun.status).toBe("cancelled");
    expect(ended.modelRuns[0].status).toBe("succeeded");
    expect(ended.modelRuns.slice(1).every((one) => one.status === "cancelled")).toBe(true);
    expect(ended.modelRuns[1].slice).toEqual({ at: 1, from: "2026-03-02", to: "2026-03-08" });
  });
});

describe("a year by day", () => {
  test("starts 366 slices, and is moved on quickly enough; one more is refused", async () => {
    const refused = await alice.post(`${ws()}/models/run`, {
      model: "bf/stamped",
      range: { from: "2028-01-01", to: "2029-01-01" },
    });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toContain("is 367 slices, more than the 366");

    const began = performance.now();
    const started = await alice.post(`${ws()}/models/run`, {
      model: "bf/daily",
      range: { from: "2028-01-01", to: "2028-12-31" },
      downstream: true,
    });
    const startMs = performance.now() - began;
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const id = started.body.pipelineRun.id;
    const at = performance.now();
    await advancePipelineRun(t.kernel, id);
    const advanceMs = performance.now() - at;
    const ran = await detail(id);
    expect(ran.modelRuns).toHaveLength(366 * 2 + 1);
    // Measured for decision 0019's note: the advance reads every model run of the pipeline run.
    console.info(
      `366-slice backfill, 733 model runs: start ${startMs.toFixed(0)} ms, advance ${advanceMs.toFixed(0)} ms`,
    );
    expect(advanceMs).toBeLessThan(5000);
    // A cancel ends all of them at once.
    const cancelled = await alice.post(`${ws()}/pipeline-runs/${id}/cancel`);
    expect(cancelled.status).toBe(200);
    await drain();
    expect((await detail(id)).pipelineRun.status).toBe("cancelled");
  });
});
