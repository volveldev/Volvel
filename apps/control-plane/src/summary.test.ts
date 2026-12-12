import { sql } from "@volvel/db";
import { type Bundle, type BundleManifest, bundleDigest, formatFor } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";

let t: TestApp;
let tenant: string;
let dev: string;
let prod: string;
let alice: Client; // tenant admin
let mia: Client; // app maintainer: reads the workspace, not its runs
let roles: Record<string, string>;

const ws = (id = dev) => `/tenants/${tenant}/workspaces/${id}`;

function bundle(): Bundle {
  const manifests: BundleManifest[] = [
    {
      kind: "script",
      schemaVersion: 1,
      path: "orders/sync",
      ownership: "code",
      body: {
        entry: "sync",
        input: { type: "object" },
        output: { type: "object" },
        timeoutSeconds: 30,
        retries: { limit: 0, delaySeconds: 0, backoff: false },
        uses: { connections: ["erp"], secrets: [], variables: [], sources: ["warehouse"] },
      },
    },
    {
      kind: "data_source",
      schemaVersion: 1,
      path: "warehouse",
      ownership: "code",
      body: { connector: "postgres" },
    },
    {
      kind: "query",
      schemaVersion: 1,
      path: "reports/n",
      ownership: "code",
      body: { sql: "select 1 as n" },
    },
    {
      kind: "dashboard",
      schemaVersion: 3,
      path: "boards/mine",
      ownership: "code",
      body: {
        title: "Mine",
        widgets: [
          {
            id: "n",
            type: "core/table",
            at: { x: 0, y: 0, w: 12, h: 6 },
            data: { rows: { source: { query: "reports/n" } } },
          },
        ],
      },
    },
    {
      kind: "connection",
      schemaVersion: 1,
      path: "erp",
      ownership: "code",
      body: { connector: "http", description: "The ERP" },
    },
  ];
  const unsigned = {
    formatVersion: formatFor(1, manifests),
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "export const sync = { execute: async () => ({}) };\n",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

async function member(email: string, role: string, at: Record<string, string>) {
  const made = await alice.post(`/tenants/${tenant}/members`, {
    email,
    name: email,
    password: PASSWORD,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const bound = await alice.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: made.body.id,
    roleId: roles[role],
    ...at,
  });
  expect(bound.status, JSON.stringify(bound.body)).toBe(201);
  return t.signIn(email, PASSWORD);
}

beforeAll(async () => {
  t = await startTestApp();
  roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "acme", name: "Acme" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const made = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "Alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: made.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);

  prod = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "orders",
      name: "Orders",
      type: "production",
    })
  ).body.id;
  const made2 = await alice.post(`/tenants/${tenant}/workspaces`, {
    slug: "orders-dev",
    name: "Orders dev",
    type: "dev",
    linkedWorkspaceId: prod,
  });
  expect(made2.status, JSON.stringify(made2.body)).toBe(201);
  dev = made2.body.id;
  mia = await member("mia@acme.example", "app_maintainer", { workspaceId: dev });
});
afterAll(async () => {
  await t?.stop();
});

describe("a workspace's summary", () => {
  test("an empty workspace has nothing to report", async () => {
    const summary = await alice.get(`${ws()}/summary`);
    expect(summary.status, JSON.stringify(summary.body)).toBe(200);
    expect(summary.body).toMatchObject({
      drafts: 0,
      failedRuns: { count: 0 },
      unboundConnections: 0,
      approvalsWaiting: 0,
      version: null,
      linked: { id: prod, name: "Orders", type: "production", version: null, same: false },
    });
  });

  test("counts drafts, connections with nothing bound, failed runs, and whether production runs the same", async () => {
    const uploaded = await alice.post(`${ws()}/bundles`, bundle());
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    // A deploy needs every connection bound. Bind it, deploy, then take the binding away.
    const bound = await alice.put(`${ws()}/connection-bindings/erp`, {
      config: { baseUrl: "https://erp.example.test" },
    });
    expect(bound.status, JSON.stringify(bound.body)).toBeLessThan(300);
    const deployed = await alice.post(`${ws()}/deployments`, { bundleId: uploaded.body.id });
    expect(deployed.status, JSON.stringify(deployed.body)).toBeLessThan(300);
    expect((await alice.delete(`${ws()}/connection-bindings/erp`)).status).toBeLessThan(300);
    const draft = await alice.put(`${ws()}/drafts/orders/note`, {
      kind: "variable",
      schemaVersion: 1,
      body: { description: "A note" },
    });
    expect(draft.status, JSON.stringify(draft.body)).toBeLessThan(300);

    // A failed run of the deployed script, as a worker would have left it.
    const active = await t.db
      .selectFrom("workspace")
      .innerJoin("bundle", "bundle.id", "workspace.active_bundle_id")
      .innerJoin("resource", "resource.workspace_id", "workspace.id")
      .select(["bundle.id as bundle", "resource.id as resource"])
      .where("workspace.id", "=", dev)
      .where("resource.path", "=", "orders/sync")
      .executeTakeFirstOrThrow();
    await sql`
      insert into run (id, tenant_id, workspace_id, resource_id, script_path, bundle_id, status,
        max_attempts, trigger_type, trigger_detail, started_by_type, idempotency_key, finished_at)
      values (gen_random_uuid(), ${tenant}, ${dev}, ${active.resource}, 'orders/sync', ${active.bundle},
        'failed', 1, 'manual', '{}', 'system', gen_random_uuid()::text, now())
    `.execute(t.db);

    const summary = (await alice.get(`${ws()}/summary`)).body;
    expect(summary.drafts).toBe(1);
    expect(summary.unboundConnections).toBe(1);
    expect(summary.failedRuns.count).toBe(1);
    expect(summary.version).toBe(1);
    expect(summary.linked.same).toBe(false);
  });

  test("a count the caller may not read is null, not zero", async () => {
    const summary = await mia.get(`${ws()}/summary`);
    expect(summary.status, JSON.stringify(summary.body)).toBe(200);
    expect(summary.body.failedRuns.count).toBeNull();
    expect(summary.body.unboundConnections).toBeNull();
    expect(summary.body.drafts).toBeNull();
  });
});

describe("who may edit what is built here", () => {
  test("a tenant admin may in a dev workspace and not in production; a viewer may in neither", async () => {
    const mine = await alice.get(`${ws()}/summary`);
    expect(mine.body).toMatchObject({ mayAuthor: true, authorBlockedBy: null });
    const inProduction = await alice.get(`${ws(prod)}/summary`);
    expect(inProduction.body).toMatchObject({ mayAuthor: false, authorBlockedBy: "production" });
    const viewer = await member("vera@acme.example", "viewer", { workspaceId: dev });
    const theirs = await viewer.get(`${ws()}/summary`);
    expect(theirs.status, JSON.stringify(theirs.body)).toBe(200);
    expect(theirs.body).toMatchObject({ mayAuthor: false, authorBlockedBy: "permission" });
    // Their draft read is refused in a sentence, not a phrase.
    const draft = await viewer.get(`${ws()}/interfaces/none?draft=1`);
    expect(draft.status).toBe(403);
    expect(draft.body.detail).not.toMatch(/needs the to /);
  });
});

describe("who uses what", () => {
  test("a connection is used by the script that declares it", async () => {
    const found = await alice.get(`${ws()}/references?kind=connection&name=erp`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body.items).toEqual([
      {
        target: { kind: "connection", name: "erp" },
        by: { kind: "script", path: "orders/sync" },
        how: "calls it",
      },
    ]);
    expect((await alice.get(`${ws()}/references?kind=secret`)).body.items).toEqual([]);
  });

  test("a query is used by the dashboard that shows it, and a data source by the script that reads it (REL-MP7)", async () => {
    const query = await alice.get(`${ws()}/references?kind=query&name=reports/n`);
    expect(query.body.items).toEqual([
      {
        target: { kind: "query", name: "reports/n" },
        by: { kind: "dashboard", path: "boards/mine" },
        how: "shows its rows",
      },
    ]);
    const source = await alice.get(`${ws()}/references?kind=data_source&name=warehouse`);
    expect(source.body.items).toEqual([
      {
        target: { kind: "data_source", name: "warehouse" },
        by: { kind: "script", path: "orders/sync" },
        how: "reads and writes it",
      },
    ]);
  });
});

describe("small things the console shows", () => {
  test("a key keeps its last four characters, a service account says what it is for, and where a member was is remembered", async () => {
    const account = await alice.post(`/tenants/${tenant}/service-accounts`, {
      name: "ci",
      description: " Deploys from CI ",
    });
    expect(account.body.description).toBe("Deploys from CI");
    const changed = await alice.patch(`/tenants/${tenant}/service-accounts/${account.body.id}`, {
      description: "Deploys from CI and nightly ",
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.description).toBe("Deploys from CI and nightly");
    const key = await alice.post(
      `/tenants/${tenant}/service-accounts/${account.body.id}/api-keys`,
      {
        name: "main",
      },
    );
    expect(key.status, JSON.stringify(key.body)).toBe(201);
    expect(key.body.suffix).toBe(key.body.token.slice(-4));
    expect(key.body.token.startsWith(key.body.prefix)).toBe(true);

    const remembered = await alice.put("/me/recent", { tenantId: tenant, workspaceId: dev });
    expect(remembered.status, JSON.stringify(remembered.body)).toBe(204);
    expect((await alice.get("/me/recent")).body.items).toEqual([
      expect.objectContaining({ tenantId: tenant, workspaceId: dev }),
    ]);
    // A workspace of another tenant is not kept against this one.
    await alice.put("/me/recent", {
      tenantId: tenant,
      workspaceId: "00000000-0000-7000-8000-00000000beef",
    });
    expect((await alice.get("/me/recent")).body.items[0].workspaceId).toBeNull();
  });

  test("moving between workspaces is remembered but leaves no audit entry", async () => {
    const audited = async () =>
      Number(
        (
          await t.kernel.db
            .selectFrom("audit_entry")
            .select((eb) => eb.fn.countAll().as("n"))
            .where("tenant_id", "=", tenant)
            .executeTakeFirstOrThrow()
        ).n,
      );
    const before = await audited();
    for (let i = 0; i < 10; i += 1) {
      const moved = await alice.put("/me/recent", {
        tenantId: tenant,
        workspaceId: i % 2 === 0 ? dev : prod,
      });
      expect(moved.status, JSON.stringify(moved.body)).toBe(204);
    }
    expect(await audited()).toBe(before);
    expect((await alice.get("/me/recent")).body.items[0].workspaceId).toBe(prod);
  });

  test("only the listed preference routes may write without an audit entry", async () => {
    const { default: Fastify } = await import("fastify");
    const { installAccessControl, PREFERENCE_ROUTES } = await import("./kernel/http.js");
    expect([...PREFERENCE_ROUTES]).toEqual([
      "PUT /api/v1/me/recent",
      "PUT /api/v1/me/recent-items",
      "PUT /api/v1/me/preferences/:key",
      "DELETE /api/v1/me/preferences/:key",
      "POST /api/v1/me/views",
      "PATCH /api/v1/me/views/:id",
      "DELETE /api/v1/me/views/:id",
      // An app's end user, or a member in an app, keeps their own settings the same way (#731).
      "PUT /api/v1/tenants/:t/session/preferences/:key",
      "DELETE /api/v1/tenants/:t/session/preferences/:key",
      // A person's own conversations with the assistant (#261).
      "POST /api/v1/tenants/:t/assistant/conversations",
      "PATCH /api/v1/tenants/:t/assistant/conversations/:id",
      "DELETE /api/v1/tenants/:t/assistant/conversations/:id",
      "DELETE /api/v1/tenants/:t/assistant/conversations",
      // The assistant's replies keep the person's messages the same way. A change it makes is a
      // tool's, through the write path, audited as the person (#262).
      "POST /api/v1/tenants/:t/assistant/conversations/:id/messages",
      "POST /api/v1/tenants/:t/assistant/conversations/:id/actions/:actionId",
      "POST /api/v1/tenants/:t/assistant/conversations/:id/actions/:actionId/undo",
      "POST /api/v1/tenants/:t/assistant/conversations/:id/stop",
      "POST /api/v1/tenants/:t/assistant/conversations/:id/seen",
    ]);
    const app = Fastify();
    const build = async () => {
      await app.register(
        async (api) => {
          installAccessControl(api, t.kernel);
          api.put(
            "/me/other",
            { config: { access: { kind: "signed-in" }, preference: true } },
            async () => null,
          );
        },
        { prefix: "/api/v1" },
      );
      await app.ready();
    };
    await expect(build()).rejects.toThrow(/may not write without an audit entry/);
  });
});

describe("worker pools", () => {
  test("a pool is made, shown with what serves it, and kept while a credential serves it", async () => {
    const made = await alice.post(`/tenants/${tenant}/worker-pools`, {
      name: "client-lan",
      description: "Inside the client's network",
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(
      (await alice.post(`/tenants/${tenant}/worker-pools`, { name: "client-lan" })).status,
    ).toBe(409);
    // The queue of scripts that name no pool is shown as "default": a pool called that would
    // make two alike (GOV-38).
    const reserved = await alice.post(`/tenants/${tenant}/worker-pools`, { name: "default" });
    expect(reserved.status).toBe(400);
    expect(reserved.body.detail).toContain("default");
    expect(
      (
        await alice.post(`/tenants/${tenant}/worker-credentials`, {
          name: "d-1",
          pool: "default",
        })
      ).status,
    ).toBe(400);
    const credential = await alice.post(`/tenants/${tenant}/worker-credentials`, {
      name: "lan-1",
      pool: "client-lan",
    });
    expect(credential.status, JSON.stringify(credential.body)).toBe(201);
    // A credential for a pool not made yet makes it.
    await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "dock-1", pool: "dock" });
    const pools = (await alice.get(`/tenants/${tenant}/worker-pools`)).body.items;
    expect(pools[0]).toMatchObject({ id: null, name: null });
    expect(pools.find((one: { name: string }) => one.name === "client-lan")).toMatchObject({
      description: "Inside the client's network",
      credentials: 1,
      online: 0,
      lastSeenAt: null,
    });
    expect(pools.some((one: { name: string }) => one.name === "dock")).toBe(true);
    expect((await alice.delete(`/tenants/${tenant}/worker-pools/${made.body.id}`)).status).toBe(
      409,
    );
    await alice.delete(`/tenants/${tenant}/worker-credentials/${credential.body.id}`);
    expect((await alice.delete(`/tenants/${tenant}/worker-pools/${made.body.id}`)).status).toBe(
      204,
    );
  });
});

describe("a tenant's summary", () => {
  test("counts workspaces and members, and nothing to fix", async () => {
    const summary = await alice.get(`/tenants/${tenant}/summary`);
    expect(summary.status, JSON.stringify(summary.body)).toBe(200);
    expect(summary.body).toMatchObject({
      workspaces: 2,
      approvalsWaiting: 0,
      domainsToFix: 0,
      workersOnline: 0,
      operatorAccessActive: 0,
      members: 3,
    });
  });
});
