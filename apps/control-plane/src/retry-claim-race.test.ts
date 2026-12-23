import { randomUUID } from "node:crypto";
import { type Bundle, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { claimRun, completeRun, failRun } from "./kernel/execution/runs.js";
import { createWorkerCredential, seeWorker } from "./kernel/execution/workers.js";
import { startTestApp, type TestApp } from "./testing.js";

/**
 * A retry that is due at once cannot be claimed by another worker between the queue taking the
 * failure and the run being put back in line (#304): both are one transaction. When they were two,
 * the run was put back in line under the attempt that had claimed it, its report was refused, and
 * the run waited for its job to expire (`flows.test.ts` timed out on it in CI).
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
      path: "again",
      ownership: "code" as const,
      body: {
        entry: "again",
        input: { type: "object" },
        output: { type: "object" },
        timeoutSeconds: 30,
        retries: { limit: 2, delaySeconds: 0, backoff: false },
        uses: { connections: [], secrets: [], variables: [] },
      },
    },
  ],
  code: "export const again = { execute: async () => ({}) };",
};
const bundle: Bundle = { ...unsigned, digest: bundleDigest(unsigned) };

beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

async function place() {
  const tenant = (await t.admin.post("/tenants", { slug: "acme", name: "Acme" })).body.id as string;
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
  const worker = async () => {
    const id = randomUUID();
    await seeWorker(t.kernel, scope, id, "test");
    return id;
  };
  const started = await t.admin.post(`${base}/runs`, { script: "again", input: {} });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  return { scope, worker, run: started.body.id as string };
}

describe("a retry claimed while its failure is being recorded", () => {
  test("waits until it is recorded, then runs, and its report is taken", async () => {
    const { scope, worker, run } = await place();
    const first = await worker();
    const second = await worker();
    expect((await claimRun(t.kernel, scope, first))?.run.attempt).toBe(1);

    // The second worker asks for work the moment the queue has taken the failure.
    const queue = t.kernel.queue;
    const fail = queue.fail.bind(queue);
    let between: Awaited<ReturnType<typeof claimRun>> | undefined;
    queue.fail = async (...args: Parameters<typeof fail>) => {
      const taken = await fail(...args);
      between = await claimRun(t.kernel, scope, second);
      return taken;
    };
    try {
      const failed = await failRun(t.kernel, scope, run, 1, { message: "Not yet" });
      expect(failed).toEqual({ final: false });
    } finally {
      queue.fail = fail;
    }
    expect(between).toBeNull();
    expect((await claimRun(t.kernel, scope, second))?.run.attempt).toBe(2);

    const row = await t.db
      .selectFrom("run")
      .select(["status", "attempt", "worker_id"])
      .where("id", "=", run)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ status: "running", attempt: 2, worker_id: second });

    await completeRun(t.kernel, scope, run, 2, { ok: true });
    const done = await t.db
      .selectFrom("run")
      .select(["status", "attempt"])
      .where("id", "=", run)
      .executeTakeFirstOrThrow();
    expect(done).toEqual({ status: "succeeded", attempt: 2 });
  });
});
