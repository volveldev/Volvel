import { randomUUID } from "node:crypto";
import { type Bundle, type BundleManifest, bundleDigest, formatFor } from "@volvel/manifest";
import { expect } from "vitest";
import { claimRun } from "./kernel/execution/runs.js";
import { createWorkerCredential, seeWorker } from "./kernel/execution/workers.js";
import type { TestApp } from "./testing.js";

export const manifest = (
  kind: string,
  path: string,
  body: Record<string, unknown>,
  key?: string,
): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
  ...(key !== undefined ? { key } : {}),
});
export const script = (path: string, more: Record<string, unknown> = {}) =>
  manifest("script", path, {
    entry: "work",
    uses: { connections: [], secrets: [], variables: [] },
    input: { type: "object" },
    output: { type: "object" },
    timeoutSeconds: 30,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    ...more,
  });
export const manual = { type: "trigger", trigger: { type: "manual" } };

export function bundle(manifests: BundleManifest[]): Bundle {
  const unsigned = {
    formatVersion: formatFor(1, manifests),
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "export const work = { execute: async () => ({}) };",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) } as Bundle;
}

/** A tenant with one production workspace, its bundle deployed, and hands that act as a worker. */
export async function place(
  t: TestApp,
  manifests: BundleManifest[],
  type: "production" | "dev" = "production",
  /** More of the tenant, such as where its tables are. */
  more: object = {},
) {
  const slug = `h${randomUUID().slice(0, 8)}`;
  const tenant = (await t.admin.post("/tenants", { slug, name: slug, ...more })).body.id as string;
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
      type,
    })
  ).body.id as string;
  const ws = `/tenants/${tenant}/workspaces/${workspace}`;
  const deploy = async (what: BundleManifest[], allowDelete: string[] = []) => {
    const up = await t.admin.post(`${ws}/bundles`, bundle(what));
    expect(up.status, JSON.stringify(up.body)).toBeLessThan(300);
    const done = await t.admin.post(`${ws}/deployments`, {
      bundleId: up.body.id,
      ...(allowDelete.length > 0 ? { allowDelete } : {}),
    });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
  };
  await deploy(manifests);
  const credential = await createWorkerCredential(t.db, { tenantId: tenant, name: "w" });
  const scope = {
    credentialId: credential.row.id,
    tenantId: tenant,
    workspaceId: null,
    pool: null,
  };
  const worker = randomUUID();
  await seeWorker(t.kernel, scope, worker, "test");
  const claim = async () => {
    const got = await claimRun(t.kernel, scope, worker);
    if (!got) throw new Error("nothing to claim");
    return got.run;
  };
  const flowRun = (id: string) =>
    t.db.selectFrom("flow_run").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const run = (id: string) =>
    t.db.selectFrom("run").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const start = async (flow: string, input: unknown = {}) => {
    const made = await t.admin.post(`${ws}/flow-runs`, { flow, input });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.id as string;
  };
  return { tenant, workspace, ws, deploy, scope, worker, claim, flowRun, run, start };
}

export async function until<T>(read: () => Promise<T | undefined | null | false>, ms = 8000) {
  const ends = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got) return got as T;
    if (Date.now() > ends) throw new Error("it did not happen in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
