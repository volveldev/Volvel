import { newId, sql } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { mutate, type Trx } from "./kernel/audit.js";
import { check, explainAccess, grants, reaches } from "./kernel/authorize.js";
import { promote } from "./kernel/execution/promote.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";

let t: TestApp;
let tenant: string;
let dev: string;
let prod: string;
let alice: Client; // tenant admin: may promote
let dave: Client; // developer: may not
let daveId: string;
let roles: Record<string, string>;

const ws = (id = dev) => `/tenants/${tenant}/workspaces/${id}`;
const variable = (path: string, description: string) =>
  alice.put(`${ws()}/drafts/${path}`, {
    kind: "variable",
    schemaVersion: 1,
    body: { description },
  });
const deployDev = async () => {
  const deployed = await alice.post(`${ws()}/changes/deploy`, {});
  expect(deployed.status, JSON.stringify(deployed.body)).toBeLessThan(300);
};

/** Asks for something while `change` is written and not yet committed: it is, once the request waits for it. */
async function meanwhile<T>(
  change: (trx: Trx) => { execute: () => Promise<unknown> },
  ask: () => PromiseLike<T>,
): Promise<T> {
  let asked: Promise<T> | undefined;
  await t.db.transaction().execute(async (trx) => {
    await change(trx).execute();
    asked = Promise.resolve(ask());
    await expect
      .poll(
        async () =>
          (
            await sql<{ n: number }>`
              select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'
            `.execute(t.db)
          ).rows[0]?.n,
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
  });
  return asked as Promise<T>;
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
  const member = async (email: string, role: string) => {
    const created = await t.admin.post(`/tenants/${tenant}/members`, {
      email,
      name: email.split("@")[0],
      password: PASSWORD,
    });
    await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: created.body.id,
      roleId: roles[role],
    });
    return { client: await t.signIn(email, PASSWORD), id: created.body.id as string };
  };
  alice = (await member("alice@acme.example", "tenant_admin")).client;
  const developer = await member("dave@acme.example", "developer");
  dave = developer.client;
  daveId = developer.id;
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  prod = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "prod",
      name: "Production",
      type: "production",
    })
  ).body.id;
  await alice.patch(ws(dev), { linkedWorkspaceId: prod });
  await variable("orders/size", "How many");
  await variable("orders/tone", "How it sounds");
  await deployDev();
  expect((await alice.post(`${ws()}/promotions`, {})).status).toBe(201);
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

describe("asking for a promotion", () => {
  let asked: string;

  test("one who may not promote is told so, and asks; the promoter sees it waiting", async () => {
    await variable("orders/size", "How many, at most");
    await deployDev();
    const preview = (await dave.get(`${ws()}/promotion-preview`)).body;
    expect(preview).toMatchObject({ canPromote: false, request: null });
    expect((await alice.get(`${ws()}/promotion-preview`)).body.canPromote).toBe(true);
    // Promoting directly is refused, as before.
    expect((await dave.post(`${ws()}/promotions`, {})).status).toBe(403);

    const request = await dave.post(`${ws()}/promotion-requests`, { note: "The new size limit" });
    expect(request.status, JSON.stringify(request.body)).toBe(201);
    asked = request.body.id;
    expect(request.body).toMatchObject({
      status: "pending",
      note: "The new size limit",
      source: { id: dev, name: "Dev" },
      target: { id: prod, name: "Production" },
      requestedBy: { type: "member", name: "dave" },
      mine: true,
      mayDecide: false,
    });
    expect((await dave.get(`${ws()}/promotion-preview`)).body.request).toMatchObject({
      id: asked,
      status: "pending",
    });
    // A second developer, who may not decide, sees neither the request nor its note (REL-02).
    const eve = await alice.post(`/tenants/${tenant}/members`, {
      email: "eve@acme.example",
      name: "eve",
      password: PASSWORD,
    });
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: eve.body.id,
      roleId: roles.developer,
    });
    const eveClient = await t.signIn("eve@acme.example", PASSWORD);
    expect((await eveClient.get(`${ws()}/promotion-preview`)).body).toMatchObject({
      canPromote: false,
      request: null,
    });
    expect((await eveClient.get(`/tenants/${tenant}/promotion-requests`)).body.items).toEqual([]);
    // The one who may decide sees it, as someone else's.
    expect((await alice.get(`${ws()}/promotion-preview`)).body.request).toMatchObject({
      id: asked,
      mine: false,
    });
    // The promoter's summary counts it, and their list has it to decide.
    expect((await alice.get(`/tenants/${tenant}/summary`)).body.promotionRequests).toBe(1);
    expect((await dave.get(`/tenants/${tenant}/summary`)).body.promotionRequests).toBeNull();
    const waiting = (await alice.get(`/tenants/${tenant}/promotion-requests?status=pending`)).body
      .items;
    expect(waiting).toEqual([expect.objectContaining({ id: asked, mayDecide: true, mine: false })]);
    // One who may promote asks no one.
    expect((await alice.post(`${ws()}/promotion-requests`, {})).status).toBe(409);
  });

  test("asking again replaces it; the one who asked may withdraw it, and no one else", async () => {
    const again = await dave.post(`${ws()}/promotion-requests`, { note: "With the tone too" });
    const replaced = await t.db
      .selectFrom("promotion_request")
      .select("status")
      .where("id", "=", asked)
      .executeTakeFirstOrThrow();
    expect(replaced.status).toBe("superseded");
    expect(
      (await alice.delete(`/tenants/${tenant}/promotion-requests/${again.body.id}`)).status,
    ).toBe(404);
    expect(
      (await dave.delete(`/tenants/${tenant}/promotion-requests/${again.body.id}`)).status,
    ).toBe(204);
    expect(
      (await dave.delete(`/tenants/${tenant}/promotion-requests/${again.body.id}`)).status,
    ).toBe(409);
    asked = (await dave.post(`${ws()}/promotion-requests`, { note: "Third time" })).body.id;
  });

  test("is decided by a promoter: what was asked for is promoted, though dev moved on since", async () => {
    // Dev deploys again after asking: the request still names what it asked for.
    const pinned = (await alice.get(`/tenants/${tenant}/promotion-requests?status=pending`)).body
      .items[0];
    await variable("orders/tone", "How it sounds, later");
    await deployDev();
    const moved = (await alice.get(`/tenants/${tenant}/promotion-requests?status=pending`)).body
      .items[0];
    expect(moved.sourceVersionNow).toBeGreaterThan(moved.version);

    const preview = await alice.get(`/tenants/${tenant}/promotion-requests/${asked}/preview`);
    expect(preview.body).toMatchObject({ possible: true, bundle: { version: pinned.version } });
    // A developer cannot decide it, and declining needs a reason.
    expect(
      (
        await dave.post(`/tenants/${tenant}/promotion-requests/${asked}/decision`, {
          decision: "promote",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await alice.post(`/tenants/${tenant}/promotion-requests/${asked}/decision`, {
          decision: "decline",
        })
      ).status,
    ).toBe(400);

    const decided = await alice.post(`/tenants/${tenant}/promotion-requests/${asked}/decision`, {
      decision: "promote",
    });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    expect(decided.body).toMatchObject({
      status: "promoted",
      decidedBy: { name: "alice", text: "alice decided" },
    });
    // Production runs the bundle asked for, not the one dev runs now.
    const prodNow = (await alice.get(`${ws(prod)}/resources/orders/tone`)).body;
    expect(prodNow.body.description).toBe("How it sounds");
    expect((await alice.get(`${ws(prod)}/resources/orders/size`)).body.body.description).toBe(
      "How many, at most",
    );
    expect(
      (
        await alice.post(`/tenants/${tenant}/promotion-requests/${asked}/decision`, {
          decision: "promote",
        })
      ).status,
    ).toBe(409);
    expect((await dave.get(`${ws()}/promotion-preview`)).body.request).toMatchObject({
      status: "promoted",
      decidedBy: { name: "alice" },
    });
  });

  test("a request decided while its withdrawal waits stays decided (#1085)", async () => {
    const request = (await dave.post(`${ws()}/promotion-requests`, {})).body.id;
    // The withdrawal reads the request while it waits for a decision, and writes after it has one.
    const withdrawn = await meanwhile(
      (trx) =>
        trx.updateTable("promotion_request").set({ status: "promoted" }).where("id", "=", request),
      () => dave.delete(`/tenants/${tenant}/promotion-requests/${request}`),
    );
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(409);
    const kept = await t.db
      .selectFrom("promotion_request")
      .select("status")
      .where("id", "=", request)
      .executeTakeFirstOrThrow();
    expect(kept.status).toBe("promoted");
  });

  test("a declined request says why, to the one who asked", async () => {
    const request = (await dave.post(`${ws()}/promotion-requests`, {})).body.id;
    const declined = await alice.post(`/tenants/${tenant}/promotion-requests/${request}/decision`, {
      decision: "decline",
      comment: "Wait for Monday",
    });
    expect(declined.body).toMatchObject({ status: "declined", comment: "Wait for Monday" });
    expect((await dave.get(`/tenants/${tenant}/promotion-requests`)).body.items[0]).toMatchObject({
      id: request,
      status: "declined",
      comment: "Wait for Monday",
    });
    const audit = await t.db
      .selectFrom("audit_entry")
      .select("action")
      .where("action", "like", "promotion.%")
      .execute();
    expect(new Set(audit.map((entry) => entry.action))).toEqual(
      new Set([
        "promotion.requested",
        "promotion.request_withdrawn",
        "promotion.request_promoted",
        "promotion.request_declined",
      ]),
    );
  });
});

describe("drift", () => {
  test("after a dev deploy lists exactly what changed, with what differs", async () => {
    await alice.post(`${ws()}/promotions`, {});
    const synced = (await alice.get(`${ws()}/drift`)).body;
    expect(synced.counts).toEqual({ in_sync: 2, changed: 0, only_here: 0, only_there: 0 });

    await variable("orders/size", "How many, at the most");
    await variable("orders/new", "Brand new");
    await deployDev();
    const drift = (await alice.get(`${ws()}/drift`)).body;
    expect(drift.counts).toEqual({ in_sync: 1, changed: 1, only_here: 1, only_there: 0 });
    const changed = drift.items.filter((item: { state: string }) => item.state !== "in_sync");
    expect(changed.map((item: { path: string; state: string }) => [item.path, item.state])).toEqual(
      [
        ["orders/new", "only_here"],
        ["orders/size", "changed"],
      ],
    );
    expect(changed[1].about.length).toBeGreaterThan(0);
    expect(drift.target).toMatchObject({ id: prod, name: "Production" });

    const one = (await alice.get(`${ws()}/drift/orders/size`)).body;
    expect(one).toMatchObject({
      state: "changed",
      here: { description: "How many, at the most" },
      there: { description: "How many, at most" },
    });
    expect((await alice.get(`${ws()}/drift/orders/new`)).body.there).toBeNull();
    expect((await alice.get(`${ws()}/drift/nothing/here`)).status).toBe(404);
    // A developer may read it; a workspace linked nowhere has nothing to compare.
    expect((await dave.get(`${ws()}/drift`)).status).toBe(200);
    expect((await alice.get(`${ws(prod)}/drift`)).status).toBe(409);
  });
});

describe("effective permissions", () => {
  let engineers: string;
  let resourceId: string;

  test("say what gives each permission: direct, through a group, at a workspace or one resource", async () => {
    engineers = (await alice.post(`/tenants/${tenant}/groups`, { name: "Engineers" })).body.id;
    await alice.put(`/tenants/${tenant}/groups/${engineers}/members/${daveId}`, {});
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "group",
      principalId: engineers,
      roleId: roles.deployer,
      workspaceId: dev,
    });
    await alice.put(`${ws()}/drafts/orders/handle`, {
      kind: "flow",
      schemaVersion: 1,
      body: {
        nodes: {
          start: { type: "trigger", trigger: { type: "manual" } },
          note: { type: "set", values: { said: "'hi'" } },
        },
        edges: [{ from: "start", to: "note" }],
      },
    });
    await deployDev();
    resourceId = (await alice.get(`${ws()}/resources/orders/handle`)).body.id;
    const bound = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: daveId,
      roleId: roles.agent_runner,
      workspaceId: dev,
      resourceId,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
    const shown = await alice.get(`/tenants/${tenant}/access/member/${daveId}`);
    expect(shown.status, JSON.stringify(shown.body)).toBe(200);
    const { principal, sources, permissions } = shown.body;
    expect(principal).toMatchObject({
      name: "dave",
      suspended: false,
      groups: [{ id: engineers, name: "Engineers" }],
    });
    const byRole = (name: string) =>
      sources.find((source: { role: { name: string } }) => source.role.name === name);
    expect(byRole("developer")).toMatchObject({
      scope: { type: "tenant" },
      through: { type: "direct" },
    });
    expect(byRole("deployer")).toMatchObject({
      scope: { type: "workspace", workspaceId: dev, workspaceName: "Dev" },
      through: { type: "group", id: engineers, name: "Engineers" },
    });
    expect(byRole("agent_runner")).toMatchObject({
      scope: { type: "resource", resourceId, kind: "flow", path: "orders/handle" },
    });
    // Each permission names the sources that give it; wildcards are opened up.
    const deployment = permissions.find(
      (one: { permission: string }) => one.permission === "deployment:write",
    );
    expect(deployment.sources).toEqual([byRole("deployer").id]);
    expect(
      permissions.find((one: { permission: string }) => one.permission === "secret:read").sources,
    ).toEqual([byRole("developer").id, byRole("deployer").id]);
    // Promoting is held only where the deployer role is, in dev: not in production.
    const promoting = permissions.find(
      (one: { permission: string }) => one.permission === "promotion:write",
    );
    for (const id of promoting?.sources ?? []) {
      const source = sources.find((one: { id: string }) => one.id === id);
      expect(source.scope).toMatchObject({ type: "workspace", workspaceId: dev });
    }
  });

  test("agree with the permission check, permission by permission and place by place", async () => {
    const principal = { type: "member" as const, id: daveId };
    const sources = await explainAccess(t.db, principal, tenant);
    const targets = [
      { tenantId: tenant },
      { tenantId: tenant, workspaceId: dev },
      { tenantId: tenant, workspaceId: prod },
      { tenantId: tenant, workspaceId: dev, resourceId },
    ];
    for (const permission of [
      "deployment:write",
      "secret:read",
      "secret:write",
      "run:write",
      "flow_run:write",
      "promotion:write",
      "member:write",
    ]) {
      for (const target of targets) {
        const decided = await check(t.db, principal, permission, target);
        const explained = sources.some(
          (source) =>
            source.counts && grants(source.role.permissions, permission) && reaches(source, target),
        );
        expect([permission, target, decided.allowed]).toEqual([permission, target, explained]);
      }
    }
  });

  test("a suspended member's bindings are shown and do not count; an operator's grant does", async () => {
    await alice.patch(`/tenants/${tenant}/members/${daveId}`, { suspended: true });
    const sources = await explainAccess(t.db, { type: "member", id: daveId }, tenant);
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.every((source) => !source.counts)).toBe(true);
    expect(
      (await alice.get(`/tenants/${tenant}/access/member/${daveId}`)).body.principal.suspended,
    ).toBe(true);
    await alice.patch(`/tenants/${tenant}/members/${daveId}`, { suspended: false });

    const operator = (await t.admin.get("/me")).body.principal.id as string;
    const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
      reason: "Looking at a fault",
      roleId: roles.viewer,
    });
    const shown = (await alice.get(`/tenants/${tenant}/access/member/${operator}`)).body;
    expect(shown.sources).toEqual([
      expect.objectContaining({
        source: "access_grant",
        id: grant.body.id,
        role: expect.objectContaining({ name: "viewer" }),
        expiresAt: expect.any(String),
        counts: true,
      }),
    ]);
    await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  });

  test("a former grantee is not counted as someone of the tenant", async () => {
    const operator = (await t.admin.get("/me")).body.principal.id as string;
    const shown = () => alice.get(`/tenants/${tenant}/access/member/${operator}`);
    // A grant that was revoked.
    const revoked = await t.admin.post(`/tenants/${tenant}/access-grants`, {
      reason: "Looking at a fault",
      roleId: roles.viewer,
    });
    expect((await shown()).status).toBe(200);
    await t.admin.delete(`/tenants/${tenant}/access-grants/${revoked.body.id}`);
    expect((await shown()).status).toBe(404);
    // A grant that ran out.
    const expired = await t.admin.post(`/tenants/${tenant}/access-grants`, {
      reason: "Looking at a fault again",
      roleId: roles.viewer,
    });
    await t.db
      .updateTable("access_grant")
      .set({ expires_at: new Date(Date.now() - 60_000) })
      .where("id", "=", expired.body.id)
      .execute();
    expect((await shown()).status).toBe(404);
  });

  test("is for those who may read bindings, and for a member about themselves", async () => {
    expect((await dave.get(`/tenants/${tenant}/access/member/${daveId}`)).status).toBe(200);
    const aliceId = (await alice.get("/me")).body.principal.id;
    expect((await dave.get(`/tenants/${tenant}/access/member/${aliceId}`)).status).toBe(200);
    // A developer holds *:read, binding:read included. A viewer of another tenant does not.
    const other = (await t.admin.post("/tenants", { slug: "initech", name: "Initech" })).body.id;
    expect((await alice.get(`/tenants/${other}/access/member/${daveId}`)).status).toBe(404);
    expect(
      (await alice.get(`/tenants/${tenant}/access/member/01a1e000-0000-7000-8000-000000000000`))
        .status,
    ).toBe(404);
    const account = (await alice.post(`/tenants/${tenant}/service-accounts`, { name: "bot" })).body
      .id;
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "service_account",
      principalId: account,
      roleId: roles.viewer,
      workspaceId: prod,
    });
    const bot = (await alice.get(`/tenants/${tenant}/access/service_account/${account}`)).body;
    expect(bot.sources).toEqual([
      expect.objectContaining({ scope: expect.objectContaining({ workspaceId: prod }) }),
    ]);
  });
});

describe("whose promotion requests they are", () => {
  let frank: Client;
  let franks: string;
  test("a member who left the tenant reads none of the promotion requests they made", async () => {
    const created = await alice.post(`/tenants/${tenant}/members`, {
      email: "frank@acme.example",
      name: "frank",
      password: PASSWORD,
    });
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: created.body.id,
      roleId: roles.developer,
    });
    // Frank has proved his address, and stays a member of another tenant.
    await t.db
      .updateTable("member")
      .set({ proved_at: new Date() })
      .where("id", "=", created.body.id)
      .execute();
    const other = (await t.admin.post("/tenants", { slug: "harbor", name: "Harbor" })).body.id;
    const grant = await t.admin.post(`/tenants/${other}/access-grants`, {
      reason: "Setup",
      roleId: roles.tenant_admin,
    });
    await t.admin.post(`/tenants/${other}/members`, { email: "frank@acme.example" });
    await t.admin.delete(`/tenants/${other}/access-grants/${grant.body.id}`);
    frank = await t.signIn("frank@acme.example", PASSWORD);

    await variable("orders/tone", "How it reads");
    await deployDev();
    const asked = await frank.post(`${ws()}/promotion-requests`, { note: "Frank's change" });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    franks = asked.body.id;
    const list = () => frank.get(`/tenants/${tenant}/promotion-requests`);
    expect((await list()).body.items.map((one: { id: string }) => one.id)).toContain(asked.body.id);

    expect((await alice.delete(`/tenants/${tenant}/members/${created.body.id}`)).status).toBe(204);
    const answer = await list();
    expect(answer.status).toBe(404);
    expect(JSON.stringify(answer.body)).not.toContain("Frank's change");
  });

  test("a member who left the tenant withdraws none of the promotion requests they made", async () => {
    expect((await frank.delete(`/tenants/${tenant}/promotion-requests/${franks}`)).status).toBe(
      404,
    );
    const row = await t.db
      .selectFrom("promotion_request")
      .select("status")
      .where("id", "=", franks)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("pending");
  });

  test("a request that names no one's ID is no caller's own", async () => {
    const some = await t.db
      .selectFrom("promotion_request")
      .selectAll()
      .where("tenant_id", "=", tenant)
      .executeTakeFirstOrThrow();
    const id = newId();
    await t.db
      .insertInto("promotion_request")
      .values({
        id,
        tenant_id: tenant,
        source_workspace_id: some.source_workspace_id,
        target_workspace_id: some.target_workspace_id,
        bundle_id: some.bundle_id,
        digest: some.digest,
        version: some.version,
        note: "Asked by no one",
        status: "declined",
        requested_by_type: "anonymous",
        requested_by_id: null,
      })
      .execute();
    const listed = await t.anonymous.get(`/tenants/${tenant}/promotion-requests`);
    expect(listed.status).toBe(401);
    expect(JSON.stringify(listed.body)).not.toContain(id);
    expect((await t.anonymous.delete(`/tenants/${tenant}/promotion-requests/${id}`)).status).toBe(
      404,
    );
    const row = await t.db
      .selectFrom("promotion_request")
      .select("status")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("declined");
    await t.db.deleteFrom("promotion_request").where("id", "=", id).execute();
  });
});

describe("what a member started", () => {
  /** A member of the tenant, signed in, who also stays a member of another tenant. */
  const someone = async (name: string, elsewhere: string) => {
    const email = `${name}@acme.example`;
    const created = await alice.post(`/tenants/${tenant}/members`, {
      email,
      name,
      password: PASSWORD,
    });
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: created.body.id,
      roleId: roles.developer,
    });
    await t.db
      .updateTable("member")
      .set({ proved_at: new Date() })
      .where("id", "=", created.body.id)
      .execute();
    const other = (await t.admin.post("/tenants", { slug: elsewhere, name: elsewhere })).body.id;
    const grant = await t.admin.post(`/tenants/${other}/access-grants`, {
      reason: "Setup",
      roleId: roles.tenant_admin,
    });
    await t.admin.post(`/tenants/${other}/members`, { email });
    await t.admin.delete(`/tenants/${other}/access-grants/${grant.body.id}`);
    return { id: created.body.id as string, client: await t.signIn(email, PASSWORD) };
  };
  /** A run and a flow run in dev that this member started. */
  const startedBy = async (memberId: string) => {
    const { active_bundle_id: bundle } = await t.db
      .selectFrom("workspace")
      .select("active_bundle_id")
      .where("id", "=", dev)
      .executeTakeFirstOrThrow();
    const run = newId();
    const flowRun = newId();
    const common = {
      tenant_id: tenant,
      workspace_id: dev,
      resource_id: null,
      bundle_id: bundle,
      status: "succeeded",
      trigger_type: "manual",
      trigger_detail: JSON.stringify({}),
      started_by_type: "member",
      started_by_id: memberId,
    };
    await t.db
      .insertInto("run")
      .values({
        ...common,
        id: run,
        script_path: "orders/tally",
        max_attempts: 1,
        idempotency_key: run,
      } as never)
      .execute();
    await t.db
      .insertInto("flow_run")
      .values({
        ...common,
        id: flowRun,
        flow_path: "orders/flow",
        trigger_node: "start",
        idempotency_key: flowRun,
      } as never)
      .execute();
    return {
      paths: [`${ws()}/runs/${run}`, `${ws()}/flow-runs/${flowRun}`],
    };
  };

  test("a member who was removed reads none of their runs or flow runs", async () => {
    const grace = await someone("grace", "umbrella");
    const { paths } = await startedBy(grace.id);
    for (const path of paths) expect((await grace.client.get(path)).status, path).toBe(200);
    expect((await alice.delete(`/tenants/${tenant}/members/${grace.id}`)).status).toBe(204);
    for (const path of paths) expect((await grace.client.get(path)).status, path).toBe(404);
  });

  test("in a tenant with an app open to anyone, a member who left reads none of their own", async () => {
    // The app is open to anyone; its runs are not.
    const opener = await alice.post(`/tenants/${tenant}/roles`, {
      name: "app_opener",
      permissions: ["app:read"],
    });
    expect(opener.status, JSON.stringify(opener.body)).toBe(201);
    const anyone = await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "anonymous",
      roleId: opener.body.id,
    });
    expect(anyone.status, JSON.stringify(anyone.body)).toBe(201);
    const ivy = await someone("ivy", "stark");
    const { paths } = await startedBy(ivy.id);
    await variable("orders/size", "How many, for Ivy");
    await deployDev();
    const asked = await ivy.client.post(`${ws()}/promotion-requests`, { note: "Ivy's change" });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const lists = [`/tenants/${tenant}/promotion-requests`, `/tenants/${tenant}/access/releases`];
    for (const path of [...paths, lists[0] as string]) {
      expect((await ivy.client.get(path)).status, path).toBe(200);
    }

    expect((await alice.delete(`/tenants/${tenant}/members/${ivy.id}`)).status).toBe(204);
    for (const path of [...paths, ...lists]) {
      const answer = await ivy.client.get(path);
      expect(answer.status, path).toBe(404);
      expect(JSON.stringify(answer.body)).not.toContain("Ivy's change");
    }
    await alice.delete(`/tenants/${tenant}/bindings/${anyone.body.id}`);
  });

  test("a member who is suspended reads none of their runs or flow runs", async () => {
    const henry = await someone("henry", "hooli");
    const { paths } = await startedBy(henry.id);
    for (const path of paths) expect((await henry.client.get(path)).status, path).toBe(200);
    await alice.patch(`/tenants/${tenant}/members/${henry.id}`, { suspended: true });
    for (const path of paths) expect((await henry.client.get(path)).status, path).toBe(403);
    await alice.patch(`/tenants/${tenant}/members/${henry.id}`, { suspended: false });
    for (const path of paths) expect((await henry.client.get(path)).status, path).toBe(200);
  });
});

describe("a promotion request and the link it was made on", () => {
  let feature: string;
  let staging: string;
  let maria: Client; // runs the feature workspace, and only reads staging
  let sam: Client; // promotes into staging
  const requestFrom = async () => {
    const asked = await maria.post(`${ws(feature)}/promotion-requests`, { note: "For staging" });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    expect(asked.body.target).toMatchObject({ id: staging });
    return asked.body.id as string;
  };
  const prodBundle = async () =>
    (
      await t.db
        .selectFrom("workspace")
        .select("active_bundle_id")
        .where("id", "=", prod)
        .executeTakeFirstOrThrow()
    ).active_bundle_id;
  // The link as it could stand when a request is decided: moved since, by any path.
  const linkTo = (workspace: string) =>
    t.db
      .updateTable("workspace")
      .set({ linked_workspace_id: workspace })
      .where("id", "=", feature)
      .execute();

  beforeAll(async () => {
    const make = async (slug: string, name: string) =>
      (await alice.post(`/tenants/${tenant}/workspaces`, { slug, name, type: "dev" })).body
        .id as string;
    feature = await make("feature", "Feature");
    staging = await make("staging", "Staging");
    expect((await alice.patch(ws(feature), { linkedWorkspaceId: staging })).status).toBe(200);
    const put = await alice.put(`${ws(feature)}/drafts/orders/size`, {
      kind: "variable",
      schemaVersion: 1,
      body: { description: "How many, from the feature" },
    });
    expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);
    const deployed = await alice.post(`${ws(feature)}/changes/deploy`, {});
    expect(deployed.status, JSON.stringify(deployed.body)).toBeLessThan(300);
    const member = async (email: string, bound: [string, string][]) => {
      const created = await alice.post(`/tenants/${tenant}/members`, {
        email,
        name: email.split("@")[0],
        password: PASSWORD,
      });
      for (const [role, workspaceId] of bound) {
        const binding = await alice.post(`/tenants/${tenant}/bindings`, {
          principalType: "member",
          principalId: created.body.id,
          roleId: roles[role],
          workspaceId,
        });
        expect(binding.status, JSON.stringify(binding.body)).toBe(201);
      }
      return t.signIn(email, PASSWORD);
    };
    maria = await member("maria@acme.example", [
      ["workspace_admin", feature],
      ["viewer", staging],
    ]);
    sam = await member("sam@acme.example", [["deployer", staging]]);
  });

  test("an approved request deploys only into the workspace it names", async () => {
    const asked = await requestFrom();
    const before = await prodBundle();
    await linkTo(prod);
    try {
      const decided = await sam.post(`/tenants/${tenant}/promotion-requests/${asked}/decision`, {
        decision: "promote",
      });
      expect(decided.status, JSON.stringify(decided.body)).toBe(409);
      expect(await prodBundle()).toBe(before);
      const promotedFromFeature = await t.db
        .selectFrom("deployment")
        .select("id")
        .where("workspace_id", "=", prod)
        .where("promoted_from_workspace_id", "=", feature)
        .execute();
      expect(promotedFromFeature).toEqual([]);
    } finally {
      await linkTo(staging);
    }
    // Where the link still leads, the same request is promoted there.
    const decided = await sam.post(`/tenants/${tenant}/promotion-requests/${asked}/decision`, {
      decision: "promote",
    });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    expect((await alice.get(`${ws(staging)}/resources/orders/size`)).body.body.description).toBe(
      "How many, from the feature",
    );
    expect(await prodBundle()).toBe(before);
  });

  test("a request's preview shows the workspace it names", async () => {
    const asked = await requestFrom();
    await linkTo(prod);
    try {
      const preview = await sam.get(`/tenants/${tenant}/promotion-requests/${asked}/preview`);
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
      expect(preview.body).toMatchObject({
        target: { id: staging, name: "Staging" },
        possible: false,
        refusal: { code: "conflict" },
      });
    } finally {
      await linkTo(staging);
    }
    const preview = await sam.get(`/tenants/${tenant}/promotion-requests/${asked}/preview`);
    expect(preview.body).toMatchObject({ target: { id: staging }, possible: true });
  });

  test("a direct promotion goes only to the workspace it was checked for", async () => {
    const preview = (await alice.get(`${ws(feature)}/promotion-preview`)).body;
    expect(preview.target).toMatchObject({ id: staging });
    const before = await prodBundle();
    // The console sends the workspace its preview showed; the link moved since.
    await linkTo(prod);
    try {
      const refused = await alice.post(`${ws(feature)}/promotions`, {
        targetId: preview.target.id,
        digest: preview.bundle.digest,
      });
      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(await prodBundle()).toBe(before);
    } finally {
      await linkTo(staging);
    }
    // Where the link still leads, the answer names the workspace promoted into.
    const promoted = await alice.post(`${ws(feature)}/promotions`, {
      targetId: preview.target.id,
      digest: preview.bundle.digest,
    });
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(201);
    expect(promoted.body.workspaceId).toBe(staging);
    expect(await prodBundle()).toBe(before);
  });

  test("a direct promotion whose link moves while it waits promotes nothing", async () => {
    const before = await prodBundle();
    let sent: ReturnType<Client["post"]> | undefined;
    // A change to access holds the tenant's lock: the promotion is let in, then waits for it.
    await t.db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtext('volvel:access'), hashtext(${tenant}))`.execute(
        trx,
      );
      sent = alice.post(`${ws(feature)}/promotions`, {});
      await vi.waitFor(
        async () => {
          const waiting = await sql<{ n: number }>`
            select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and wait_event = 'advisory'`.execute(t.db);
          expect(waiting.rows[0]?.n).toBeGreaterThanOrEqual(1);
        },
        { timeout: 10_000, interval: 20 },
      );
      await trx
        .updateTable("workspace")
        .set({ linked_workspace_id: prod })
        .where("id", "=", feature)
        .execute();
    });
    try {
      const answered = await (sent as ReturnType<Client["post"]>);
      // Refused, so nothing names Staging while Production changed.
      expect(answered.status, JSON.stringify(answered.body)).toBe(409);
      expect(await prodBundle()).toBe(before);
    } finally {
      await linkTo(staging);
    }
  }, 30_000);

  test("changing a workspace's link sets aside its waiting promotion requests", async () => {
    const asked = await requestFrom();
    // Linking to a workspace one cannot see is refused.
    expect((await maria.patch(ws(feature), { linkedWorkspaceId: prod })).status).toBe(403);
    const status = async () =>
      (
        await t.db
          .selectFrom("promotion_request")
          .select("status")
          .where("id", "=", asked)
          .executeTakeFirstOrThrow()
      ).status;
    expect(await status()).toBe("pending");
    // Renaming keeps the request waiting; changing the link sets it aside.
    expect((await maria.patch(ws(feature), { name: "Feature branch" })).status).toBe(200);
    expect(await status()).toBe("pending");
    const before = await prodBundle();
    expect((await alice.patch(ws(feature), { linkedWorkspaceId: prod })).status).toBe(200);
    expect(await status()).toBe("superseded");
    const decided = await sam.post(`/tenants/${tenant}/promotion-requests/${asked}/decision`, {
      decision: "promote",
    });
    expect(decided.status).toBe(409);
    expect(await prodBundle()).toBe(before);
    const audit = await t.db
      .selectFrom("audit_entry")
      .select("details")
      .where("action", "=", "workspace.updated")
      .where("target_id", "=", feature)
      .orderBy("occurred_at", "desc")
      .executeTakeFirstOrThrow();
    expect(audit.details).toMatchObject({ supersedesPromotionRequests: [asked] });
  });
});

describe("previewing and promoting", () => {
  test("a reader cannot preview a promotion", async () => {
    await variable("orders/size", "How many, read only");
    await deployDev();
    // Dave reads production but may not promote there: he is told what he may ask for, no more.
    const read = await dave.get(`${ws()}/promotion-preview`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toMatchObject({
      target: { id: prod },
      canPromote: false,
      possible: false,
      refusal: null,
      summary: null,
    });
    expect(read.body.bundle.version).toBeGreaterThan(0);
    // One who may promote is shown what it would change.
    const full = (await alice.get(`${ws()}/promotion-preview`)).body;
    expect(full).toMatchObject({ canPromote: true, possible: true });
    expect(full.summary).not.toBeNull();
    // A request's preview is for those who decide it.
    const asked = (await dave.post(`${ws()}/promotion-requests`, {})).body.id;
    expect((await dave.get(`/tenants/${tenant}/promotion-requests/${asked}/preview`)).status).toBe(
      403,
    );
    expect(
      (await alice.get(`/tenants/${tenant}/promotion-requests/${asked}/preview`)).body,
    ).toMatchObject({ possible: true });
    await dave.delete(`/tenants/${tenant}/promotion-requests/${asked}`);
  });

  test("only one who may promote into a workspace promotes into it, whatever calls the kernel", async () => {
    const before = await t.db
      .selectFrom("workspace")
      .select("active_bundle_id")
      .where("id", "=", prod)
      .executeTakeFirstOrThrow();
    const principal = { type: "member" as const, id: daveId };
    const source = { id: dev, tenantId: tenant, slug: "dev" };
    await expect(
      mutate(t.kernel.db, { principal }, (trx, audit) =>
        promote(t.kernel, trx, audit, source, principal),
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
    const after = await t.db
      .selectFrom("workspace")
      .select("active_bundle_id")
      .where("id", "=", prod)
      .executeTakeFirstOrThrow();
    expect(after.active_bundle_id).toBe(before.active_bundle_id);
  });

  test("a promotion is refused when the bundle changed since its preview", async () => {
    const checked = (await alice.get(`${ws()}/promotion-preview`)).body.bundle;
    await variable("orders/tone", "How it sounds, after the check");
    await deployDev();
    const prodBefore = (await alice.get(`${ws(prod)}/resources/orders/tone`)).body.body.description;
    const refused = await alice.post(`${ws()}/promotions`, { digest: checked.digest });
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect((await alice.get(`${ws(prod)}/resources/orders/tone`)).body.body.description).toBe(
      prodBefore,
    );
    const now = (await alice.get(`${ws()}/promotion-preview`)).body.bundle;
    expect(now.version).toBeGreaterThan(checked.version);
    const promoted = await alice.post(`${ws()}/promotions`, { digest: now.digest });
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(201);
    expect((await alice.get(`${ws(prod)}/resources/orders/tone`)).body.body.description).toBe(
      "How it sounds, after the check",
    );
  });
});

describe("the write path", () => {
  test("the promotion request routes were exercised and audited", () => {
    expect(t.unexercised((route) => route.includes("/promotion-requests"))).toEqual([]);
    expect(t.unaudited).toEqual([]);
  });
});
