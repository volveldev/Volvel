import { randomUUID } from "node:crypto";
import { type Bundle, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { claimRun, failRun } from "./kernel/execution/runs.js";
import { createWorkerCredential, seeWorker } from "./kernel/execution/workers.js";
import {
  AVERAGE_WAIT_MS,
  FAILING_SHARE,
  type Facts,
  judge,
  MIN_ENDED,
  OLDEST_WAIT_SECONDS,
  WAIT_EVENTS,
} from "./kernel/health.js";
import { startTestApp, type TestApp } from "./testing.js";

/**
 * Health (#30): a tenant's state now and over the last quarter of an hour, with what to do; and
 * the instance as a whole, which `/readyz` does not say.
 */
let t: TestApp;

const unsigned = {
  formatVersion: 1 as const,
  sdkVersion: "0.2.0",
  core: { min: "0.0.0", below: "99.0.0" },
  manifests: [
    {
      kind: "script",
      schemaVersion: 1,
      path: "greet",
      ownership: "code" as const,
      body: {
        entry: "greet",
        input: { type: "object" },
        output: { type: "object" },
        timeoutSeconds: 30,
        retries: { limit: 0, delaySeconds: 0, backoff: false },
        uses: { connections: [], secrets: [], variables: [] },
      },
    },
  ],
  code: "export const greet = { execute: async () => ({}) };",
};
const bundle: Bundle = { ...unsigned, digest: bundleDigest(unsigned) };

async function place(slug: string) {
  const tenant = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: role.id,
  });
  const workspace = (
    await t.admin.post(`/tenants/${tenant}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "production",
    })
  ).body.id as string;
  const base = `/tenants/${tenant}/workspaces/${workspace}`;
  const uploaded = await t.admin.post(`${base}/bundles`, bundle);
  const deployed = await t.admin.post(`${base}/deployments`, { bundleId: uploaded.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  const credential = await createWorkerCredential(t.db, { tenantId: tenant, name: "w" });
  const scope = {
    credentialId: credential.row.id,
    tenantId: tenant,
    workspaceId: null,
    pool: null,
  };
  return {
    tenant,
    grant: grant.body.id as string,
    scope,
    async run() {
      const started = await t.admin.post(`${base}/runs`, { script: "greet", input: {} });
      expect(started.status, JSON.stringify(started.body)).toBe(201);
      return started.body.id as string;
    },
    async worker() {
      const id = randomUUID();
      await seeWorker(t.kernel, scope, id, "test");
      return id;
    },
  };
}

beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

describe("a tenant's health", () => {
  test("a due run with no worker is waiting, and says to start one; a worker taking it clears it", async () => {
    const a = await place("health-a");
    const quiet = (await t.admin.get(`/tenants/${a.tenant}/health`)).body;
    expect(quiet).toMatchObject({ status: "ok", reasons: [], now: { due: 0, running: 0 } });

    await a.run();
    await a.run();
    const waiting = await t.admin.get(`/tenants/${a.tenant}/health`);
    expect(waiting.status, JSON.stringify(waiting.body)).toBe(200);
    expect(waiting.body.status).toBe("waiting");
    expect(waiting.body.reasons[0]).toBe(
      "2 runs are due and no worker is connected to take them. Start a worker, or check the worker host.",
    );
    expect(waiting.body.now).toMatchObject({
      due: 2,
      dueWithoutWorker: 2,
      workers: { connected: 0, managedWorkersOn: false },
    });
    expect(waiting.body.now.oldestSeconds).toBeGreaterThanOrEqual(0);

    const worker = await a.worker();
    const served = (await t.admin.get(`/tenants/${a.tenant}/health`)).body;
    expect(served.status).toBe("ok");
    expect(served.now).toMatchObject({ due: 2, dueWithoutWorker: 0, workers: { connected: 1 } });
    await claimRun(t.kernel, a.scope, worker);
    expect((await t.admin.get(`/tenants/${a.tenant}/health`)).body.now).toMatchObject({
      due: 1,
      running: 1,
    });
  });

  test("runs that mostly fail are failing, with the share and the number said", async () => {
    const b = await place("health-b");
    const worker = await b.worker();
    for (let n = 0; n < MIN_ENDED; n += 1) {
      const id = await b.run();
      const claimed = await claimRun(t.kernel, b.scope, worker);
      expect(claimed?.run.id).toBe(id);
      await failRun(t.kernel, b.scope, id, claimed?.run.attempt ?? 1, { message: "It broke." });
    }
    const health = (await t.admin.get(`/tenants/${b.tenant}/health`)).body;
    expect(health.status).toBe("failing");
    expect(health.reasons[0]).toBe(
      `Every run that ended in the last 15 minutes failed (${MIN_ENDED} runs). Read the latest failed run's error.`,
    );
    expect(health.recent).toMatchObject({ ended: MIN_ENDED, failedShare: 1, minutes: 15 });
  });

  test("a tenant's admin reads its own health and not another tenant's; an operator needs a grant", async () => {
    const c = await place("health-c");
    const d = await place("health-d");
    await d.run();
    const made = await t.admin.post(`/tenants/${c.tenant}/members`, {
      email: "health-admin@c.example",
      name: "Admin",
      password: "a-long-password-1",
    });
    const role = await t.db
      .selectFrom("role")
      .select("id")
      .where("builtin", "=", true)
      .where("name", "=", "tenant_admin")
      .executeTakeFirstOrThrow();
    await t.admin.post(`/tenants/${c.tenant}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId: role.id,
    });
    await t.admin.delete(`/tenants/${c.tenant}/access-grants/${c.grant}`);
    await t.admin.delete(`/tenants/${d.tenant}/access-grants/${d.grant}`);
    expect([403, 404]).toContain((await t.admin.get(`/tenants/${c.tenant}/health`)).status);
    const admin = await t.signIn("health-admin@c.example", "a-long-password-1");
    expect((await admin.get(`/tenants/${c.tenant}/health`)).status).toBe(200);
    expect([403, 404]).toContain((await admin.get(`/tenants/${d.tenant}/health`)).status);
  });
});

describe("the instance's health", () => {
  test("is read by an operator with no grant, names the tenants that are not well, and is not /readyz", async () => {
    const e = await place("health-e");
    await e.run();
    await t.admin.delete(`/tenants/${e.tenant}/access-grants/${e.grant}`);
    const health = await t.admin.get("/instance/health");
    expect(health.status, JSON.stringify(health.body)).toBe(200);
    expect(health.body.database).toMatchObject({ ok: true, readOnly: false });
    expect(health.body.database.latencyMs).toBeGreaterThanOrEqual(0);
    expect(health.body.objectStore).toEqual({ ok: true });
    expect(health.body.migrations.level).toBeGreaterThan(0);
    expect(health.body.runs.due).toBeGreaterThanOrEqual(1);
    expect(health.body.status).not.toBe("ok");
    const listed = health.body.tenants.find((one: { slug: string }) => one.slug === "health-e");
    expect(listed).toMatchObject({ status: "waiting" });
    expect(listed.reasons[0]).toContain("no worker is connected");
    expect(health.body.reasons.join(" ")).toContain("not well");
    // Nobody signed in reads nothing.
    expect([401, 403]).toContain((await t.anonymous.get("/instance/health")).status);
  });
});

describe("the judgement", () => {
  const well: Facts = {
    due: 0,
    running: 0,
    oldestSeconds: null,
    unserved: 0,
    workers: 1,
    managedWorkers: 0,
    ended: 0,
    failedShare: null,
    averageWaitMs: null,
    waits: { slots: 0, share: 0, memory: 0, workspaceLimit: 0, noWorker: 0, busy: 0 },
    refused: 0,
  };

  test("says why runs waited once they did often enough, and not before", () => {
    expect(judge({ ...well, waits: { ...well.waits, slots: WAIT_EVENTS - 1 } }, false).status).toBe(
      "ok",
    );
    const full = judge({ ...well, waits: { ...well.waits, slots: 12 } }, false);
    expect(full).toEqual({
      status: "waiting",
      reasons: [
        "Runs waited for a free slot 12 times in the last 15 minutes: the machines are full.",
      ],
    });
    expect(judge({ ...well, averageWaitMs: AVERAGE_WAIT_MS }, false).status).toBe("waiting");
    expect(
      judge({ ...well, due: 1, oldestSeconds: OLDEST_WAIT_SECONDS }, false).reasons[0],
    ).toContain("oldest due run has waited");
  });

  test("calls half failing only when enough runs ended, and puts failing before waiting", () => {
    expect(judge({ ...well, ended: MIN_ENDED - 1, failedShare: 1 }, false).status).toBe("ok");
    const half = judge({ ...well, ended: 10, failedShare: FAILING_SHARE }, false);
    expect(half.status).toBe("failing");
    expect(half.reasons[0]).toContain("50 in 100 of the runs that ended");
    const both = judge(
      { ...well, ended: 10, failedShare: 1, waits: { ...well.waits, slots: 9 } },
      false,
    );
    expect(both.status).toBe("failing");
    expect(both.reasons).toHaveLength(2);
  });

  test("with managed workers a missing worker is only a reason once the wait is long", () => {
    const due = { ...well, workers: 0, due: 1, unserved: 1 };
    expect(judge({ ...due, oldestSeconds: 5 }, true).status).toBe("ok");
    const late = judge({ ...due, oldestSeconds: OLDEST_WAIT_SECONDS }, true);
    expect(late.status).toBe("waiting");
    expect(late.reasons[0]).toContain("no managed worker has started");
  });
});
