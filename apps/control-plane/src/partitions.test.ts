import { setTimeout as sleep } from "node:timers/promises";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Partitions of a derived table (#525, decision 0021): a slice of the one table, a day, a week or
 * a month of its `incremental.by`. A run's window is widened to whole partitions, a backfill's
 * slices are its partitions, and each partition's last run is recorded in `model_partition`, read
 * by `GET …/models/<path>/partitions`. `keep` deletes the rows before the oldest partition kept.
 */

const PASSWORD = "a-good-long-password";
const PASSPHRASE = "correct horse battery staple";
let t: TestApp;
let b: TestApp;
let alice: Client;
let tenant: string;
let dev: string;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const ws = (workspace = dev) => `/tenants/${tenant}/workspaces/${workspace}`;

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});

const EVENTS = manifest("table", "events", {
  columns: {
    ref: { type: "text" },
    amount: { type: "integer" },
    day: { type: "date" },
    happened: { type: "timestamp" },
    seq: { type: "integer" },
    note: { type: "text" },
  },
});
// Daily totals, partitioned by month: a run rewrites whole months.
const MONTHLY = manifest("model", "pt/monthly", {
  sql: "select day, sum(amount) as total, count(*) as n from events where note = 'pt' group by day",
  incremental: { by: "day", lookback: "2 days" },
  partition: "month",
  tests: [{ type: "not_null", column: "total" }],
});
// Rows by a timestamp, merged, partitioned by week.
const WEEKLY = manifest("model", "pt/weekly", {
  sql: "select ref, happened, amount from events where note = 'pt'",
  writeMode: "merge",
  mergeKey: ["ref"],
  incremental: { by: "happened", lookback: "1 hour" },
  partition: "week",
});
// By day, keeping ten days.
const KEPT = manifest("model", "pt/kept", {
  sql: "select day, sum(amount) as total from events where note = 'kept' group by day",
  incremental: { by: "day" },
  partition: "day",
  keep: "10 days",
});

async function store(client: Client, workspace: string, manifests: BundleManifest[]) {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "",
  };
  const stored = await client.post(`${ws(workspace)}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  // 200 for a bundle stored before: the same manifests deployed again.
  expect([200, 201], JSON.stringify(stored.body)).toContain(stored.status);
  return stored.body.id as string;
}

async function deploy(manifests: BundleManifest[]) {
  const bundleId = await store(alice, dev, manifests);
  return alice.post(`${ws()}/deployments`, { bundleId });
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

async function run(body: Record<string, unknown>) {
  const started = await alice.post(`${ws()}/models/run`, body);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  return started.body.pipelineRun as Any;
}

async function detail(id: string) {
  const read = await alice.get(`${ws()}/pipeline-runs/${id}`);
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  return read.body as { pipelineRun: Any; modelRuns: Any[] };
}

async function partitions(path: string, query = "", client = alice, workspace = dev) {
  const read = await client.get(`${ws(workspace)}/models/${path}/partitions${query}`);
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  return read.body as Any;
}

/** Each partition's state and rows, by its first day. */
const cells = (read: Any) =>
  Object.fromEntries((read.partitions as Any[]).map((one) => [one.starts, [one.state, one.rows]]));

const day = (n: number, month = 3) =>
  `2026-${String(month).padStart(2, "0")}-${String(n).padStart(2, "0")}`;
/** A day `n` days before today, UTC. */
const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const Q1 = "?from=2026-01-01&to=2026-04-30";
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
  const deployed = await deploy([EVENTS, MONTHLY, WEEKLY, KEPT]);
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  // A row a day from 15 February to 31 March, and four days around what `pt/kept` keeps.
  const rows = [
    ...Array.from({ length: 14 }, (_, at) => day(at + 15, 2)),
    ...Array.from({ length: 31 }, (_, at) => day(at + 1)),
  ].map((one, at) => ({
    ref: `r${one}`,
    amount: 1,
    day: one,
    happened: `${one}T12:00:00Z`,
    seq: at,
    note: "pt",
  }));
  const kept = [20, 12, 5, 0].map((n) => ({
    ref: `k${n}`,
    amount: 1,
    day: ago(n),
    happened: `${ago(n)}T12:00:00Z`,
    seq: 1000 + n,
    note: "kept",
  }));
  const made = await alice.post(`${ws()}/rows/events`, { rows: [...rows, ...kept] });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  rowIds = new Map((made.body.items as Any[]).map((one) => [one.ref, one.id]));
});

afterAll(async () => {
  await t?.stop();
  await b?.stop();
});

describe("what a partitioned model may be", () => {
  test("a deploy refuses a partition on a column that is not a date or a timestamp", async () => {
    const refused = await deploy([
      EVENTS,
      MONTHLY,
      WEEKLY,
      KEPT,
      manifest("model", "pt/numbered", {
        sql: "select ref, seq from events where note = 'pt'",
        writeMode: "merge",
        mergeKey: ["ref"],
        incremental: { by: "seq", lookback: 10 },
        partition: "day",
      }),
    ]);
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(JSON.stringify(refused.body)).toContain("a partition is a range of days");
  });

  test("a model that is not partitioned has no partitions to read", async () => {
    const answer = await alice.get(`${ws()}/models/pt/nothing/partitions`);
    expect(answer.status).toBe(404);
    const wrong = await alice.get(`${ws()}/models/pt/monthly/partitions?from=2026-02-30`);
    expect(wrong.status).toBe(400);
    const long = await alice.get(`${ws()}/models/pt/kept/partitions?from=2025-01-01&to=2026-12-31`);
    expect(long.status).toBe(400);
    expect(long.body.detail).toContain("more than 366 partitions");
  });

  test("a derived table's detail says its grain and what it keeps, for its Partitions tab (#529)", async () => {
    const kept = await alice.get(`${ws()}/tables/pt/kept`);
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect(kept.body.model).toMatchObject({ partition: "day", keep: "10 days" });
    const monthly = await alice.get(`${ws()}/tables/pt/monthly`);
    expect(monthly.body.model.partition).toBe("month");
    expect(monthly.body.model).not.toHaveProperty("keep");
  });
});

describe("runs by partition", () => {
  test("a first run reads every row and records each month it wrote", async () => {
    const before = await partitions("pt/monthly", Q1);
    expect(before.grain).toBe("month");
    expect(cells(before)).toEqual({
      "2026-04-01": ["never_run", null],
      "2026-03-01": ["never_run", null],
      "2026-02-01": ["never_run", null],
      "2026-01-01": ["never_run", null],
    });
    const started = await run({ model: "pt/monthly" });
    await drain();
    const after = await partitions("pt/monthly", Q1);
    expect(after.from).toBe("2026-01-01");
    expect(after.to).toBe("2026-04-30");
    expect(cells(after)).toEqual({
      "2026-04-01": ["never_run", null],
      "2026-03-01": ["succeeded", 31],
      "2026-02-01": ["succeeded", 14],
      "2026-01-01": ["never_run", null],
    });
    const march = (after.partitions as Any[]).find((one) => one.starts === "2026-03-01");
    expect(march).toMatchObject({ last: "2026-03-31", pipelineRunId: started.id });
    expect(march.succeededAt).toBeTruthy();
  });

  test("an ordinary run's window starts at the start of its month, so the month is rewritten whole", async () => {
    const before = await partitions("pt/monthly", Q1);
    const february = (before.partitions as Any[]).find((one) => one.starts === "2026-02-01");
    const started = await run({ model: "pt/monthly" });
    await drain();
    const [ran] = (await detail(started.id)).modelRuns;
    // The highest day, the 31st, less 2 days is the 29th: its month starts on the 1st.
    expect(ran.window).toMatchObject({ by: "day", from: "2026-03-01" });
    // Its grain and lookback, kept on the run, so its page names the months it rewrote (#625).
    expect(ran.reads).toEqual({ key: [], by: "day", lookback: "2 days", partition: "month" });
    expect(ran.rows).toMatchObject({ given: 31, inserted: 31, deleted: 31 });
    const after = await partitions("pt/monthly", Q1);
    const march = (after.partitions as Any[]).find((one) => one.starts === "2026-03-01");
    expect(march).toMatchObject({ state: "succeeded", rows: 31, modelRunId: ran.id });
    // February was not touched.
    expect((after.partitions as Any[]).find((one) => one.starts === "2026-02-01")).toEqual(
      february,
    );
  });

  test("a week by a timestamp, merged", async () => {
    await run({ model: "pt/weekly" });
    await drain();
    const read = await partitions("pt/weekly", "?from=2026-02-09&to=2026-03-08");
    expect(read.grain).toBe("week");
    // Weeks start on Monday: 15 February 2026 is a Sunday, in the week of the 9th.
    expect(cells(read)).toEqual({
      "2026-03-02": ["succeeded", 7],
      "2026-02-23": ["succeeded", 7],
      "2026-02-16": ["succeeded", 7],
      "2026-02-09": ["succeeded", 1],
    });
  });
});

describe("backfills by partition", () => {
  test("refuses another slice than the grain, and widens the range to whole partitions", async () => {
    const refused = await alice.post(`${ws()}/models/run`, {
      model: "pt/monthly",
      range: { from: "2026-02-20", to: "2026-03-05" },
      slice: "week",
    });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toContain(
      '"pt/monthly" is partitioned by month, so it is backfilled a month at a time',
    );

    const started = await run({
      model: "pt/monthly",
      range: { from: "2026-02-20", to: "2026-03-05" },
    });
    expect(started.range).toEqual({ from: "2026-02-01", to: "2026-03-31", slice: "month" });
    const runs = (await detail(started.id)).modelRuns;
    expect(runs.map((one) => one.slice)).toEqual([
      { at: 0, from: "2026-02-01", to: "2026-02-28" },
      { at: 1, from: "2026-03-01", to: "2026-03-31" },
    ]);
    // Before they run, the grid says they wait.
    const waiting = await partitions("pt/monthly", Q1);
    expect(cells(waiting)["2026-02-01"]?.[0]).toBe("waiting");
    expect(cells(waiting)["2026-03-01"]?.[0]).toBe("waiting");
    await drain();
    const after = await partitions("pt/monthly", Q1);
    expect(cells(after)).toMatchObject({
      "2026-03-01": ["succeeded", 31],
      "2026-02-01": ["succeeded", 14],
    });
    const march = (after.partitions as Any[]).find((one) => one.starts === "2026-03-01");
    expect(march.modelRunId).toBe(runs[1].id);
  });

  test("a partition whose tests fail keeps its rows and when it last succeeded", async () => {
    const before = await partitions("pt/monthly", Q1);
    const was = (before.partitions as Any[]).find((one) => one.starts === "2026-03-01");
    await alice.patch(`${ws()}/row/${rowIds.get(`r${day(10)}`)}/events`, { amount: null });
    const started = await run({
      model: "pt/monthly",
      range: { from: "2026-03-10", to: "2026-03-10" },
    });
    await drain();
    expect((await detail(started.id)).pipelineRun.status).toBe("failed");
    const after = await partitions("pt/monthly", Q1);
    const march = (after.partitions as Any[]).find((one) => one.starts === "2026-03-01");
    expect(march).toMatchObject({
      state: "tests_failed",
      rows: 31,
      succeededAt: was.succeededAt,
      pipelineRunId: started.id,
    });
    await alice.patch(`${ws()}/row/${rowIds.get(`r${day(10)}`)}/events`, { amount: 1 });
  });

  test("a partition over MODEL_ROWS_MOST fails, suggesting a smaller grain", async () => {
    const limits = t.kernel.config.limits;
    const most = limits.modelRowsMost;
    limits.modelRowsMost = 20;
    try {
      const started = await run({
        model: "pt/monthly",
        range: { from: "2026-03-01", to: "2026-03-31" },
      });
      await drain();
      const [ran] = (await detail(started.id)).modelRuns;
      expect(ran.status).toBe("failed");
      expect(ran.error.message).toBe(
        "Its partition, March 2026, gives more than 20 rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written. Partition the model by week or day, so that each run writes fewer rows.",
      );
      const after = await partitions("pt/monthly", Q1);
      expect(cells(after)["2026-03-01"]).toEqual(["failed", 31]);
    } finally {
      limits.modelRowsMost = most;
    }
    await run({ model: "pt/monthly", range: { from: "2026-03-01", to: "2026-03-31" } });
    await drain();
  });
});

describe("keep", () => {
  test("each run deletes the rows before the oldest day kept, and their records", async () => {
    const started = await run({ model: "pt/kept" });
    await drain();
    const [ran] = (await detail(started.id)).modelRuns;
    expect(ran.status).toBe("succeeded");
    // Four days given; the two before ten days ago deleted.
    expect(ran.rows).toMatchObject({ given: 4, inserted: 4, deleted: 2 });
    const read = await partitions("pt/kept", `?from=${ago(25)}&to=${ago(0)}`);
    expect(read.keep).toBe("10 days");
    expect(read.firstKept).toBe(ago(10));
    const states = cells(read);
    expect(states[ago(20)]).toEqual(["never_run", null]);
    expect(states[ago(12)]).toEqual(["never_run", null]);
    expect(states[ago(5)]).toEqual(["succeeded", 1]);
    expect(states[ago(0)]).toEqual(["succeeded", 1]);
    const records = await t.db
      .selectFrom("model_partition")
      .select("starts")
      .where("workspace_id", "=", dev)
      .where("starts", "<", ago(10))
      .where("grain", "=", "day")
      .execute();
    expect(records).toEqual([]);
  });

  test("a backfill before what is kept is refused, naming the first day kept", async () => {
    const refused = await alice.post(`${ws()}/models/run`, {
      model: "pt/kept",
      range: { from: ago(15), to: ago(1) },
    });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toContain(`its first day kept is ${ago(10)}`);
  });
});

describe("the deploy review, and a change of grain", () => {
  test("says what a new grain does to the records, and what a shorter keep deletes", async () => {
    const preview = await alice.get(
      `${ws()}/deployment-preview?bundleId=${await store(alice, dev, [
        EVENTS,
        { ...MONTHLY, body: { ...MONTHLY.body, partition: "week", keep: "1 days" } },
        WEEKLY,
        KEPT,
      ])}`,
    );
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const said = (preview.body.summary.models as Any[]).find((one) => one.path === "pt/monthly");
    expect(said.changed).toEqual(["partitions", "partitions it keeps"]);
    expect(said.table.join(" ")).toContain(
      "It is partitioned by week in place of month: each run rewrites whole weeks",
    );
    expect(said.table.join(" ")).toContain("The records of its partitions start again");
    expect(said.warnings.join(" ")).toContain(
      "`pt/monthly` keeps 1 days: its next run deletes the rows before",
    );
    expect(said.warnings.join(" ")).toContain("about 45 rows");
  });

  test("a deploy with another grain removes the records, and changes no row", async () => {
    const deployed = await deploy([
      EVENTS,
      { ...MONTHLY, body: { ...MONTHLY.body, partition: "week" } },
      WEEKLY,
      KEPT,
    ]);
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    const read = await partitions("pt/monthly", "?from=2026-03-02&to=2026-03-15");
    expect(read.grain).toBe("week");
    expect(cells(read)).toEqual({
      "2026-03-09": ["built_no_record", 7],
      "2026-03-02": ["built_no_record", 7],
    });
    // Back to months, for what follows: the records of weeks go in turn.
    const back = await deploy([EVENTS, MONTHLY, WEEKLY, KEPT]);
    expect(back.status, JSON.stringify(back.body)).toBe(201);
    await run({ model: "pt/monthly", range: { from: "2026-02-01", to: "2026-03-31" } });
    await drain();
  });
});

describe("copies", () => {
  test("a clone with data has the rows and no records: built, with no record", async () => {
    const asked = await alice.post(`${ws()}/clones`, {
      slug: "copy",
      name: "Copy",
      withData: true,
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    let now: Any = asked;
    for (let i = 0; i < 200; i++) {
      now = await alice.get(`/tenants/${tenant}/workspace-clones/${asked.body.id}`);
      if (now.body.status !== "running" && now.body.status !== "queued") break;
      await sleep(50);
    }
    expect(now.body.status, JSON.stringify(now.body)).toBe("succeeded");
    const read = await partitions("pt/monthly", Q1, alice, now.body.workspaceId);
    expect(cells(read)).toEqual({
      "2026-04-01": ["never_run", null],
      "2026-03-01": ["built_no_record", 31],
      "2026-02-01": ["built_no_record", 14],
      "2026-01-01": ["never_run", null],
    });
  });

  test("an export carries the records with run history, and without it they are built, with no record", async () => {
    // An instance holds a tenant once: each import goes to an instance of its own.
    const imported = async (history: boolean, slug: string) => {
      await b?.stop();
      b = await startTestApp();
      const exported = await alice.post(`/tenants/${tenant}/exports`, {
        passphrase: PASSPHRASE,
        history,
      });
      expect(exported.status).toBe(200);
      const answer = await b.admin.upload(
        `/instance/tenant-imports?slug=${slug}`,
        exported.bytes,
        "application/x-tar",
        { "x-export-passphrase": PASSPHRASE },
      );
      expect(answer.status, JSON.stringify(answer.body)).toBe(201);
      const back = answer.body.tenant.id as string;
      const workspace = (
        await b.db
          .selectFrom("workspace")
          .select("id")
          .where("tenant_id", "=", back)
          .where("slug", "=", "dev")
          .executeTakeFirstOrThrow()
      ).id;
      const role = await b.db
        .selectFrom("role")
        .select("id")
        .where("name", "=", "tenant_admin")
        .where("builtin", "=", true)
        .executeTakeFirstOrThrow();
      await b.admin.post(`/tenants/${back}/access-grants`, { reason: "Read", roleId: role.id });
      const read = await b.admin.get(
        `/tenants/${back}/workspaces/${workspace}/models/pt/monthly/partitions${Q1}`,
      );
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      return cells(read.body);
    };
    expect(await imported(false, "without-history")).toMatchObject({
      "2026-03-01": ["built_no_record", 31],
      "2026-02-01": ["built_no_record", 14],
    });
    expect(await imported(true, "with-history")).toMatchObject({
      "2026-03-01": ["succeeded", 31],
      "2026-02-01": ["succeeded", 14],
    });
    // Two instances started, one after the other.
  }, 60_000);
});
