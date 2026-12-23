import { sql } from "@volvel/db";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { cancelPipelineRun, runModelJobs, runModels, settleModelJobs } from "./kernel/pipelines.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A cancel of a pipeline run at each moment of a model's run (decision 0014 §3): the records are
 * true. A run that says Canceled wrote nothing, and one whose rows are there says Succeeded. Held at
 * each moment by a trigger that waits for a lock of the test's.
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
const EVENTS = manifest("table", "events", {
  columns: {
    ref: { type: "text" },
    amount: { type: "integer" },
    happened: { type: "timestamp" },
    day: { type: "date" },
    seq: { type: "integer" },
    note: { type: "text" },
  },
});

/** The models deployed so far: each deploy keeps them, and changes or adds the ones it is given. */
const models = new Map<string, BundleManifest>();

async function deployed(given: BundleManifest[]) {
  const before = new Map(models);
  for (const one of given) models.set(one.path, one);
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [EVENTS, ...models.values()],
    code: "",
  };
  const stored = await alice.post(`${ws()}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned),
  });
  // What the one check refuses is refused as the bundle is stored; the rest as it is deployed.
  const answer =
    stored.status === 201
      ? await alice.post(`${ws()}/deployments`, { bundleId: stored.body.id })
      : stored;
  // A refused deploy leaves the models as they were.
  if (answer.status !== 201) {
    models.clear();
    for (const [path, one] of before) models.set(path, one);
  }
  return answer;
}

async function deploy(given: BundleManifest[]) {
  const answer = await deployed(given);
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
}

async function insert(rows: Record<string, unknown>[]) {
  const made = await alice.post(`${ws()}/rows/events`, { rows });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.items as Any[];
}

/** Rows of a table as a person reads them, ordered by a column. */
async function rowsOf(path: string, order: string): Promise<Any[]> {
  const page = await alice.get(`${ws()}/rows/${path}?limit=1000`);
  expect(page.status, JSON.stringify(page.body)).toBe(200);
  return (page.body.items as Any[]).sort((a, b) =>
    String(a[order]).localeCompare(String(b[order])),
  );
}

/** Runs the `models` step until nothing is queued or running, as the background loop would. */
async function drain() {
  for (let i = 0; i < 50; i += 1) {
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
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "dev",
      name: "Dev",
      type: "dev",
      triggersPaused: false,
    })
  ).body.id;
  await deploy([]);
});

afterAll(async () => {
  await t?.stop();
});

/** The lock the held moment waits for. */
const HOLD = 20261222;
/** The moments a run is held at: the table whose write is held, and which write of it. */
const MOMENTS = {
  /** The connection is being recorded: a cancel finds none to stop. */
  start: {
    on: "model_run",
    when: "before update on model_run for each row when (old.backend_pid is null and new.backend_pid is not null)",
  },
  /** After the last statement, before the last check: the connection is idle, so stopping it does nothing. */
  check: {
    on: "model_run",
    when: "before update on model_run for each row when (old.backend_pid is not null and new.backend_pid is null and new.status = 'running')",
  },
  /** In the commit itself, past the last check. */
  commit: {
    on: "data_model_write",
    when: "after insert on data_model_write deferrable initially deferred for each row",
  },
} as const;
type Moment = keyof typeof MOMENTS;

const storeOf = (moment: Moment) =>
  MOMENTS[moment].on === "model_run"
    ? Promise.resolve(t.db)
    : t.kernel.data.forTenant(tenant).then((store) => store.owner);

/** Runs a model held at a moment, does something there, and lets it go on to its end. */
async function heldAt(moment: Moment, path: string, there: (id: string) => Promise<void>) {
  const db = (await storeOf(moment)) as typeof t.db;
  await sql`create or replace function public.vx_test_hold() returns trigger language plpgsql as $hold$
    begin
      perform pg_catalog.pg_advisory_xact_lock_shared(${sql.lit(HOLD)});
      return new;
    end $hold$`.execute(db);
  const { on, when } = MOMENTS[moment];
  await sql`create ${sql.raw(moment === "commit" ? "constraint " : "")}trigger vx_test_hold ${sql.raw(when)} execute function public.vx_test_hold()`.execute(
    db,
  );
  const gate = await db.startTransaction().execute();
  let id = "";
  try {
    await sql`select pg_advisory_xact_lock(${sql.lit(HOLD)})`.execute(gate);
    ({ id } = await runModels(t.kernel, {
      workspaceId: dev,
      models: [path],
      trigger: { type: "manual" },
      startedBy: { type: "user", id: null },
      from: "api",
    }));
    await runModelJobs(t.kernel);
    await expect
      .poll(
        async () =>
          (
            await sql`select 1 from pg_locks where locktype = 'advisory' and not granted
              and objid = ${sql.lit(HOLD)} and database = (select oid from pg_database where datname = current_database())`.execute(
              gate,
            )
          ).rows.length,
        { timeout: 10_000 },
      )
      .toBe(1);
    await there(id);
  } finally {
    await gate.commit().execute();
  }
  await drain();
  await sql`drop trigger vx_test_hold on ${sql.table(on)}`.execute(db);
  const run = await t.db
    .selectFrom("model_run")
    .select(["status", "error", "rows_inserted"])
    .where("pipeline_run_id", "=", id)
    .executeTakeFirstOrThrow();
  const answer = await alice.get(`${ws()}/pipeline-runs/${id}`);
  return {
    run,
    pipeline: answer.body.pipelineRun as Any,
    rows: (await rowsOf(path, "ref")).length,
  };
}

let made = 0;
/** A model of one row that has not run. */
async function model() {
  made += 1;
  const note = `n${made}`;
  await insert([{ ref: "r", note }]);
  await deploy([
    manifest("model", `held/${note}`, { sql: `select ref from events where note = '${note}'` }),
  ]);
  return `held/${note}`;
}

afterEach(async () => {
  // A failed test leaves no trigger behind for the next.
  for (const moment of Object.keys(MOMENTS) as Moment[]) {
    await sql`drop trigger if exists vx_test_hold on ${sql.table(MOMENTS[moment].on)}`.execute(
      await storeOf(moment),
    );
  }
});

describe("a cancel", () => {
  test.each(["start", "check"] as const)(
    "at the moment `%s` stops the run, and nothing is written",
    async (moment) => {
      const { run, pipeline, rows } = await heldAt(moment, await model(), async (id) => {
        expect(await cancelPipelineRun(t.kernel, id)).toBe(true);
      });
      expect(run.status).toBe("cancelled");
      expect(run.rows_inserted).toBeNull();
      expect(pipeline.status).toBe("cancelled");
      expect(rows).toBe(0);
    },
  );

  test("during the commit stops nothing: the run succeeded, and says why it is not canceled", async () => {
    const { run, pipeline, rows } = await heldAt("commit", await model(), async (id) => {
      expect(await cancelPipelineRun(t.kernel, id)).toBe(true);
    });
    expect(run.status).toBe("succeeded");
    expect(rows).toBe(1);
    expect(pipeline.status).toBe("succeeded");
    expect(pipeline.error).toMatch(/^The cancel came too late/);
  });

  test("a commit that Postgres itself cancels wrote nothing, and the run says canceled", async () => {
    const { run, rows } = await heldAt("commit", await model(), async () => {
      await onHeld("pg_cancel_backend");
    });
    expect(run.status).toBe("cancelled");
    expect(rows).toBe(0);
  });
});

/** Does something to the connection that is held in its commit. */
async function onHeld(what: "pg_cancel_backend" | "pg_terminate_backend") {
  const { owner } = await t.kernel.data.forTenant(tenant);
  await sql`select ${sql.raw(what)}(pid) from pg_stat_activity
    where application_name = 'volvel-models' and datname = current_database()
      and wait_event_type = 'Lock'`.execute(owner);
}

describe("a connection lost during the commit", () => {
  test("whose write was not kept: the run failed, and nothing was written", async () => {
    const { run, rows } = await heldAt("commit", await model(), async () => {
      await onHeld("pg_terminate_backend");
    });
    expect(run).toMatchObject({ status: "failed", error: { code: "interrupted" } });
    expect(rows).toBe(0);
  });

  test("whose write was kept: the run succeeded, as its database says", async () => {
    const { models } = await t.kernel.data.forTenant(tenant);
    const begin = models.transaction;
    // The commit is done, and its answer is lost on the way.
    models.transaction = (() => ({
      execute: async (work: Any) => {
        await begin.call(models).execute(work);
        throw new Error("Connection terminated unexpectedly");
      },
    })) as Any;
    const path = await model();
    let id: string;
    try {
      ({ id } = await runModels(t.kernel, {
        workspaceId: dev,
        models: [path],
        trigger: { type: "manual" },
        startedBy: { type: "user", id: null },
        from: "api",
      }));
      await drain();
    } finally {
      models.transaction = begin;
    }
    const run = await t.db
      .selectFrom("model_run")
      .select(["status", "error"])
      .where("pipeline_run_id", "=", id)
      .executeTakeFirstOrThrow();
    expect(run).toMatchObject({ status: "succeeded", error: { code: "record_lost" } });
    expect(await rowsOf(path, "ref")).toHaveLength(1);
  });
});
