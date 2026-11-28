import { randomUUID } from "node:crypto";
import { type Bundle, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { claimRun, completeRun, failRun } from "./kernel/execution/runs.js";
import { createWorkerCredential, seeWorker } from "./kernel/execution/workers.js";
import { bucketOf, Figures, sampleWaiting } from "./kernel/figures.js";
import { readFigures } from "./kernel/figures-read.js";
import { startTestApp, type TestApp } from "./testing.js";

/**
 * Figures for each tenant (#30): counted as things happen, written every minute in five-minute
 * buckets, and read by the tenant (`figures:read`) or, for every tenant, by an operator.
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
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  const deployed = await t.admin.post(`${base}/deployments`, { bundleId: uploaded.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  const scripts = `/tenants/${tenant}/workspaces/${workspace}/runs`;
  const credential = await createWorkerCredential(t.db, { tenantId: tenant, name: "w" });
  const scope = {
    credentialId: credential.row.id,
    tenantId: tenant,
    workspaceId: null,
    pool: null,
  };
  return {
    tenant,
    workspace,
    grant: grant.body.id as string,
    scope,
    async run() {
      const started = await t.admin.post(scripts, { script: "greet", input: {} });
      expect(started.status, JSON.stringify(started.body)).toBe(201);
      return started.body.id as string;
    },
    async worker(machine?: { name: string; slots: number }) {
      const id = randomUUID();
      await seeWorker(t.kernel, scope, id, "test", machine);
      return id;
    },
  };
}

const hour = () => {
  const to = new Date(Date.now() + 10 * 60_000);
  return { from: new Date(to.getTime() - 3_600_000), to };
};

beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

describe("counting and writing", () => {
  test("added figures land in their five-minute bucket; sums add up and .max keeps the greatest, across writers", async () => {
    const a = await place("figures-a");
    const at = Date.UTC(2026, 10, 28, 12, 7, 30);
    const one = new Figures(t.db);
    const two = new Figures(t.db);
    one.add(a.tenant, a.workspace, "runs.started", 2, at);
    one.add(a.tenant, a.workspace, "runs.started", 1, at);
    one.add(a.tenant, a.workspace, "queue_wait.ms.max", 400, at);
    two.add(a.tenant, a.workspace, "runs.started", 4, at);
    two.add(a.tenant, a.workspace, "queue_wait.ms.max", 250, at);
    two.add(a.tenant, a.workspace, "queue_wait.ms.max", 900, at + 60_000);
    // A name nobody reads is not kept.
    one.add(a.tenant, a.workspace, "not.a.figure" as "runs.started", 1, at);
    await one.flush();
    await two.flush();
    const rows = await t.db
      .selectFrom("figure")
      .select(["bucket", "name", "value"])
      .where("tenant_id", "=", a.tenant)
      .orderBy("name")
      .execute();
    expect(rows).toEqual([
      { bucket: bucketOf(at), name: "queue_wait.ms.max", value: 900 },
      { bucket: bucketOf(at), name: "runs.started", value: 7 },
    ]);
    expect(bucketOf(at).toISOString()).toBe("2026-11-28T12:05:00.000Z");
  });

  test("what cannot be written is kept and written next time; a deleted tenant's is dropped", async () => {
    const figures = new Figures(t.db);
    const gone = randomUUID();
    const b = await place("figures-b");
    figures.add(gone, null, "requests.count", 3);
    figures.add(b.tenant, null, "requests.count", 2);
    await figures.flush();
    const kept = await t.db
      .selectFrom("figure")
      .select(["tenant_id", "value"])
      .where("name", "=", "requests.count")
      .where("tenant_id", "in", [gone, b.tenant])
      .execute();
    expect(kept).toEqual([{ tenant_id: b.tenant, value: 2 }]);
  });
});

describe("what a run counts", () => {
  test("a run taken and ended counts its start, its wait, its end and its time; a failure at its limit is told apart", async () => {
    const c = await place("figures-c");
    const worker = await c.worker();
    const first = await c.run();
    const claimed = await claimRun(t.kernel, c.scope, worker);
    expect(claimed?.run.id).toBe(first);
    await completeRun(t.kernel, c.scope, first, claimed?.run.attempt ?? 1, {}, 120);
    const second = await c.run();
    const next = await claimRun(t.kernel, c.scope, worker);
    await failRun(t.kernel, c.scope, second, next?.run.attempt ?? 1, {
      message: "The run took longer than its limit of 30 seconds.",
    });
    await t.kernel.figures.flush();
    const [row] = await readFigures(t.db, {
      tenantId: c.tenant,
      names: [
        "runs.started",
        "runs.succeeded",
        "runs.timed_out",
        "runs.failed",
        "runs.ended",
        "runs.failed_share",
        "queue_wait.count",
        "memory.count",
        "memory.mb.max",
      ],
      every: "all",
      ...hour(),
    });
    expect(row?.values).toMatchObject({
      "runs.started": 2,
      "runs.succeeded": 1,
      "runs.timed_out": 1,
      "runs.failed": 0,
      "runs.ended": 2,
      "runs.failed_share": 0.5,
      "queue_wait.count": 2,
      "memory.count": 1,
      "memory.mb.max": 120,
    });
  });

  test("a worker turned away while a run is due counts the reason; with nothing due nothing is counted", async () => {
    const d = await place("figures-d");
    // A machine of one slot, held by another tenant's run: this tenant's worker finds it full.
    const e = await place("figures-e");
    const machine = { name: `m-${randomUUID()}`, slots: 1 };
    const eWorker = await e.worker(machine);
    await e.run();
    expect(await claimRun(t.kernel, e.scope, eWorker, undefined, machine)).not.toBeNull();
    const dWorker = await d.worker(machine);
    // Nothing due: turned away, nothing counted.
    expect(await claimRun(t.kernel, d.scope, dWorker, undefined, machine)).toBeNull();
    await d.run();
    expect(await claimRun(t.kernel, d.scope, dWorker, undefined, machine)).toBeNull();
    await t.kernel.figures.flush();
    const [row] = await readFigures(t.db, {
      tenantId: d.tenant,
      names: ["wait.slots", "wait.share", "wait.count"],
      every: "all",
      ...hour(),
    });
    expect((row?.values["wait.slots"] ?? 0) + (row?.values["wait.share"] ?? 0)).toBe(1);
    expect(row?.values["wait.count"]).toBe(1);
  });

  test("runs due with no worker are seen each minute, once whoever looks", async () => {
    const f = await place("figures-f");
    await f.run();
    await f.run();
    const at = Date.now();
    const one = new Figures(t.db);
    const two = new Figures(t.db);
    await sampleWaiting(t.db, one, at);
    await sampleWaiting(t.db, two, at);
    await one.flush();
    await two.flush();
    const [row] = await readFigures(t.db, {
      tenantId: f.tenant,
      names: ["queued.max", "wait.no_worker.max"],
      every: "all",
      ...hour(),
    });
    expect(row?.values).toEqual({ "queued.max": 2, "wait.no_worker.max": 2 });
  });
});

test("runs due while the tenant's worker is busy with another are seen as waiting for a free worker", async () => {
  const k = await place("figures-k");
  const worker = await k.worker();
  await k.run();
  expect(await claimRun(t.kernel, k.scope, worker)).not.toBeNull();
  await k.run();
  const figures = new Figures(t.db);
  await sampleWaiting(t.db, figures);
  await figures.flush();
  const [row] = await readFigures(t.db, {
    tenantId: k.tenant,
    names: ["wait.busy.max", "wait.no_worker.max", "queued.max"],
    every: "all",
    ...hour(),
  });
  expect(row?.values).toEqual({ "wait.busy.max": 1, "wait.no_worker.max": 0, "queued.max": 1 });
});

describe("who reads them", () => {
  test("a tenant's figures are its own; an operator reads every tenant's with no grant", async () => {
    const g = await place("figures-g");
    const h = await place("figures-h");
    const figures = new Figures(t.db);
    figures.add(g.tenant, g.workspace, "requests.count", 5);
    figures.add(h.tenant, null, "requests.count", 3);
    await figures.flush();
    const query = "names=requests.count,refused.count&every=all";
    // A person who runs tenant g, made while the operator still had access there.
    const made = await t.admin.post(`/tenants/${g.tenant}/members`, {
      email: "figures-admin@g.example",
      name: "Admin",
      password: "a-long-password-1",
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const role = await t.db
      .selectFrom("role")
      .select("id")
      .where("builtin", "=", true)
      .where("name", "=", "tenant_admin")
      .executeTakeFirstOrThrow();
    await t.admin.post(`/tenants/${g.tenant}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId: role.id,
    });

    // The operator closes the grants it opened: no access inside either tenant.
    await t.admin.delete(`/tenants/${g.tenant}/access-grants/${g.grant}`);
    await t.admin.delete(`/tenants/${h.tenant}/access-grants/${h.grant}`);
    const all = await t.admin.get(`/instance/figures?${query}&by=tenant`);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    const byTenant = Object.fromEntries(
      all.body.items.map((row: { tenant: { slug: string }; values: Record<string, number> }) => [
        row.tenant.slug,
        row.values["requests.count"],
      ]),
    );
    expect(byTenant["figures-g"]).toBeGreaterThanOrEqual(5);
    expect(byTenant["figures-h"]).toBeGreaterThanOrEqual(3);
    expect(all.body.figures["refused.count"]).toMatch(/refused/);
    // A tenant's own route is inside the tenant: the operator needs a grant there.
    expect([403, 404]).toContain(
      (await t.admin.get(`/tenants/${g.tenant}/figures?${query}`)).status,
    );

    // A tenant's admin reads its own, by workspace, and not another tenant's.
    const admin = await t.signIn("figures-admin@g.example", "a-long-password-1");
    const own = await admin.get(`/tenants/${g.tenant}/figures?${query}&by=workspace`);
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(own.body.items[0].workspace.slug).toBe("main");
    expect(own.body.items[0].values["requests.count"]).toBeGreaterThanOrEqual(5);
    expect([403, 404]).toContain((await admin.get(`/tenants/${h.tenant}/figures?${query}`)).status);
  });

  test("a figure nobody counts, a span too long or too fine, is refused with what to ask instead", async () => {
    const asked = (query: string) => t.admin.get(`/instance/figures?${query}`);
    expect((await asked("names=nope")).body.detail).toMatch(/There is no figure called "nope"/);
    expect(
      (await asked("names=runs.started&from=2020-01-01T00:00:00Z&to=2026-01-01T00:00:00Z")).status,
    ).toBe(400);
    expect(
      (await asked("names=runs.started&every=5m&from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z"))
        .body.detail,
    ).toMatch(/more than 2000 periods/);
  });
});
