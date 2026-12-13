import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { type Bundle, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, expect, test } from "vitest";
import { claimRun, completeRun } from "./kernel/execution/runs.js";
import { claimTask, queueTask } from "./kernel/execution/tasks.js";
import {
  createWorkerCredential,
  forgetPeaks,
  plannedStartMb,
  seeWorker,
} from "./kernel/execution/workers.js";
import { startTestApp, type TestApp } from "./testing.js";

// Workers on one machine share its run slots: the scripts running there, across all
// of them and all their tenants, never go past it, and a busy tenant leaves room for
// the others that are waiting.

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

interface Place {
  tenant: string;
  workspace: string;
  scope: { credentialId: string; tenantId: string; workspaceId: null; pool: null };
  /** A worker of this tenant, seen on the given machine. */
  worker(machine: { name: string; slots: number }): Promise<string>;
  /** Queues this many runs. */
  queue(count: number): Promise<void>;
}

async function place(slug: string): Promise<Place> {
  const tenant = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  await t.admin.post(`/tenants/${tenant}/access-grants`, { reason: "Setup", roleId: role.id });
  const base = `/tenants/${tenant}/workspaces`;
  const workspace = (await t.admin.post(base, { slug: "main", name: "Main", type: "production" }))
    .body.id as string;
  const uploaded = await t.admin.post(`${base}/${workspace}/bundles`, bundle);
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  const deployed = await t.admin.post(`${base}/${workspace}/deployments`, {
    bundleId: uploaded.body.id,
  });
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
    workspace,
    scope,
    async worker(machine) {
      const id = randomUUID();
      await seeWorker(t.kernel, scope, id, "test", machine);
      return id;
    },
    async queue(count) {
      for (let i = 0; i < count; i += 1) {
        const started = await t.admin.post(`${base}/${workspace}/runs`, {
          script: "greet",
          input: {},
        });
        expect(started.status, JSON.stringify(started.body)).toBeLessThan(300);
      }
    },
  };
}

beforeAll(async () => {
  t = await startTestApp();
});

afterAll(async () => {
  await t?.stop();
});

test("the scripts running on a machine never go past its slots", async () => {
  const one = await place("slots-one");
  const machine = { name: `m-${randomUUID()}`, slots: 2 };
  const worker = await one.worker(machine);
  await one.queue(3);
  const first = await claimRun(t.kernel, one.scope, worker, undefined, machine);
  const second = await claimRun(t.kernel, one.scope, worker, undefined, machine);
  const third = await claimRun(t.kernel, one.scope, worker, undefined, machine);
  expect(first).not.toBeNull();
  expect(second).not.toBeNull();
  expect(third).toBeNull();
  // A worker that says nothing of its machine is held only to its own workspace's limit.
  expect(await claimRun(t.kernel, one.scope, worker)).not.toBeNull();
});

test("a busy tenant takes no more than its share while another waits", async () => {
  const busy = await place("slots-busy");
  const other = await place("slots-other");
  const machine = { name: `m-${randomUUID()}`, slots: 2 };
  const busyWorker = await busy.worker(machine);
  const otherWorker = await other.worker(machine);
  await busy.queue(3);
  await other.queue(1);

  expect(await claimRun(t.kernel, busy.scope, busyWorker, undefined, machine)).not.toBeNull();
  // Its share of two slots between two tenants is one, and the other is waiting.
  expect(await claimRun(t.kernel, busy.scope, busyWorker, undefined, machine)).toBeNull();
  expect(await claimRun(t.kernel, other.scope, otherWorker, undefined, machine)).not.toBeNull();
  // Now the machine is full for both.
  expect(await claimRun(t.kernel, busy.scope, busyWorker, undefined, machine)).toBeNull();
});

test("past its share, a tenant may take a slot nobody else is waiting for", async () => {
  const busy = await place("slots-alone");
  const idle = await place("slots-idle");
  const machine = { name: `m-${randomUUID()}`, slots: 2 };
  const busyWorker = await busy.worker(machine);
  await idle.worker(machine);
  await busy.queue(2);
  expect(await claimRun(t.kernel, busy.scope, busyWorker, undefined, machine)).not.toBeNull();
  expect(await claimRun(t.kernel, busy.scope, busyWorker, undefined, machine)).not.toBeNull();
});

test("many claims at once for a full machine wait without holding the app's connections", async () => {
  // Found under the Fly stress test: a dozen workers, four claims each, all waiting
  // for the machine's lock while holding a connection, left none for anything else.
  const one = await place("slots-crowd");
  const machine = { name: `m-${randomUUID()}`, slots: 1 };
  const worker = await one.worker(machine);
  await one.queue(2);
  expect(await claimRun(t.kernel, one.scope, worker, undefined, machine)).not.toBeNull();
  // Long enough that the machine being full is no longer remembered.
  await sleep(300);
  let waiting = 0;
  const watch = setInterval(() => {
    waiting = Math.max(waiting, t.database.poolStats().platform.waiting);
  }, 1);
  const claims = await Promise.all(
    Array.from({ length: 40 }, () => claimRun(t.kernel, one.scope, worker, undefined, machine)),
  );
  clearInterval(watch);
  expect(claims.every((claim) => claim === null)).toBe(true);
  expect(waiting).toBe(0);
  // Once it is no longer remembered as full, a claim asks again and finds it still full.
  await sleep(300);
  expect(await claimRun(t.kernel, one.scope, worker, undefined, machine)).toBeNull();
});

test("tasks count against the machine's slots too", async () => {
  const one = await place("slots-tasks");
  const machine = { name: `m-${randomUUID()}`, slots: 1 };
  const worker = await one.worker(machine);
  for (let i = 0; i < 2; i += 1) {
    await queueTask(t.db, {
      tenantId: one.tenant,
      workspaceId: one.workspace,
      kind: "test-connection",
      request: {},
    });
  }
  expect(await claimTask(t.kernel, one.scope, worker, ["test-connection"], machine)).toBeDefined();
  expect(
    await claimTask(t.kernel, one.scope, worker, ["test-connection"], machine),
  ).toBeUndefined();
  await one.queue(1);
  expect(await claimRun(t.kernel, one.scope, worker, undefined, machine)).toBeNull();
});

test("what a script held is kept with its run, and found again after a restart", async () => {
  const one = await place("slots-peak");
  const machine = { name: `m-${randomUUID()}`, slots: 4, availableMb: 4000, floorMb: 200 };
  const worker = await one.worker(machine);
  const key = `${one.workspace}:greet`;
  await one.queue(2);
  const first = await claimRun(t.kernel, one.scope, worker, undefined, machine);
  if (!first) throw new Error("nothing was claimed");
  // Never seen: the flat figure.
  expect(plannedStartMb(key)).toBe(160);
  await completeRun(t.kernel, one.scope, first.run.id, first.run.attempt, {}, 320);
  expect(plannedStartMb(key)).toBe(400);
  const kept = await t.db
    .selectFrom("run")
    .select("peak_memory_mb")
    .where("id", "=", first.run.id)
    .executeTakeFirstOrThrow();
  expect(kept.peak_memory_mb).toBe(320);
  // The run's page and the script editor's test result say it.
  const shown = await t.admin.get(
    `/tenants/${one.tenant}/workspaces/${one.workspace}/runs/${first.run.id}`,
  );
  expect(shown.body.peakMemoryMb).toBe(320);

  // A restart forgets what was in memory. The next claim of the script reads it from its runs.
  forgetPeaks();
  expect(plannedStartMb(key)).toBe(160);
  const second = await claimRun(t.kernel, one.scope, worker, undefined, machine);
  expect(second).not.toBeNull();
  expect(plannedStartMb(key)).toBe(400);
});
