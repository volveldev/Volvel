import { setTimeout as sleep } from "node:timers/promises";
import { newId, sql } from "@volvel/db";
import { createTestDatabase } from "@volvel/db/testing";
import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { readConnection } from "./kernel/execution/bindings.js";
import { tenantsNeedingWorkers } from "./kernel/execution/supervisor.js";
import { fireDueSchedules } from "./kernel/execution/triggers.js";
import { revealSecret } from "./kernel/secrets.js";
import {
  CLOSED_ON_IMPORT,
  INSTANCE_TABLES,
  NOTHING_TO_CLOSE,
  OF_A_MEMBER,
  OWNED_TABLES,
} from "./kernel/tenancy/tables.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";

let t: TestApp;
let tenant: string;
let otherTenant: string;
let alice: Client;
let devOnly: Client;
let dev: string;
let qa: string;
let prod: string;
let foreign: string;
let gina: Client;

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;
const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const object = { type: "object" };
const script = (path: string, uses: Record<string, string[]> = {}) =>
  manifest("script", path, {
    entry: "main",
    input: object,
    output: object,
    timeoutSeconds: 30,
    retries: { limit: 0, delaySeconds: 0, backoff: false },
    uses: { connections: [], secrets: [], variables: [], ...uses },
  });
const items = (columns: Record<string, object>) => manifest("table", "items", { columns });

function bundle(manifests: BundleManifest[], sdkVersion = "0.2.0"): Bundle {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion,
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "export const main = { execute: async () => ({}) };",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}
const v1 = bundle([
  manifest("connection", "api", { connector: "http" }),
  items({ name: { type: "text", required: true }, note: { type: "text" } }),
  script("use", { connections: ["api"], tables: ["items"] }),
]);
const v2 = bundle([
  manifest("connection", "api", { connector: "http" }),
  items({
    title: { type: "text", required: true, renamedFrom: "name" },
    done: { type: "boolean", default: false },
  }),
  script("use", { connections: ["api"], tables: ["items"] }),
  script("extra"),
]);

const ws = (id: string) => `/tenants/${tenant}/workspaces/${id}`;
async function deploy(client: Client, workspace: string, content: Bundle) {
  const uploaded = await client.post(`${ws(workspace)}/bundles`, content);
  if (uploaded.status >= 300) return uploaded;
  return client.post(`${ws(workspace)}/deployments`, { bundleId: uploaded.body.id });
}
const active = async (workspace: string) =>
  (await alice.get(`${ws(workspace)}/bundles`)).body.items.find((b: Any) => b.active);
const bind = (workspace: string) =>
  alice.put(`${ws(workspace)}/connection-bindings/api`, { config: { baseUrl: "http://x.test" } });

beforeAll(async () => {
  t = await startTestApp();
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const seed = async (slug: string, email: string) => {
    const id = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
    const grant = await t.admin.post(`/tenants/${id}/access-grants`, {
      reason: "Setup",
      roleId: roles.tenant_admin,
    });
    const member = await t.admin.post(`/tenants/${id}/members`, {
      email,
      name: email,
      password: PASSWORD,
    });
    await t.admin.post(`/tenants/${id}/bindings`, {
      principalType: "member",
      principalId: member.body.id,
      roleId: roles.tenant_admin,
    });
    await t.admin.delete(`/tenants/${id}/access-grants/${grant.body.id}`);
    return { id, client: await t.signIn(email, PASSWORD) };
  };
  const acme = await seed("acme", "alice@acme.example");
  tenant = acme.id;
  alice = acme.client;
  const globex = await seed("globex", "gina@globex.example");
  otherTenant = globex.id;
  gina = globex.client;
  foreign = (
    await globex.client.post(`/tenants/${otherTenant}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "production",
    })
  ).body.id;
  const make = async (slug: string, type: string) =>
    (await alice.post(`/tenants/${tenant}/workspaces`, { slug, name: slug, type })).body
      .id as string;
  prod = await make("main", "production");
  qa = await make("qa", "dev");
  dev = await make("dev", "dev");

  // Someone who may deploy in dev and only look at production.
  const dana = await alice.post(`/tenants/${tenant}/members`, {
    email: "dana@acme.example",
    name: "Dana",
    password: PASSWORD,
  });
  await alice.post(`/tenants/${tenant}/bindings`, {
    workspaceId: dev,
    principalType: "member",
    principalId: dana.body.id,
    roleId: roles.developer,
  });
  await alice.post(`/tenants/${tenant}/bindings`, {
    workspaceId: prod,
    principalType: "member",
    principalId: dana.body.id,
    roleId: roles.viewer,
  });
  devOnly = await t.signIn("dana@acme.example", PASSWORD);
}, 60_000);

afterAll(async () => {
  await t.stop();
});

describe("linking workspaces", () => {
  const link = (from: string, to: string | null) =>
    alice.patch(ws(from), { linkedWorkspaceId: to });

  test("a dev workspace links to production or to another dev workspace, within its tenant", async () => {
    expect((await link(dev, prod)).body.linkedWorkspaceId).toBe(prod);
    expect((await link(dev, qa)).body.linkedWorkspaceId).toBe(qa);
    expect((await link(dev, foreign)).status).toBe(400);
    expect((await link(dev, dev)).status).toBe(400);
    const fromProd = await link(prod, dev);
    expect(fromProd.status).toBe(400);
    expect(fromProd.body.detail).toBe("Only a dev workspace can link to another workspace.");
  });

  test("links cannot form a loop", async () => {
    // dev already leads to qa.
    const loop = await link(qa, dev);
    expect(loop.status).toBe(400);
    expect(loop.body.detail).toBe("That link would lead back to this workspace.");
    expect((await link(qa, prod)).status).toBe(200);
  });
});

describe("promotion", () => {
  test("there must be a link and something deployed", async () => {
    const nothing = await alice.post(`${ws(dev)}/promotions`);
    expect(nothing.status).toBe(409);
    expect(nothing.body.detail).toContain("nothing deployed");
    const unlinked = await alice.post(`${ws(prod)}/promotions`);
    expect(unlinked.status).toBe(409);
    expect(unlinked.body.detail).toContain("not linked");
  });

  test("the preview says why a promotion would be refused, and changes nothing", async () => {
    await bind(dev);
    expect((await deploy(alice, dev, v1)).status).toBe(201);
    await alice.post(`${ws(dev)}/rows/items`, { name: "made in dev" });

    const preview = (await alice.get(`${ws(dev)}/promotion-preview`)).body;
    expect(preview).toMatchObject({
      target: { id: qa, slug: "qa", type: "dev" },
      bundle: { digest: v1.digest, version: 1 },
      possible: false,
      summary: null,
      refusal: {
        code: "bindings_missing",
        errors: [
          {
            path: "/connections/api",
            message: 'the connection "api" is not set up in this workspace',
          },
        ],
      },
    });
    const refused = await alice.post(`${ws(dev)}/promotions`);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("bindings_missing");
    // WLK-17h: a promotion is promoted again, not deployed again.
    expect(refused.body.detail).toContain("then promote again.");
    // A promotion took no body before it had anything to be told. One sent with none is
    // still a promotion, answered the same way.
    const bare = await t.app.inject({
      method: "POST",
      url: `/api/v1${ws(dev)}/promotions`,
      headers: { origin: t.config.publicUrl, ...alice.headers },
    });
    expect(bare.statusCode, bare.body).toBe(409);
    expect(bare.json().code).toBe("bindings_missing");
    // Neither the preview nor the refusal left anything behind.
    expect((await alice.get(`${ws(qa)}/bundles`)).body.items).toEqual([]);
    expect((await alice.get(`${ws(qa)}/tables`)).body.items).toEqual([]);
  });

  test("the preview lists what would change, and the promotion then does exactly that", async () => {
    await bind(qa);
    const audited = async () =>
      (await alice.get(`/tenants/${tenant}/audit?limit=200`)).body.items.length as number;
    const before = await audited();
    const preview = (await alice.get(`${ws(dev)}/promotion-preview`)).body;
    expect(preview.possible).toBe(true);
    expect(preview.summary).toMatchObject({ created: 3, updated: 0, deleted: 0, unchanged: 0 });
    expect(preview.summary.changes).toEqual([
      { change: "created", kind: "connection", path: "api" },
      { change: "created", kind: "table", path: "items" },
      { change: "created", kind: "script", path: "use" },
    ]);
    expect(preview.summary.data).toEqual(["Table items created."]);
    // A preview is not a change: no bundle, no table, and nothing in the audit log.
    expect((await alice.get(`${ws(qa)}/bundles`)).body.items).toEqual([]);
    expect((await alice.get(`${ws(qa)}/tables`)).body.items).toEqual([]);
    expect(await audited()).toBe(before);

    const promoted = await alice.post(`${ws(dev)}/promotions`);
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(201);
    expect(promoted.body).toMatchObject({ workspaceId: qa, digest: v1.digest, bundleVersion: 1 });
    expect(promoted.body.summary).toEqual(preview.summary);
    // The same bundle is active in both. It was not rebuilt: the digest is the same.
    expect((await active(qa)).digest).toBe((await active(dev)).digest);
    const deployment = (await alice.get(`${ws(qa)}/deployments`)).body.items[0];
    expect(deployment.promotedFromWorkspaceId).toBe(dev);
    expect((await alice.get(`${ws(dev)}/deployments`)).body.items[0].promotedFromWorkspaceId).toBe(
      null,
    );
    // Data does not travel with a promotion. Each workspace keeps its own rows.
    expect((await alice.get(`${ws(qa)}/rows/items`)).body.items).toEqual([]);
    const actions = (await alice.get(`/tenants/${tenant}/audit?limit=20`)).body.items.map(
      (entry: Any) => entry.action,
    );
    expect(actions).toEqual(expect.arrayContaining(["bundle.promoted", "deployment.created"]));
  });

  test("promoting again when nothing changed is harmless", async () => {
    const again = await alice.post(`${ws(dev)}/promotions`);
    expect(again.status).toBe(201);
    expect(again.body.summary).toMatchObject({ created: 0, updated: 0, unchanged: 3, changes: [] });
    expect((await alice.get(`${ws(qa)}/bundles`)).body.items).toHaveLength(1);
  });

  test("a change moves from dev to QA to production, and each workspace's rows survive it", async () => {
    await bind(prod);
    // Production starts on the first bundle, with rows of its own.
    expect((await alice.post(`${ws(qa)}/promotions`)).status).toBe(201);
    await alice.post(`${ws(prod)}/rows/items`, {
      rows: [{ name: "P1", note: "keep" }, { name: "P2" }],
    });
    await alice.post(`${ws(qa)}/rows/items`, { name: "Q1" });

    expect((await deploy(alice, dev, v2)).status).toBe(201);
    const toQa = await alice.post(`${ws(dev)}/promotions`);
    expect(toQa.body.summary.data.sort()).toEqual([
      "Table items: column done added.",
      "Table items: column name renamed to title. Its values are kept.",
      "Table items: column note retired. Its values are kept.",
    ]);
    // Production is untouched until QA promotes in turn.
    expect((await active(prod)).digest).toBe(v1.digest);
    const preview = (await alice.get(`${ws(qa)}/promotion-preview`)).body;
    expect(preview.target).toMatchObject({ id: prod, type: "production" });
    expect(preview.summary.changes).toEqual([
      { change: "updated", kind: "table", path: "items" },
      { change: "created", kind: "script", path: "extra" },
    ]);
    const toProd = await alice.post(`${ws(qa)}/promotions`);
    expect(toProd.status).toBe(201);
    expect(toProd.body.summary).toEqual(preview.summary);
    for (const workspace of [dev, qa, prod])
      expect((await active(workspace)).digest).toBe(v2.digest);
    expect(
      (await alice.get(`${ws(prod)}/rows/items?sort=title`)).body.items.map((row: Any) => [
        row.title,
        row.done,
      ]),
    ).toEqual([
      ["P1", false],
      ["P2", false],
    ]);
    expect((await alice.get(`${ws(qa)}/rows/items`)).body.items[0].title).toBe("Q1");
  });

  test("rolling back the target is an ordinary deploy of its earlier bundle", async () => {
    const first = (await alice.get(`${ws(prod)}/bundles`)).body.items.find(
      (b: Any) => b.digest === v1.digest,
    );
    expect((await alice.post(`${ws(prod)}/deployments`, { bundleId: first.id })).status).toBe(201);
    expect(
      (await alice.get(`${ws(prod)}/rows/items?sort=name`)).body.items.map((row: Any) => [
        row.name,
        row.note,
      ]),
    ).toEqual([
      ["P1", "keep"],
      ["P2", null],
    ]);
  });

  test("a promotion that would delete a table with rows and create another is refused in the preview, until the path is allowed", async () => {
    // The table at another path, without saying what it was renamed from.
    const moved = bundle([
      manifest("connection", "api", { connector: "http" }),
      manifest("table", "things", {
        columns: { title: { type: "text", required: true }, done: { type: "boolean" } },
      }),
      script("use", { connections: ["api"], tables: ["things"] }),
      script("extra"),
    ]);
    const uploaded = await alice.post(`${ws(dev)}/bundles`, moved);
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
    const inDev = await alice.post(`${ws(dev)}/deployments`, {
      bundleId: uploaded.body.id,
      allowDelete: ["items"],
    });
    expect(inDev.status, JSON.stringify(inDev.body)).toBe(201);

    const preview = (await alice.get(`${ws(dev)}/promotion-preview`)).body;
    expect(preview).toMatchObject({
      possible: false,
      refusal: { code: "rename_suspected", errors: [{ path: "items" }] },
    });
    const refused = await alice.post(`${ws(dev)}/promotions`);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("rename_suspected");
    expect((await alice.get(`${ws(qa)}/rows/items`)).body.items[0].title).toBe("Q1");

    const allowed = (await alice.get(`${ws(dev)}/promotion-preview?allowDelete=items`)).body;
    expect(allowed.possible).toBe(true);
    expect(allowed.summary).toMatchObject({ created: 1, deleted: 1 });

    // Dev goes back to what QA runs, and the table comes back with it.
    expect((await deploy(alice, dev, v2)).status).toBe(201);
  });

  test("promoting needs the right to deploy where the bundle is going", async () => {
    await alice.patch(ws(dev), { linkedWorkspaceId: prod });
    // Dana may deploy in dev and look at production: she can preview, not promote.
    expect((await devOnly.get(`${ws(dev)}/promotion-preview`)).status).toBe(200);
    const refused = await devOnly.post(`${ws(dev)}/promotions`);
    expect(refused.status).toBe(403);
    expect((await active(prod)).digest).toBe(v1.digest);
    expect((await alice.post(`${ws(dev)}/promotions`)).status).toBe(201);
    expect((await active(prod)).digest).toBe(v2.digest);
  });
});

// ----- Pausing, cloning and deleting -----

const shopBundle = bundle([
  manifest("connection", "api", { connector: "http" }),
  manifest("variable", "batch", { default: "10" }),
  manifest("data_source", "erp", { connector: "postgres" }),
  manifest("event", "ping", { payload: { type: "object" } }),
  manifest("table", "docs", {
    columns: { title: { type: "text", required: true }, attachment: { type: "file" } },
  }),
  manifest("table", "notes", {
    columns: { text: { type: "text" }, doc: { type: "reference", references: "docs" } },
  }),
  script("job", {
    connections: ["api"],
    secrets: ["TOKEN"],
    variables: ["batch"],
    sources: ["erp"],
    tables: ["docs", "notes"],
  }),
  manifest("schedule", "tick", { script: "job", cron: "* * * * *" }),
  manifest("trigger", "hook", { type: "webhook", script: "job" }),
  manifest("trigger", "on-ping", { type: "event", script: "job", event: "ping" }),
]);
let shop: string;
let fileId: string;
let docId: string;

const runsIn = async (workspace: string) =>
  (await alice.get(`${ws(workspace)}/runs`)).body.items.length as number;
const hookOf = async (workspace: string) =>
  (await alice.get(`${ws(workspace)}/triggers`)).body.items.find(
    (item: Any) => item.path === "hook",
  ).url as string;
const callHook = (address: string) =>
  t.app.inject({ method: "POST", url: new URL(address).pathname, payload: {} });
const soon = () => new Date(Date.now() + 5 * 60_000);
async function cloned(body: Record<string, unknown>, client = alice, from = shop) {
  const asked = await client.post(`${ws(from)}/clones`, body);
  if (asked.status !== 202) return asked;
  for (let i = 0; i < 200; i++) {
    const now = await alice.get(`/tenants/${tenant}/workspace-clones/${asked.body.id}`);
    if (now.body.status !== "running" && now.body.status !== "queued") return now;
    await sleep(50);
  }
  throw new Error("the clone did not finish");
}

describe("pausing a workspace", () => {
  test("setting up a workspace that does things by itself", async () => {
    shop = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "shop",
        name: "Shop",
        type: "production",
      })
    ).body.id;
    await alice.put(`${ws(shop)}/connection-bindings/api`, {
      config: { baseUrl: "http://real.test", auth: { type: "bearer" } },
      credential: "real-api-key",
    });
    await alice.put(`${ws(shop)}/secrets/TOKEN`, { value: "real-secret" });
    await alice.put(`${ws(shop)}/variable-values/batch`, { value: "25" });
    await alice.put(`${ws(shop)}/data-source-bindings/erp`, {
      config: { host: "erp.internal", database: "erp", user: "sync" },
      password: "erp-password",
    });
    const deployed = await deploy(alice, shop, shopBundle);
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  });

  test("while paused, no schedule, webhook or event starts anything, and each resumes", async () => {
    const hook = await hookOf(shop);
    expect((await alice.get(ws(shop))).body.triggersPaused).toBe(false);
    const paused = await alice.patch(ws(shop), { triggersPaused: true });
    expect(paused.body.triggersPaused).toBe(true);

    expect(await fireDueSchedules(t.kernel, soon())).toBe(0);
    const refused = await callHook(hook);
    expect(refused.statusCode).toBe(503);
    expect(refused.json().code).toBe("workspace_paused");
    const published = await alice.post(`${ws(shop)}/events`, { name: "ping", payload: {} });
    expect(published.status).toBe(201);
    expect(published.body.started).toBe(0);
    expect(await runsIn(shop)).toBe(0);
    // Starting something by hand still works.
    expect((await alice.post(`${ws(shop)}/runs`, { script: "job", input: {} })).status).toBe(201);
    expect(await runsIn(shop)).toBe(1);

    await alice.patch(ws(shop), { triggersPaused: false });
    // The schedule that came due while paused fires once.
    expect(await fireDueSchedules(t.kernel, soon())).toBe(1);
    expect((await callHook(hook)).statusCode).toBe(202);
    expect(
      (await alice.post(`${ws(shop)}/events`, { name: "ping", payload: {} })).body.started,
    ).toBe(1);
    expect(await runsIn(shop)).toBe(4);
    const actions = (await alice.get(`/tenants/${tenant}/audit?limit=30`)).body.items.map(
      (entry: Any) => entry.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining(["workspace.triggers_paused", "workspace.triggers_resumed"]),
    );
    // Nothing more should fire behind the tests that follow.
    await alice.patch(ws(shop), { triggersPaused: true });
    for (const run of (await alice.get(`${ws(shop)}/runs`)).body.items) {
      await alice.post(`${ws(shop)}/runs/${run.id}/cancel`);
    }
  });
});

describe("cloning a workspace", () => {
  test("the source has rows, a file and a table made in the console", async () => {
    const uploaded = await alice.upload(
      `${ws(shop)}/files?name=spec.txt`,
      "the spec",
      "text/plain",
    );
    fileId = uploaded.body.id;
    const doc = await alice.post(`${ws(shop)}/rows/docs`, { title: "Spec", attachment: fileId });
    docId = doc.body.items[0].id;
    await alice.post(`${ws(shop)}/rows/docs`, { title: "Plain" });
    await alice.post(`${ws(shop)}/rows/notes`, { text: "about the spec", doc: docId });
    const made = await alice.put(`${ws(shop)}/resources/scratch`, {
      kind: "table",
      schemaVersion: 1,
      ownership: "ui",
      body: { columns: { label: { type: "text" } } },
    });
    expect(made.status).toBe(201);
    await alice.post(`${ws(shop)}/rows/scratch`, { label: "made in the console" });
  });

  let safeClone: string;

  test("a clone with data, safety on: everything is there and nothing can reach a real system", async () => {
    const done = await cloned({ slug: "shop-copy", name: "Shop copy", withData: true });
    expect(done.body.status, JSON.stringify(done.body)).toBe("succeeded");
    expect(done.body).toMatchObject({ withData: true, safe: true, sourceWorkspaceId: shop });
    expect(done.body.report).toMatchObject({
      variables: 1,
      connections: 0,
      dataSources: 0,
      secrets: 0,
      tables: 3,
      rows: 4,
      files: 1,
    });
    safeClone = done.body.workspaceId;

    // Always a dev workspace, linked to where it came from, and paused.
    expect((await alice.get(ws(safeClone))).body).toMatchObject({
      type: "dev",
      linkedWorkspaceId: shop,
      triggersPaused: true,
    });
    expect((await active(safeClone)).digest).toBe(shopBundle.digest);
    const tables = (await alice.get(`${ws(safeClone)}/tables`)).body.items;
    expect(tables.map((table: Any) => [table.name, table.managedIn, table.rowCount])).toEqual([
      ["docs", "code", 2],
      ["notes", "code", 1],
      ["scratch", "ui", 1],
    ]);

    // Rows keep their IDs, so references between them still hold.
    const docs = (await alice.get(`${ws(safeClone)}/rows/docs?sort=title`)).body.items;
    expect(docs.map((row: Any) => row.title)).toEqual(["Plain", "Spec"]);
    expect(docs[1].id).toBe(docId);
    expect((await alice.get(`${ws(safeClone)}/rows/notes`)).body.items[0].doc).toBe(docId);
    // The clone has its own copy of the file, with the same bytes.
    expect(docs[1].attachment).not.toBe(fileId);
    const copy = await alice.get(`${ws(safeClone)}/files/${docs[1].attachment}`);
    expect(copy.body).toMatchObject({ name: "spec.txt", sizeBytes: 8 });
    const key = (
      await t.db
        .selectFrom("file")
        .select("storage_key")
        .where("id", "=", docs[1].attachment)
        .executeTakeFirstOrThrow()
    ).storage_key;
    expect((await t.kernel.storage.get(key)).toString()).toBe("the spec");

    // Unbound: no connection, no data source, no secret value. The variable is not a secret and is copied.
    expect((await alice.get(`${ws(safeClone)}/connection-bindings`)).body.items).toEqual([
      expect.objectContaining({ path: "api", bound: false, hasCredential: false }),
    ]);
    expect((await alice.get(`${ws(safeClone)}/data-source-bindings`)).body.items).toEqual([
      expect.objectContaining({ path: "erp", bound: false, hasPassword: false }),
    ]);
    expect((await alice.get(`${ws(safeClone)}/secrets`)).body.items).toEqual([]);
    expect(
      (await alice.get(`${ws(safeClone)}/variable-values`)).body.items.find(
        (item: Any) => item.path === "batch",
      ).value,
    ).toBe("25");
  });

  test("a clone starts nothing: its webhook has a new address and is paused, and its schedule does not fire", async () => {
    const [mine, theirs] = [await hookOf(safeClone), await hookOf(shop)];
    expect(mine).not.toBe(theirs);
    expect((await callHook(mine)).statusCode).toBe(503);
    await fireDueSchedules(t.kernel, soon());
    expect(await runsIn(safeClone)).toBe(0);
  });

  test("the source is untouched, and changing the clone does not change it", async () => {
    const first = (await alice.get(`${ws(safeClone)}/rows/docs?sort=title`)).body.items[0];
    await alice.patch(`${ws(safeClone)}/row/${first.id}/docs`, { title: "Changed in the copy" });
    await alice.delete(
      `${ws(safeClone)}/files/${(await alice.get(`${ws(safeClone)}/files`)).body.items[0].id}`,
    );
    expect(
      (await alice.get(`${ws(shop)}/rows/docs?sort=title`)).body.items.map((row: Any) => row.title),
    ).toEqual(["Plain", "Spec"]);
    expect((await alice.get(`${ws(shop)}/files/${fileId}`)).status).toBe(200);
    expect((await alice.get(`${ws(shop)}/bundles`)).body.items).toHaveLength(1);
    expect((await alice.get(`${ws(shop)}/connection-bindings`)).body.items[0].bound).toBe(true);
  });

  test("the clone promotes back to its source like any linked workspace", async () => {
    const preview = (await alice.get(`${ws(safeClone)}/promotion-preview`)).body;
    expect(preview).toMatchObject({ target: { id: shop }, possible: true });
    expect(preview.summary).toMatchObject({ created: 0, updated: 0, deleted: 0 });
  });

  test("a clone without data, safety off: bindings and secrets come along, and the audit log says so", async () => {
    const done = await cloned({ slug: "shop-live", name: "Shop live copy", safe: false });
    expect(done.body.status, JSON.stringify(done.body)).toBe("succeeded");
    expect(done.body.report).toMatchObject({
      connections: 1,
      dataSources: 1,
      secrets: 1,
      rows: 0,
      files: 0,
    });
    const live = done.body.workspaceId as string;
    expect((await alice.get(`${ws(live)}/rows/docs`)).body.items).toEqual([]);
    // Each value was sealed again for the new workspace, and opens there.
    const connection = await readConnection(t.kernel, t.db, {
      tenantId: tenant,
      workspaceId: live,
      path: "api",
    });
    expect(connection).toMatchObject({
      config: { baseUrl: "http://real.test" },
      credential: "real-api-key",
    });
    expect(
      await revealSecret(t.db, t.kernel.vault, {
        tenantId: tenant,
        workspaceId: live,
        name: "TOKEN",
      }),
    ).toBe("real-secret");
    expect((await alice.get(`${ws(live)}/data-source-bindings`)).body.items[0]).toMatchObject({
      bound: true,
      hasPassword: true,
    });
    // Even so, it starts paused.
    expect((await alice.get(ws(live))).body.triggersPaused).toBe(true);
    const entry = (
      await alice.get(`/tenants/${tenant}/audit?action=workspace.cloned&limit=5`)
    ).body.items.find((item: Any) => item.targetId === live);
    expect(entry.details).toMatchObject({
      safety: "off",
      withData: false,
      sourceWorkspaceId: shop,
    });
    // No secret value is in the audit log.
    expect(
      JSON.stringify((await alice.get(`/tenants/${tenant}/audit?limit=200`)).body),
    ).not.toMatch(/real-secret|real-api-key|erp-password/);
  });

  test("cloning needs the right to create workspaces, and a free slug", async () => {
    expect((await cloned({ slug: "nope", name: "Nope" }, devOnly, dev)).status).toBe(403);
    const taken = await cloned({ slug: "shop-copy", name: "Again" });
    expect(taken.status).toBe(400);
    expect(taken.body.errors[0].message).toContain("has this slug");
    expect((await alice.get(`/tenants/${tenant}/workspace-clones`)).body.items).toHaveLength(2);
    expect((await gina.get(`/tenants/${tenant}/workspace-clones`)).status).toBe(404);
  });

  test("a clone links to its source, so cloning asks what linking there asks", async () => {
    // Una may make workspaces and read them, but not what is deployed in them.
    const role = await alice.post(`/tenants/${tenant}/roles`, {
      name: "clone_maker",
      permissions: ["workspace:read", "workspace:write"],
    });
    expect(role.status, JSON.stringify(role.body)).toBe(201);
    const una = await alice.post(`/tenants/${tenant}/members`, {
      email: "una@acme.example",
      name: "Una",
      password: PASSWORD,
    });
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: una.body.id,
      roleId: role.body.id,
    });
    const maker = await t.signIn("una@acme.example", PASSWORD);
    const refused = await cloned({ slug: "una-copy", name: "Una's copy" }, maker);
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    const made = await t.db
      .selectFrom("workspace")
      .select("id")
      .where("tenant_id", "=", tenant)
      .where("slug", "=", "una-copy")
      .execute();
    expect(made).toEqual([]);
  });

  test("deleting a clone removes its tables and files, and nothing of its source", async () => {
    const key = (
      await t.db
        .selectFrom("file")
        .select("storage_key")
        .where("workspace_id", "=", shop)
        .executeTakeFirstOrThrow()
    ).storage_key;
    const data = (await t.kernel.data.forTenant(tenant)).owner;
    const schemas = async () =>
      (
        await sql<{ name: string }>`
          select nspname as name from pg_namespace where nspname in (${workspaceSchema(shop)}, ${workspaceSchema(safeClone)})
        `.execute(data)
      ).rows.map((row) => row.name);
    expect(await schemas()).toHaveLength(2);

    // Production: not for an administrator, who holds everything a wildcard gives.
    const refused = await alice.delete(`${ws(shop)}?confirm=shop`);
    expect(refused.status).toBe(403);
    expect((await alice.delete(`${ws(safeClone)}?confirm=wrong`)).status).toBe(400);
    expect((await devOnly.delete(`${ws(safeClone)}?confirm=shop-copy`)).status).toBe(403);
    expect((await alice.delete(`${ws(safeClone)}?confirm=shop-copy`)).status).toBe(204);

    expect((await alice.get(ws(safeClone))).status).toBe(404);
    expect(await schemas()).toEqual([workspaceSchema(shop)]);
    for (const table of ["resource", "bundle", "file", "secret", "trigger_state"] as const) {
      expect(
        await t.db
          .selectFrom(table)
          .select("tenant_id")
          .where("workspace_id", "=", safeClone)
          .execute(),
      ).toEqual([]);
    }
    expect(
      await data
        .selectFrom("data_table")
        .select("id")
        .where("workspace_id", "=", safeClone)
        .execute(),
    ).toEqual([]);
    // The source keeps everything.
    expect((await t.kernel.storage.get(key)).toString()).toBe("the spec");
    expect((await alice.get(`${ws(shop)}/rows/docs`)).body.items).toHaveLength(2);
    // The record that it existed and was deleted stays in the tenant's log.
    const entry = (await alice.get(`/tenants/${tenant}/audit?action=workspace.deleted`)).body
      .items[0];
    expect(entry.details).toMatchObject({ slug: "shop-copy", tables: 3 });
  });
});

describe("deleting a tenant", () => {
  test("only an operator can, with the slug typed, and then nothing of it is left but its audit log", async () => {
    // Globex has a table with a row and a file, so there is something to remove.
    const stuff = bundle([items({ name: { type: "text" } })]);
    const uploaded = await gina.post(
      `/tenants/${otherTenant}/workspaces/${foreign}/bundles`,
      stuff,
    );
    await gina.post(`/tenants/${otherTenant}/workspaces/${foreign}/deployments`, {
      bundleId: uploaded.body.id,
    });
    await gina.post(`/tenants/${otherTenant}/workspaces/${foreign}/rows/items`, { name: "theirs" });
    const file = await gina.upload(
      `/tenants/${otherTenant}/workspaces/${foreign}/files?name=a.txt`,
      "bytes",
      "text/plain",
    );
    const key = (
      await t.db
        .selectFrom("file")
        .select("storage_key")
        .where("id", "=", file.body.id)
        .executeTakeFirstOrThrow()
    ).storage_key;

    expect(
      (await gina.post(`/tenants/${otherTenant}/deletion`, { confirm: "globex" })).status,
    ).toBe(403);
    expect(
      (await t.admin.post(`/tenants/${otherTenant}/deletion`, { confirm: "acme" })).status,
    ).toBe(400);
    const deleted = await t.admin.post(`/tenants/${otherTenant}/deletion`, { confirm: "globex" });
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(204);

    expect((await t.admin.get(`/tenants/${otherTenant}`)).status).toBe(404);
    for (const entry of OWNED_TABLES) {
      const left = await sql<{ n: string }>`
        select count(*) as n from ${sql.table(entry.table)} as t where ${entry.ofTenant(otherTenant)}
      `.execute(t.db);
      // Only the record of what was done remains.
      expect([entry.table, left.rows[0]?.n === "0"]).toEqual([entry.table, entry.keep !== true]);
    }
    const schema =
      await sql`select 1 from pg_namespace where nspname = ${workspaceSchema(foreign)}`.execute(
        t.db,
      );
    expect(schema.rows).toEqual([]);
    await expect(t.kernel.storage.get(key)).rejects.toThrow();
    // Gina's account belongs to the instance and stays, but it was her last tenant: her session
    // and her password went with it, and the next tenant to add her starts from a link.
    expect((await gina.get("/me")).status).toBe(401);
    expect(
      await t.db
        .selectFrom("member")
        .select("id")
        .where("email", "=", "gina@globex.example")
        .executeTakeFirst(),
    ).toBeDefined();
    const record = (await t.admin.get("/audit?action=tenant.deleted")).body.items[0];
    expect(record.details).toMatchObject({ slug: "globex", workspaces: 1, tables: 1, files: 1 });
    // The tenant is gone from its table, and its entry still says what it was called.
    expect(record.targetLabel).toBe("globex");
    // The other tenant is as it was.
    expect((await alice.get(`${ws(shop)}/rows/docs`)).body.items).toHaveLength(2);
    // A new tenant can take the name.
    expect((await t.admin.post("/tenants", { slug: "globex", name: "Globex again" })).status).toBe(
      201,
    );
  });
});

describe("the log of a tenant that was deleted", () => {
  test("is read at the instance, with the tenant it was of (INS-28)", async () => {
    const made = await t.admin.post("/tenants", { slug: "vanishing", name: "Vanishing" });
    const id = made.body.id as string;
    const admin = (
      await t.db
        .selectFrom("role")
        .select("id")
        .where("name", "=", "tenant_admin")
        .where("builtin", "=", true)
        .executeTakeFirstOrThrow()
    ).id;
    await t.admin.post(`/tenants/${id}/access-grants`, {
      reason: "set up a ledger",
      roleId: admin,
    });
    expect(
      (
        await t.admin.post(`/tenants/${id}/workspaces`, {
          slug: "main",
          name: "Ledger",
          type: "production",
        })
      ).status,
    ).toBe(201);
    const before = (await t.admin.get(`/tenants/${id}/audit`)).body.items as Any[];
    expect(before.length).toBeGreaterThan(0);
    const mine = new Set(before.map((entry) => entry.id as string));
    expect((await t.admin.post(`/tenants/${id}/deletion`, { confirm: "vanishing" })).status).toBe(
      204,
    );
    expect((await t.admin.get(`/tenants/${id}/audit`)).status).toBe(404);
    const atInstance = (await t.admin.get("/audit?limit=200")).body.items as Any[];
    const kept = atInstance.filter((entry) => mine.has(entry.id));
    expect(kept.length).toBe(mine.size);
    expect(kept.every((entry) => entry.tenantId === id)).toBe(true);
    // A tenant that is still here keeps its entries in its own log only.
    expect(atInstance.some((entry) => entry.tenantId === tenant)).toBe(false);
    // The instance's log opens one entry by its id, and is a file too.
    expect((await t.admin.get(`/audit/${kept[0].id}`)).body.id).toBe(kept[0].id);
    expect((await t.admin.get(`/audit/${kept[0].id}`)).body.tenantId).toBe(id);
    const file = await t.admin.get("/audit-export");
    expect(file.headers["content-type"]).toContain("text/csv");
    expect(String(file.body).split("\r\n")[0]).toMatch(/^occurredAt,action,/);
    expect(String(file.body)).toContain("tenant.deleted");
    expect((await alice.get("/audit-export")).status).toBe(403);
  });
});

describe("worker pools", () => {
  let plant: string;
  const worker = (token: string, workerId: string) =>
    t.app
      .inject({
        method: "POST",
        url: "/api/v1/worker/claim",
        headers: { authorization: `Bearer ${token}` },
        payload: { workerId, waitSeconds: 0 },
      })
      .then((response) => response.json().job as Any);
  const credential = async (body: Record<string, unknown>) =>
    alice.post(`/tenants/${tenant}/worker-credentials`, body);
  const needing = async () =>
    (await tenantsNeedingWorkers(t.kernel)).map((row) => row.tenant_id).includes(tenant);

  test("a script that names a pool runs only on a worker of that pool", async () => {
    plant = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "plant",
        name: "Plant",
        type: "production",
      })
    ).body.id;
    const local = script("read-the-line");
    (local.body as Any).worker = "plant-floor";
    const deployed = await deploy(alice, plant, bundle([local, script("report")]));
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    const onSite = (await alice.post(`${ws(plant)}/runs`, { script: "read-the-line", input: {} }))
      .body;
    const anywhere = (await alice.post(`${ws(plant)}/runs`, { script: "report", input: {} })).body;

    // Nobody of that pool is connected, and the run says so.
    const waiting = (await alice.get(`${ws(plant)}/runs/${onSite.id}`)).body;
    expect(waiting).toMatchObject({ status: "queued", pool: "plant-floor" });
    expect(waiting.waitingFor).toBe(
      'No worker of the pool "plant-floor" is connected. Start one with a credential made for that pool.',
    );

    const general = (await credential({ name: "general" })).body;
    const floor = (await credential({ name: "on the plant floor", pool: "plant-floor" })).body;
    const elsewhere = (await credential({ name: "another site", pool: "warehouse" })).body;
    expect(floor.pool).toBe("plant-floor");
    expect(general.pool).toBe(null);
    expect((await credential({ name: "bad", pool: "Not A Pool" })).status).toBe(400);

    // A worker of the default pool takes the script that names none, and never the other.
    const first = await worker(general.token, "018f0000-0000-7000-8000-00000000000a");
    expect(first.runId).toBe(anywhere.id);
    expect(await worker(general.token, "018f0000-0000-7000-8000-00000000000a")).toBe(null);
    expect(await worker(elsewhere.token, "018f0000-0000-7000-8000-00000000000b")).toBe(null);
    // Still waiting: the workers that are connected serve other pools.
    expect((await alice.get(`${ws(plant)}/runs/${onSite.id}`)).body.waitingFor).toContain(
      "plant-floor",
    );

    const second = await worker(floor.token, "018f0000-0000-7000-8000-00000000000c");
    expect(second.runId).toBe(onSite.id);
    expect((await alice.get(`${ws(plant)}/runs/${onSite.id}`)).body).toMatchObject({
      status: "running",
      waitingFor: null,
    });
    const listed = (await alice.get(`/tenants/${tenant}/worker-credentials`)).body.items;
    expect(listed.find((item: Any) => item.name === "on the plant floor").pool).toBe("plant-floor");
  });

  test("what an operator turned off, a tenant admin cannot turn on (D16)", async () => {
    // The tenant admin's own switch goes both ways.
    expect((await alice.patch(`/tenants/${tenant}`, { managedWorkers: true })).status).toBe(200);
    // The operator's off is the machine's: the tenant admin is refused, in words.
    const off = await t.admin.patch(`/tenants/${tenant}`, { managedWorkers: false });
    expect(off.body.managedWorkers).toBe(false);
    const refused = await alice.patch(`/tenants/${tenant}`, { managedWorkers: true });
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect(refused.body.detail).toMatch(/An operator of this instance turned this off/);
    expect((await alice.get(`/tenants/${tenant}`)).body).toMatchObject({
      managedWorkers: false,
      managedWorkersLocked: true,
    });
    // Switching it off again, or renaming, is not refused.
    expect((await alice.patch(`/tenants/${tenant}`, { managedWorkers: false })).status).toBe(200);
    expect((await alice.get(`/tenants/${tenant}`)).body.managedWorkersLocked).toBe(true);
    // Only an operator turns it on, and then it is the tenant's again.
    expect((await t.admin.patch(`/tenants/${tenant}`, { managedWorkers: true })).status).toBe(200);
    expect((await alice.get(`/tenants/${tenant}`)).body.managedWorkersLocked).toBe(false);
    expect((await alice.patch(`/tenants/${tenant}`, { managedWorkers: false })).status).toBe(200);
    expect((await alice.patch(`/tenants/${tenant}`, { managedWorkers: true })).status).toBe(200);
  });

  test("a test of a connection, and a test alert, go to the pool of the script that uses it", async () => {
    const pooled = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "pooled",
        name: "Pooled",
        type: "production",
      })
    ).body.id;
    const bound = await alice.put(`${ws(pooled)}/connection-bindings/hook`, {
      config: { baseUrl: "https://hook.example.com" },
    });
    expect(bound.status, JSON.stringify(bound.body)).toBeLessThan(300);
    const local = script("read-the-line", { connections: ["hook"] });
    (local.body as Any).worker = "plant-floor";
    const deployed = await deploy(
      alice,
      pooled,
      bundle([local, manifest("connection", "hook", { connector: "http" })]),
    );
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    const tested = await alice.post(`${ws(pooled)}/connection-tests`, { path: "hook" });
    const alerted = await alice.post(`${ws(pooled)}/alert-tests`, { connection: "hook" });
    expect(tested.status, JSON.stringify(tested.body)).toBe(202);
    expect(alerted.status, JSON.stringify(alerted.body)).toBe(202);
    const claim = async (token: string) =>
      (
        await t.app.inject({
          method: "POST",
          url: "/api/v1/worker/claim",
          headers: { authorization: `Bearer ${token}` },
          payload: {
            workerId: "018f0000-0000-7000-8000-0000000000d1",
            waitSeconds: 0,
            kinds: ["test-connection", "deliver"],
          },
        })
      ).json().job as Any;
    // A worker of the default pool has nothing to take; one of the script's pool takes both.
    const general = (await credential({ name: "pooled general" })).body;
    expect(await claim(general.token)).toBe(null);
    const floor = (await credential({ name: "pooled floor", pool: "plant-floor" })).body;
    const claimed = [await claim(floor.token), await claim(floor.token)];
    expect(claimed.map((job) => job?.taskId).sort()).toEqual(
      [tested.body.id, alerted.body.id].sort(),
    );
  });

  test("a pool's name is checked when the bundle is uploaded", async () => {
    const bad = script("bad");
    (bad.body as Any).worker = "Plant Floor";
    expect((await alice.post(`${ws(plant)}/bundles`, bundle([bad]))).status).toBe(400);
  });

  test("the instance starts workers only for runs of the default pool, and for no tenant that runs its own", async () => {
    for (const run of (await alice.get(`${ws(plant)}/runs`)).body.items) {
      await alice.post(`${ws(plant)}/runs/${run.id}/cancel`);
    }
    for (const workspace of [shop, dev, qa, prod]) {
      for (const run of (await alice.get(`${ws(workspace)}/runs`)).body.items) {
        if (run.status === "queued") await alice.post(`${ws(workspace)}/runs/${run.id}/cancel`);
      }
    }
    expect(await needing()).toBe(false);
    // A run for a named pool is not the instance's to run.
    await alice.post(`${ws(plant)}/runs`, { script: "read-the-line", input: {} });
    expect(await needing()).toBe(false);
    const queued = (await alice.post(`${ws(plant)}/runs`, { script: "report", input: {} })).body;
    expect(await needing()).toBe(true);

    const own = await alice.patch(`/tenants/${tenant}`, { managedWorkers: false });
    expect(own.body.managedWorkers).toBe(false);
    expect(await needing()).toBe(false);
    expect((await alice.patch(`/tenants/${tenant}`, {})).status).toBe(400);
    // The general worker was seen a moment ago, so the run is not left without anyone.
    expect((await alice.get(`${ws(plant)}/runs/${queued.id}`)).body.waitingFor).toBe(null);
    await t.db.deleteFrom("worker").where("tenant_id", "=", tenant).execute();
    expect((await alice.get(`${ws(plant)}/runs/${queued.id}`)).body.waitingFor).toBe(
      "This tenant runs on its own workers, and none is connected. Start one with a worker credential.",
    );
    await alice.patch(`/tenants/${tenant}`, { managedWorkers: true });
    expect(await needing()).toBe(true);
    expect((await alice.get(`${ws(plant)}/runs/${queued.id}`)).body.waitingFor).toBe(null);
  });
});

describe("database locations", () => {
  test("a tenant whose own database is gone is deleted after a second confirmation, and then its location can go (INS-17, D47)", async () => {
    const gone = await createTestDatabase();
    await t.admin.put("/instance/database-locations/gone-db", {
      connectionString: gone.connectionString,
    });
    const made = await t.admin.post("/tenants", {
      slug: "lost",
      name: "Lost",
      dataLocation: "gone-db",
      addCreator: true,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const workspace = await t.admin.post(`/tenants/${made.body.id}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "production",
    });
    expect(workspace.status, JSON.stringify(workspace.body)).toBe(201);
    // Its database is dropped from under it, and nothing in this process holds it open.
    await t.kernel.data.forget("gone-db");
    await gone.drop();
    const refused = await t.admin.post(`/tenants/${made.body.id}/deletion`, { confirm: "lost" });
    expect(refused.status, JSON.stringify(refused.body)).toBe(503);
    expect(refused.body.code).toBe("data_location_unavailable");
    expect((await t.admin.delete("/instance/database-locations/gone-db")).status).toBe(409);
    // The second confirmation says the tables cannot be dropped, and leaves them where they are.
    const done = await t.admin.post(`/tenants/${made.body.id}/deletion`, {
      confirm: "lost",
      tablesLeftBehind: true,
    });
    expect(done.status, JSON.stringify(done.body)).toBe(204);
    const entry = (await t.admin.get("/audit?action=tenant.deleted")).body.items[0];
    expect(JSON.stringify(entry.details)).toContain("gone-db");
    expect((await t.admin.delete("/instance/database-locations/gone-db")).status).toBe(204);
  });

  test("one address that cannot be opened is said on its own row, and the names alone are a light list (INS-14)", async () => {
    const extra = await createTestDatabase();
    try {
      await t.admin.put("/instance/database-locations/good", {
        connectionString: extra.connectionString,
      });
      await t.db
        .insertInto("database_location")
        .values({
          name: "sealed-by-another-key",
          description: "",
          connection_encrypted: Buffer.from("not something this instance sealed at all, no"),
        })
        .execute();
      await t.db
        .insertInto("database_location")
        .values({
          name: "gone",
          description: "",
          connection_encrypted: t.kernel.data.seal(
            "gone",
            "postgres://nobody:nothing@127.0.0.1:1/none",
          ),
        })
        .execute();
      const listed = await t.admin.get("/instance/database-locations");
      expect(listed.status, JSON.stringify(listed.body)).toBe(200);
      const byName = new Map(listed.body.items.map((one: Any) => [one.name, one]));
      expect(byName.get("good")).toMatchObject({ reachable: true, problem: null });
      expect(byName.get("gone")).toMatchObject({ reachable: false });
      expect(byName.get("sealed-by-another-key")).toMatchObject({
        reachable: false,
        host: "",
        problem: "Its address cannot be opened with this instance's master key.",
      });
      const names = await t.admin.get("/instance/database-locations/names");
      expect(names.status, JSON.stringify(names.body)).toBe(200);
      expect(names.body.items.map((one: Any) => one.name)).toEqual([
        "gone",
        "good",
        "sealed-by-another-key",
      ]);
      await t.db
        .deleteFrom("database_location")
        .where("name", "in", ["gone", "sealed-by-another-key"])
        .execute();
      await t.admin.delete("/instance/database-locations/good");
    } finally {
      await extra.drop();
    }
  });

  test("the platform's own database is not a dedicated location, nor is one database under two names (INS-15)", async () => {
    const own = (await sql<{ name: string }>`select current_database() as name`.execute(t.db))
      .rows[0]?.name;
    const extra = await createTestDatabase();
    try {
      const platformUrl = new URL(extra.connectionString);
      platformUrl.pathname = `/${own}`;
      const itself = await t.admin.put("/instance/database-locations/itself", {
        connectionString: platformUrl.toString(),
      });
      expect(itself.status, JSON.stringify(itself.body)).toBe(400);
      expect(itself.body.detail).toMatch(/this instance's own database/i);
      expect(itself.body.detail).not.toMatch(/platform/i);
      expect(
        (await t.admin.get("/instance/database-locations/names")).body.items,
      ).not.toContainEqual(expect.objectContaining({ name: "itself" }));

      expect(
        (
          await t.admin.put("/instance/database-locations/first-name", {
            connectionString: extra.connectionString,
          })
        ).status,
      ).toBe(204);
      // The same address again under its own name is a change of address, and is allowed.
      expect(
        (
          await t.admin.put("/instance/database-locations/first-name", {
            connectionString: extra.connectionString,
          })
        ).status,
      ).toBe(204);
      const twice = await t.admin.put("/instance/database-locations/second-name", {
        connectionString: extra.connectionString,
      });
      expect(twice.status, JSON.stringify(twice.body)).toBe(400);
      expect(twice.body.detail).toMatch(/first-name/);
      await t.admin.delete("/instance/database-locations/first-name");
    } finally {
      await extra.drop();
    }
  });

  test("a location's description changes without its address, and tenants are listed by location (INS-MP9, INS-MP12)", async () => {
    const extra = await createTestDatabase();
    try {
      await t.admin.put("/instance/database-locations/described", {
        connectionString: extra.connectionString,
        description: "for the first client",
      });
      const placed = await t.admin.post("/tenants", {
        slug: "placed-here",
        name: "Placed here",
        dataLocation: "described",
      });
      expect(placed.status, JSON.stringify(placed.body)).toBe(201);
      // Only the words: no address is sent, and it still answers afterwards.
      const edited = await t.admin.put("/instance/database-locations/described", {
        description: "for the second client",
      });
      expect(edited.status, JSON.stringify(edited.body)).toBe(204);
      const row = (await t.admin.get("/instance/database-locations")).body.items.find(
        (one: Any) => one.name === "described",
      );
      expect(row).toMatchObject({
        description: "for the second client",
        reachable: true,
        tenants: 1,
      });
      // A name nobody registered needs an address.
      const unknown = await t.admin.put("/instance/database-locations/never-made", {
        description: "x",
      });
      expect(unknown.status).toBe(400);
      expect(unknown.body.detail).toMatch(/connection string/i);
      const there = await t.admin.get("/tenants?dataLocation=described");
      expect(there.body.items.map((one: Any) => one.slug)).toEqual(["placed-here"]);
      expect((await t.admin.get("/tenants?dataLocation=nowhere")).body.items).toEqual([]);
      await t.admin.post(`/tenants/${placed.body.id}/deletion`, { confirm: "placed-here" });
      await t.admin.delete("/instance/database-locations/described");
    } finally {
      await extra.drop();
    }
  });

  test("an operator registers one, sees whether it answers, and removes it", async () => {
    const extra = await createTestDatabase();
    try {
      const bad = await t.admin.put("/instance/database-locations/spare", {
        connectionString: "mysql://x",
      });
      expect(bad.status).toBe(400);
      const unreachable = await t.admin.put("/instance/database-locations/spare", {
        connectionString: "postgres://nobody:nothing@127.0.0.1:1/none",
      });
      expect(unreachable.status).toBe(400);
      expect(unreachable.body.detail).toContain("could not be prepared");
      expect(
        (
          await t.admin.put("/instance/database-locations/spare", {
            connectionString: extra.connectionString,
            description: "For the next big client",
          })
        ).status,
      ).toBe(204);
      const listed = (await t.admin.get("/instance/database-locations")).body.items;
      expect(listed).toEqual([
        expect.objectContaining({
          name: "spare",
          description: "For the next big client",
          tenants: 0,
          reachable: true,
        }),
      ]);
      expect(JSON.stringify(listed)).not.toContain(
        new URL(extra.connectionString).password || "\u0000",
      );
      const audit = (await t.admin.get("/audit?action=database_location.set")).body.items[0];
      expect(JSON.stringify(audit)).not.toMatch(/postgres:\/\//);
      expect(
        (
          await t.admin.post("/tenants", {
            slug: "initech",
            name: "Initech",
            dataLocation: "nowhere",
          })
        ).status,
      ).toBe(400);
      expect((await t.admin.delete("/instance/database-locations/spare")).status).toBe(204);
      expect((await t.admin.delete("/instance/database-locations/spare")).status).toBe(404);
    } finally {
      await extra.drop();
    }
  });
});

describe("a workspace's settings", () => {
  const make = async (slug: string) =>
    (await alice.post(`/tenants/${tenant}/workspaces`, { slug, name: slug, type: "dev" })).body
      .id as string;

  test("two changes at the same moment are both kept (#1062)", async () => {
    const id = await make("raced");
    for (let round = 0; round < 20; round += 1) {
      await alice.patch(ws(id), { triggersPaused: false });
      const answers = await Promise.all([
        alice.patch(ws(id), { triggersPaused: true }),
        alice.patch(ws(id), { name: `Round ${round}` }),
        alice.patch(ws(id), { concurrencyLimit: round + 1 }),
      ]);
      expect(answers.map((one) => one.status)).toEqual([200, 200, 200]);
      expect((await alice.get(ws(id))).body).toMatchObject({
        triggersPaused: true,
        name: `Round ${round}`,
        concurrencyLimit: round + 1,
      });
    }
  });

  test("a request that names nothing changes nothing", async () => {
    const id = await make("unnamed");
    const before = (await alice.get(ws(id))).body;
    const same = await alice.patch(ws(id), {});
    expect([same.status, same.body]).toEqual([200, before]);
  });

  test("a clone keeps the time zone, the run limits and what is paused by itself (#1057)", async () => {
    const id = await make("paused");
    const deployed = await deploy(
      alice,
      id,
      bundle(
        [
          manifest("table", "orders", { columns: { code: { type: "integer" } } }),
          manifest("model", "sales/agg", { sql: "select count(*) as n from orders" }),
        ],
        "0.5.0",
      ),
    );
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    const reason = "Do not run: it bills";
    expect((await alice.put(`${ws(id)}/models/pauses/sales/agg`, { reason })).status).toBe(204);
    await alice.patch(ws(id), {
      timeZone: "Europe/Berlin",
      modelRunsAtOnce: 1,
      concurrencyLimit: 3,
    });
    const done = await cloned({ slug: "paused-copy", name: "Copy" }, alice, id);
    expect(done.body.status, JSON.stringify(done.body)).toBe("succeeded");
    expect((await alice.get(ws(done.body.workspaceId))).body).toMatchObject({
      timeZone: "Europe/Berlin",
      modelRunsAtOnce: 1,
      concurrencyLimit: 3,
      triggersPaused: true,
    });
    const pausesOf = (workspace: string) =>
      t.db
        .selectFrom("trigger_pause")
        .select(["path", "node_id", "reason", "paused_by", "paused_at"])
        .where("workspace_id", "=", workspace)
        .execute();
    expect(await pausesOf(done.body.workspaceId)).toEqual(await pausesOf(id));
    expect(await pausesOf(id)).toMatchObject([{ path: "sales/agg", reason }]);
  });
});

describe("the list of tenant-owned tables", () => {
  test("names every table in the database, so none is forgotten when a tenant is deleted or exported", async () => {
    const present = (
      await sql<{ name: string }>`
        select table_name as name from information_schema.tables where table_schema = 'public'
          -- A partition is part of its table: the audit log's months are the audit log.
          and table_name not in (select relname from pg_class where relispartition)
        order by 1
      `.execute(t.db)
    ).rows.map((row) => row.name);
    const known = [...OWNED_TABLES.map((entry) => entry.table), ...INSTANCE_TABLES].sort();
    expect(known).toEqual(present);
    // And every table that carries a tenant's ID is one a tenant owns.
    const carrying = (
      await sql<{ name: string }>`
        select table_name as name from information_schema.columns
        where table_schema = 'public' and column_name = 'tenant_id'
          and table_name not in (select relname from pg_class where relispartition)
        order by 1
      `.execute(t.db)
    ).rows.map((row) => row.name);
    const owned = new Set<string>(OWNED_TABLES.map((entry) => entry.table));
    expect(carrying.filter((name) => !owned.has(name) && name !== "data_table")).toEqual([]);
  });

  const exported = () =>
    new Set<string>(
      OWNED_TABLES.filter((entry) => entry.export !== "never").map((entry) => entry.table),
    );

  test("says what an import does with work that was unfinished, for every exported table with a status (#1059)", async () => {
    const found = (
      await sql<{ name: string; allowed: string | null }>`
        select c.table_name as name, (
          select string_agg(pg_get_constraintdef(k.oid), ' ') from pg_constraint k
          where k.contype = 'c' and k.conrelid = format('public.%I', c.table_name)::regclass
            and pg_get_constraintdef(k.oid) like '%(status = ANY%'
        ) as allowed
        from information_schema.columns c
        where c.table_schema = 'public' and c.column_name = 'status' order by 1
      `.execute(t.db)
    ).rows.filter((row) => exported().has(row.name));
    const named = [...Object.keys(CLOSED_ON_IMPORT), ...Object.keys(NOTHING_TO_CLOSE)].sort();
    // A new table with a status is added to one of the two, in kernel/tenancy/tables.ts.
    expect(found.map((row) => row.name)).toEqual(named);
    // And every status of a table that holds work is one that is over, or one an import closes.
    const OVER = new Set(
      "succeeded failed cancelled skipped tests_failed blocked done declined expired".split(" "),
    );
    for (const { name, allowed } of found) {
      const rules = CLOSED_ON_IMPORT[name as keyof typeof CLOSED_ON_IMPORT];
      if (!rules) continue;
      const all = [...(allowed ?? "").matchAll(/'([a-z_]+)'::text/g)].map((one) => one[1] ?? "");
      expect(all.length, name).toBeGreaterThan(0);
      expect(all.filter((one) => !OVER.has(one)).sort(), name).toEqual(
        rules.flatMap((rule) => rule.open).sort(),
      );
    }
  });

  test("says what an import does with a row of someone the export does not list, for every exported table that names a member (#1061)", async () => {
    const naming = (
      await sql<{ name: string }>`
        select distinct conrelid::regclass::text as name from pg_constraint
        where contype = 'f' and confrelid in ('member'::regclass, 'tenant_member'::regclass)
        order by 1
      `.execute(t.db)
    ).rows.map((row) => row.name);
    expect(naming.filter((name) => exported().has(name))).toEqual(Object.keys(OF_A_MEMBER).sort());
  });
});

describe("large clones", () => {
  test("a clone with many rows copies them all, a page at a time", async () => {
    // 12,000 more rows in the console-made table: more than two pages.
    for (let batch = 0; batch < 12; batch += 1) {
      const rows = Array.from({ length: 1000 }, (_, n) => ({ label: `row ${batch * 1000 + n}` }));
      const added = await alice.post(`${ws(shop)}/rows/scratch`, { rows });
      expect(added.status, JSON.stringify(added.body).slice(0, 300)).toBeLessThan(300);
    }
    const done = await cloned({ slug: "shop-big", name: "Shop big", withData: true });
    expect(done.body.status, JSON.stringify(done.body)).toBe("succeeded");
    const tables = (await alice.get(`${ws(done.body.workspaceId)}/tables`)).body.items;
    const scratch = tables.find((table: Any) => table.name === "scratch");
    expect(scratch.rowCount).toBe(12_001);
    expect(done.body.report.rows).toBeGreaterThanOrEqual(12_001);
  }, 120_000);

  test("a clone with data waits while another copies its rows, then goes ahead", async () => {
    // Another clone, holding the one turn to copy rows.
    const holder = (
      await sql<{ id: string }>`
        insert into workspace_clone (id, tenant_id, source_workspace_id, workspace_id, status,
          with_data, safe, created_by_type)
        values (gen_random_uuid(), ${tenant}, gen_random_uuid(), gen_random_uuid(), 'running',
          true, true, 'member')
        returning id
      `.execute(t.db)
    ).rows[0]?.id as string;
    const asked = await alice.post(`${ws(shop)}/clones`, {
      slug: "shop-waits",
      name: "Shop waits",
      withData: true,
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    expect(asked.body.status).toBe("queued");
    await sleep(2500);
    const waiting = await alice.get(`/tenants/${tenant}/workspace-clones/${asked.body.id}`);
    expect(waiting.body.status).toBe("queued");

    await sql`update workspace_clone set status = 'succeeded' where id = ${holder}`.execute(t.db);
    let status = "queued";
    for (let i = 0; i < 200 && (status === "queued" || status === "running"); i++) {
      await sleep(100);
      status = (await alice.get(`/tenants/${tenant}/workspace-clones/${asked.body.id}`)).body
        .status;
    }
    expect(status).toBe("succeeded");
  }, 60_000);
});

describe("what a copy with safety off asks", () => {
  let pat: Client;
  let patId: string;
  const roleId = async (name: string) =>
    (
      await t.db
        .selectFrom("role")
        .select("id")
        .where("name", "=", name)
        .where("builtin", "=", true)
        .executeTakeFirstOrThrow()
    ).id;
  const bindAtShop = async (role: string) =>
    (
      await alice.post(`/tenants/${tenant}/bindings`, {
        workspaceId: shop,
        principalType: "member",
        principalId: patId,
        roleId: role,
      })
    ).body.id as string;

  beforeAll(async () => {
    // Pat may make workspaces in the tenant, and in production may change its secrets and
    // connections, as a developer may, but may not promote there nor bind its data sources.
    patId = (
      await alice.post(`/tenants/${tenant}/members`, {
        email: "pat@acme.example",
        name: "Pat",
        password: PASSWORD,
      })
    ).body.id;
    const maker = await alice.post(`/tenants/${tenant}/roles`, {
      name: "workspace_maker",
      permissions: ["workspace:read", "workspace:write"],
    });
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: patId,
      roleId: maker.body.id,
    });
    await bindAtShop(await roleId("developer"));
    pat = await t.signIn("pat@acme.example", PASSWORD);
  });

  test("copying production with Safety off needs promotion rights there", async () => {
    const refused = await pat.post(`${ws(shop)}/clones`, {
      slug: "pat-live",
      name: "Pat live",
      safe: false,
    });
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect(JSON.stringify(refused.body)).toContain("promotion:write");
    expect(
      (await alice.get(`/tenants/${tenant}/workspaces`)).body.items.map((w: Any) => w.slug),
    ).not.toContain("pat-live");
    // With safety on, the copy holds no credential, and the same person may make it.
    const safe = await cloned({ slug: "pat-safe", name: "Pat safe" }, pat);
    expect(safe.body.status, JSON.stringify(safe.body)).toBe("succeeded");
  });

  test("a copy brings data-source passwords only for someone who may bind them", async () => {
    // Now Pat may promote to production, but still may not bind its data sources.
    await bindAtShop(await roleId("deployer"));
    const refused = await pat.post(`${ws(shop)}/clones`, {
      slug: "pat-no-sources",
      name: "Pat no sources",
      safe: false,
    });
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect(JSON.stringify(refused.body)).toContain("data_source:write");

    // Once Pat may bind them, the copy brings them with their passwords.
    const binder = await alice.post(`/tenants/${tenant}/roles`, {
      name: "source_binder",
      permissions: ["data_source:write"],
    });
    const binding = await bindAtShop(binder.body.id);
    const done = await cloned({ slug: "pat-live", name: "Pat live", safe: false }, pat);
    expect(done.body.status, JSON.stringify(done.body)).toBe("succeeded");
    expect(done.body.report).toMatchObject({ dataSources: 1, secrets: 1, connections: 1 });
    expect(
      (await alice.get(`${ws(done.body.workspaceId)}/data-source-bindings`)).body.items[0],
    ).toMatchObject({ bound: true, hasPassword: true });

    // The copying asks again when it starts: a copy waiting its turn, by someone who may no
    // longer bind data sources when the turn comes, copies nothing.
    const holder = (
      await sql<{ id: string }>`
        insert into workspace_clone (id, tenant_id, source_workspace_id, workspace_id, status,
          with_data, safe, created_by_type)
        values (gen_random_uuid(), ${tenant}, gen_random_uuid(), gen_random_uuid(), 'running',
          true, true, 'member')
        returning id
      `.execute(t.db)
    ).rows[0]?.id as string;
    const asked = await pat.post(`${ws(shop)}/clones`, {
      slug: "pat-later",
      name: "Pat later",
      withData: true,
      safe: false,
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    expect(asked.body.status).toBe("queued");
    expect((await alice.delete(`/tenants/${tenant}/bindings/${binding}`)).status).toBe(204);
    await sql`update workspace_clone set status = 'succeeded' where id = ${holder}`.execute(t.db);
    let later: Any = asked.body;
    for (let i = 0; i < 200 && (later.status === "queued" || later.status === "running"); i++) {
      await sleep(100);
      later = (await alice.get(`/tenants/${tenant}/workspace-clones/${asked.body.id}`)).body;
    }
    expect(later.status).toBe("failed");
    expect(later.error).toBe("This needs the data_source:write permission.");
    expect(
      (await alice.get(`${ws(later.workspaceId)}/data-source-bindings`)).body.items,
    ).not.toContainEqual(expect.objectContaining({ hasPassword: true }));
  }, 60_000);

  test("a failed copy shows plain words", async () => {
    const source = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "unreadable",
        name: "Unreadable",
        type: "dev",
      })
    ).body.id as string;
    await alice.put(`${ws(source)}/secrets/TOKEN`, { value: "a value" });
    // A stored value that no key opens: copying it stops the clone.
    await t.db
      .updateTable("secret")
      .set({ ciphertext: Buffer.from("not a sealed value") })
      .where("workspace_id", "=", source)
      .execute();
    const done = await cloned(
      { slug: "unreadable-copy", name: "Copy", safe: false },
      alice,
      source,
    );
    expect(done.body.status).toBe("failed");
    expect(done.body.error).toBe(
      "An unexpected error stopped it. The instance's log has the details.",
    );
  });
});

describe("guards", () => {
  test("every change by a principal went through the write path, and every new route was exercised", () => {
    expect(
      t.unaudited.filter((route) => !/\/rows?\//.test(route)),
      JSON.stringify(t.unaudited),
    ).toEqual([]);
    expect(
      t.unexercised((route) =>
        /\/(promotions?(-preview)?|clones|deletion|database-locations(\/:name)?|workspaces\/:w)$/.test(
          route,
        ),
      ),
    ).toEqual([]);
  });
});

describe("deleting a production workspace", () => {
  test("nobody may until given the permission by name, and then it goes with what it held", async () => {
    const made = await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "retired-prod",
      name: "Retired",
      type: "production",
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const gone = made.body.id as string;
    const address = `/tenants/${tenant}/workspaces/${gone}?confirm=retired-prod`;

    // Alice administers the tenant: every permission a wildcard gives, and not this one.
    expect((await alice.delete(address)).status).toBe(403);
    // Nor an operator, who has no standing in a tenant that has not let them in.
    expect((await t.admin.delete(address)).status).toBe(404);
    // A role cannot be given it by a wildcard on its kind either.
    // The roles are written straight into the table: a tenant administrator holds no permission
    // that is given only by its own name, so cannot write one into a role by the API since the
    // rule that nobody gives what they do not hold (phase 35, round three; open question).
    const roleWith = async (name: string, permissions: string[]) => {
      const id = newId();
      await t.db
        .insertInto("role")
        .values({ id, tenant_id: tenant, workspace_id: null, name, description: "", permissions })
        .execute();
      return { body: { id } };
    };
    const bindTo = (memberId: string, roleId: string, workspaceId: string | null) =>
      t.db
        .insertInto("binding")
        .values({
          id: newId(),
          scope_type: workspaceId ? "workspace" : "tenant",
          tenant_id: tenant,
          workspace_id: workspaceId,
          principal_type: "member",
          principal_id: memberId,
          role_id: roleId,
        })
        .execute();
    const wide = await roleWith("wide", ["workspace_production:*", "workspace:*"]);
    const me = (await alice.get("/me")).body.principal.id as string;
    await bindTo(me, wide.body.id, null);
    expect((await alice.delete(address)).status).toBe(403);

    // By name, it is given, and the giving is in the audit log.
    const named = await roleWith("production_remover", ["workspace_production:write"]);
    await bindTo(me, named.body.id, gone);
    // Given at that workspace, it reaches no other production workspace.
    expect((await alice.delete(`${ws(shop)}?confirm=shop`)).status).toBe(403);
    // The slug is still asked for.
    expect((await alice.delete(address.replace("retired-prod", "wrong"))).status).toBe(400);
    expect((await alice.delete(address)).status).toBe(204);
    expect((await alice.get(`/tenants/${tenant}/workspaces/${gone}`)).status).toBe(404);
    const entry = await t.db
      .selectFrom("audit_entry")
      .select(["action", "details"])
      .where("action", "=", "workspace.deleted")
      .where("target_id", "=", gone)
      .executeTakeFirstOrThrow();
    expect(entry.details).toMatchObject({ slug: "retired-prod", type: "production" });
  });
});

describe("a direct write to a production workspace's resources", () => {
  const resourceBody = {
    kind: "variable",
    schemaVersion: 1,
    ownership: "ui",
    body: { default: "1" },
  };

  test("is refused for a member who may not promote, and allowed for one who may (REL-01)", async () => {
    const roles = Object.fromEntries(
      (
        await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
      ).map((role) => [role.name, role.id]),
    );
    const dev1 = await alice.post(`/tenants/${tenant}/members`, {
      email: "rel01@acme.example",
      name: "Rel",
      password: PASSWORD,
    });
    await alice.post(`/tenants/${tenant}/bindings`, {
      workspaceId: prod,
      principalType: "member",
      principalId: dev1.body.id,
      roleId: roles.developer,
    });
    const developer = await t.signIn("rel01@acme.example", PASSWORD);
    const url = `${ws(prod)}/resources/direct-write`;

    // The developer may write resources in production by role, yet production is not theirs.
    const refused = await developer.put(url, resourceBody);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("production_workspace");
    expect((await alice.get(url)).status).toBe(404);

    // Someone who may promote there may still write, and delete, directly.
    expect((await alice.put(url, resourceBody)).status).toBe(201);
    expect((await developer.delete(url)).status).toBe(409);
    expect((await alice.get(url)).status).toBe(200);
    expect((await alice.delete(url)).status).toBe(204);
  });

  test("a code-managed resource there is changed by a deploy only, by anyone (REL-01)", async () => {
    // Put there by a deploy, as a promotion does.
    const code = bundle([manifest("variable", "from-code", { default: "1" })]);
    expect((await deploy(alice, prod, code)).status).toBe(201);
    const url = `${ws(prod)}/resources/from-code`;
    expect((await alice.get(url)).body.ownership).toBe("code");
    const refusals = [
      await alice.put(url, { ...resourceBody, ownership: "code", body: { default: "2" } }),
      await alice.put(url, resourceBody), // takes over a code path
      await alice.put(`${ws(prod)}/resources/new-code`, { ...resourceBody, ownership: "code" }),
      await alice.delete(url),
    ];
    for (const refused of refusals) {
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe("production_workspace");
      expect(refused.body.detail).toContain("by a deploy");
    }
    expect((await alice.get(url)).body.ownership).toBe("code");
    expect((await alice.get(`${ws(prod)}/resources/new-code`)).status).toBe(404);
  });
});
