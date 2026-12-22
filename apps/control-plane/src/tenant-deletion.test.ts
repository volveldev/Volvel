import { setTimeout as sleep } from "node:timers/promises";
import { sql } from "@volvel/db";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import type { Trx } from "./kernel/audit.js";
import { workspaceSchema } from "./kernel/data/apply.js";
import { bucketOf, Figures } from "./kernel/figures.js";
import { deletingOnce } from "./kernel/tenancy/remove.js";
import { startTestApp, type TestApp } from "./testing.js";

/**
 * A tenant's deletion meeting the tenant's own work (#786). The deletion is one transaction that
 * holds the tenant's row, and what it deletes, for as long as it takes. A write that held some of
 * those rows and then waited for the tenant's row deadlocked with it, and the deletion answered
 * 500. Here each kind of meeting is made to happen, in the order that deadlocked.
 */
let t: TestApp;

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const unsigned = {
  formatVersion: 1 as const,
  sdkVersion: "0.2.0",
  core: { min: "0.0.0", below: "99.0.0" },
  manifests: [
    manifest("table", "items", { columns: { name: { type: "text" } } }),
    manifest("script", "greet", {
      entry: "greet",
      input: { type: "object" },
      output: { type: "object" },
      timeoutSeconds: 30,
      retries: { limit: 0, delaySeconds: 0, backoff: false },
      uses: { connections: [], secrets: [], variables: [], tables: ["items"] },
    }),
  ],
  code: "export const greet = { execute: async () => ({}) };",
};
const bundle: Bundle = { ...unsigned, digest: bundleDigest(unsigned) };

/** A tenant with a workspace, a table with a row, and a script; the operator holds a grant in it. */
async function place(slug: string) {
  const tenant = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  await t.admin.post(`/tenants/${tenant}/access-grants`, { reason: "Setup", roleId: role.id });
  const workspace = (
    await t.admin.post(`/tenants/${tenant}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "dev",
    })
  ).body.id as string;
  const base = `/tenants/${tenant}/workspaces/${workspace}`;
  const uploaded = await t.admin.post(`${base}/bundles`, bundle);
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  const deployed = await t.admin.post(`${base}/deployments`, { bundleId: uploaded.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  expect((await t.admin.post(`${base}/rows/items`, { name: "one" })).status).toBe(201);
  const table = await t.db
    .selectFrom("data_table")
    .select("physical_name")
    .where("workspace_id", "=", workspace)
    .where("name", "=", "items")
    .executeTakeFirstOrThrow();
  return {
    slug,
    tenant,
    workspace,
    table: `"${workspaceSchema(workspace)}"."${table.physical_name}"`,
    startRun: () => t.admin.post(`${base}/runs`, { script: "greet", input: {} }),
    delete: () => t.admin.post(`/tenants/${tenant}/deletion`, { confirm: slug }),
  };
}

/**
 * Opens a transaction of its own, as another request or the instance's background work would,
 * and keeps it open until `end` is called.
 */
function hold() {
  let end: () => void = () => {};
  const ended = new Promise<void>((done) => {
    end = done;
  });
  let ready: (trx: Trx) => void = () => {};
  const opened = new Promise<Trx>((done) => {
    ready = done;
  });
  const finished = t.db.transaction().execute(async (trx) => {
    ready(trx);
    await ended;
  });
  // A test that fails lets it go too: the instance does not stop while it is open.
  onTestFinished(async () => {
    end();
    await finished.catch(() => {});
  });
  return {
    trx: opened,
    end: async () => {
      end();
      await finished;
    },
  };
}

/** Waits until a statement like `pattern` waits for a lock, as Postgres shows it. */
async function waiting(pattern: string) {
  for (let tries = 0; tries < 500; tries += 1) {
    const found = await sql<{ n: string }>`
      select count(*) as n from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock' and query ilike ${pattern}
    `.execute(t.db);
    if (Number(found.rows[0]?.n) > 0) return;
    await sleep(10);
  }
  throw new Error(`Nothing like ${pattern} waited for a lock.`);
}

/**
 * Stops the next deletion where it holds the tenant's row and has asked for none of its tables yet,
 * until `go` is called. It then waits for no lock, so nothing limits how long it holds the row.
 */
function stopDeletion() {
  const { data } = t.kernel;
  let go: () => void = () => {};
  const going = new Promise<void>((done) => {
    go = done;
  });
  let reached: () => void = () => {};
  const holding = new Promise<void>((done) => {
    reached = done;
  });
  const within = vi.spyOn(data, "within").mockImplementationOnce(async (...asked) => {
    reached();
    await going;
    return data.within(...asked);
  });
  onTestFinished(() => {
    go();
    within.mockRestore();
  });
  return { holding, go };
}

const tenantThere = async (id: string) =>
  (await t.db.selectFrom("tenant").select("id").where("id", "=", id).executeTakeFirst()) !==
  undefined;

beforeAll(async () => {
  t = await startTestApp();
}, 60_000);
afterAll(async () => {
  await t?.stop();
});

describe("a deletion that meets a write of the same tenant", () => {
  test("a write that holds the tenant's figures and waits for its row: the deletion gives way, then deletes, with no deadlock (the 500 of #786)", async () => {
    const one = await place("met-figures");
    // A figure written before, in the bucket the write adds to.
    const figures = new Figures(t.db);
    figures.add(one.tenant, null, "runs.started", 1);
    await figures.flush();

    // The figures write as it was: it adds to the tenant's figure (holding that row), then
    // inserts a new one, whose foreign key waits for the tenant's row the deletion holds.
    const write = hold();
    const trx = await write.trx;
    await sql`update figure set value = value + 1 where tenant_id = ${one.tenant}`.execute(trx);
    const deleted = one.delete();
    await waiting('delete from "figure"%');
    const inserted = sql`
      insert into figure (tenant_id, workspace_id, bucket, name, value)
      values (${one.tenant}, null, ${bucketOf(Date.now())}, 'runs.cancelled', 1)
    `.execute(trx);
    // The deletion gives up its locks before Postgres would call it a deadlock, so the write
    // goes on and commits.
    await inserted;
    await write.end();
    const answer = await deleted;
    expect(answer.status, JSON.stringify(answer.body)).toBe(204);
    expect(await tenantThere(one.tenant)).toBe(false);
  });

  test("a write under way in one of its tables: tried once more, then refused with words to try again, and nothing is deleted", async () => {
    const one = await place("met-write");
    const other = await place("not-met");
    const write = hold();
    await sql`lock table ${sql.raw(one.table)} in row exclusive mode`.execute(await write.trx);

    const deletion = stopDeletion();
    const deleted = one.delete();
    await deletion.holding;
    // While the deletion holds this tenant, another tenant's work goes on: a run starts, and the
    // instance's figures are written, without waiting for it.
    const run = await other.startRun();
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    const figures = new Figures(t.db);
    figures.add(other.tenant, other.workspace, "runs.started", 1);
    figures.add(one.tenant, one.workspace, "runs.started", 1);
    await figures.flush();
    const written = await t.db
      .selectFrom("figure")
      .select("tenant_id")
      .where("tenant_id", "in", [one.tenant, other.tenant])
      .execute();
    expect([...new Set(written.map((row) => row.tenant_id))]).toEqual([other.tenant]);

    // It goes on to the table the write holds, and gives way.
    deletion.go();
    const answer = await deleted;
    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(answer.body.detail).toBe(
      "Work in this tenant was still writing, so nothing was deleted. Try again in a minute.",
    );
    expect(await tenantThere(one.tenant)).toBe(true);
    const rows = await sql<{ n: string }>`select count(*) as n from ${sql.raw(one.table)}`.execute(
      t.db,
    );
    expect(rows.rows[0]?.n).toBe("1");
    // The figures of the tenant it held were kept, and are written now that it is let go.
    await figures.flush();
    expect(
      await t.db
        .selectFrom("figure")
        .select("value")
        .where("tenant_id", "=", one.tenant)
        .executeTakeFirst(),
    ).toEqual({ value: 1 });

    await write.end();
    expect((await one.delete()).status).toBe(204);
  });

  test("a run started while the deletion holds the tenant waits for it, and is refused once the tenant is gone", async () => {
    const one = await place("met-run");
    const deletion = stopDeletion();
    const deleted = one.delete();
    await deletion.holding;
    // The run's row refers to the tenant: its insert waits for the deletion.
    const started = one.startRun();
    await waiting('insert into "run"%');
    deletion.go();
    const [run, answer] = await Promise.all([started, deleted]);
    expect(answer.status, JSON.stringify(answer.body)).toBe(204);
    expect(run.status, JSON.stringify(run.body)).toBe(409);
    expect(await tenantThere(one.tenant)).toBe(false);
  });

  test("a run started while the deletion gives way to a write starts, and the deletion is refused", async () => {
    const one = await place("met-both");
    const write = hold();
    await sql`lock table ${sql.raw(one.table)} in row exclusive mode`.execute(await write.trx);
    const deleted = one.delete();
    await waiting("lock table%");
    // The write goes on until both have answered, so the deletion cannot end, whenever the run comes.
    const [run, answer] = await Promise.all([one.startRun(), deleted]);
    await write.end();
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    // It is refused for the run it found, or for the write when the run came after it looked.
    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(answer.body.detail).toMatch(
      /^(1 runs, 0 flow runs and 0 model runs are still|Work in this tenant was still writing)/,
    );
    expect(await tenantThere(one.tenant)).toBe(true);
  });
});

describe("a workspace's deletion, which takes its locks the same way", () => {
  test("a write under way in one of its tables: refused with words to try again, then deleted once it ends", async () => {
    const one = await place("met-workspace");
    const write = hold();
    await sql`lock table ${sql.raw(one.table)} in row exclusive mode`.execute(await write.trx);
    const answer = await t.admin.delete(
      `/tenants/${one.tenant}/workspaces/${one.workspace}?confirm=main`,
    );
    expect(answer.status, JSON.stringify(answer.body)).toBe(409);
    expect(answer.body.detail).toBe(
      "Work in this workspace was still writing, so nothing was deleted. Try again in a minute.",
    );
    await write.end();
    const again = await t.admin.delete(
      `/tenants/${one.tenant}/workspaces/${one.workspace}?confirm=main`,
    );
    expect(again.status, JSON.stringify(again.body)).toBe(204);
  });
});

describe("tried once more", () => {
  const met = (code: string) => Object.assign(new Error("met"), { code });

  test("a lock not had, a deadlock or a serialization failure is tried again once, then refused", async () => {
    let calls = 0;
    expect(
      await deletingOnce("tenant", async () => {
        calls += 1;
        if (calls === 1) throw met("40P01");
        return "done";
      }),
    ).toBe("done");
    calls = 0;
    await expect(
      deletingOnce("workspace", async () => {
        calls += 1;
        throw met(calls === 1 ? "55P03" : "40001");
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      message:
        "Work in this workspace was still writing, so nothing was deleted. Try again in a minute.",
    });
    expect(calls).toBe(2);
  });

  test("any other error is not tried again", async () => {
    let calls = 0;
    await expect(
      deletingOnce("tenant", async () => {
        calls += 1;
        throw met("23503");
      }),
    ).rejects.toMatchObject({ code: "23503" });
    expect(calls).toBe(1);
  });
});
