import {
  type Bundle,
  type BundleManifest,
  bundleDigest,
  orderedNames,
  withFieldOrder,
} from "@volvel/manifest";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestApp, type TestApp } from "./testing.js";

// A start's fields, and a script's, keep the order they were written in once deployed: the body
// is stored as jsonb, which orders an object's keys by length and then alphabetically, and the
// schema's `x-order` says the order beside them (#200).

let t: TestApp;
let ws: string;
let workspaceId: string;

const ORDER = ["line", "clinic", "sku", "item", "on_hand", "quantity"];
const input = withFieldOrder({
  type: "object",
  properties: Object.fromEntries(ORDER.map((name) => [name, { type: "string" }])),
  required: ["sku"],
});

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});

beforeAll(async () => {
  t = await startTestApp();
  const tenant = (await t.admin.post("/tenants", { slug: "field-order", name: "Field order" })).body
    .id;
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  await t.admin.post(`/tenants/${tenant}/access-grants`, { reason: "Setup", roleId: role.id });
  const created = await t.admin.post(`/tenants/${tenant}/workspaces`, {
    slug: "order",
    name: "order",
    type: "production",
  });
  workspaceId = created.body.id;
  ws = `/tenants/${tenant}/workspaces/${workspaceId}`;
});

afterAll(async () => {
  await t?.stop();
});

test("a deployed schema round-trips the order of its fields through jsonb", async () => {
  const body = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      manifest("script", "reorder", {
        entry: "reorder",
        input,
        output: { type: "object" },
        timeoutSeconds: 30,
        retries: { limit: 0, delaySeconds: 0, backoff: false },
        uses: { connections: [], secrets: [], variables: [] },
      }),
      manifest("flow", "restock", {
        nodes: {
          by_hand: { type: "trigger", trigger: { type: "manual", input } },
          order: { type: "script", script: "reorder" },
        },
        edges: [{ from: "by_hand", to: "order" }],
      }),
    ],
    code: "export const reorder = { execute: async () => ({}) };",
  };
  const bundle = { ...body, digest: bundleDigest(body) } as Bundle;
  const uploaded = await t.admin.post(`${ws}/bundles`, bundle);
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  const deployed = await t.admin.post(`${ws}/deployments`, { bundleId: uploaded.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);

  // The start's input, as the run form is given it.
  const flows = (await t.admin.get(`${ws}/flows`)).body.items as {
    path: string;
    manualInput: Record<string, unknown> | null;
  }[];
  const manual = flows.find((one) => one.path === "restock")?.manualInput;
  // jsonb has put the keys in an order of its own: what was written is said by x-order alone.
  expect(Object.keys((manual?.properties ?? {}) as object)).not.toEqual(ORDER);
  expect(manual?.["x-order"]).toEqual(ORDER);
  expect(orderedNames(manual)).toEqual(ORDER);

  // The script's input, as its run form is drawn from the stored body.
  const script = await t.db
    .selectFrom("resource")
    .select("body")
    .where("workspace_id", "=", workspaceId)
    .where("path", "=", "reorder")
    .where("kind", "=", "script")
    .executeTakeFirstOrThrow();
  expect(orderedNames((script.body as { input: unknown }).input)).toEqual(ORDER);
});

test("an x-order that names a field the schema does not have is refused, with its path", async () => {
  const body = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      manifest("event", "arrived", {
        payload: { ...input, "x-order": [...ORDER, "colour"] },
      }),
    ],
    code: "",
  };
  const refused = await t.admin.post(`${ws}/bundles`, { ...body, digest: bundleDigest(body) });
  expect(refused.status).toBe(400);
  expect(JSON.stringify(refused.body)).toContain("/body/payload/x-order");
  expect(JSON.stringify(refused.body)).toContain('"colour\\", which is not one of its properties');
});
