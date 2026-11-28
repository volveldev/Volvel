import { newId } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { insertApiKey } from "./routes/identity.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Service accounts of the instance (#36): a key that is not a person, made by an operator, with
 * roles at the instance. It never reaches inside a tenant by those roles: only by an operator's
 * access grant (audited as operator access) or by the tenant's own binding. It can never make
 * keys, roles, bindings, members, accounts or grants at the instance.
 */
let t: TestApp;
const READER = "00000000-0000-7000-8000-000000000020";
const OPERATOR = "00000000-0000-7000-8000-000000000021";

/** An instance account holding `roleId` at the instance, and a client with its key. */
async function account(name: string, roleId?: string): Promise<{ id: string; as: Client }> {
  const named =
    roleId === READER ? "instance_reader" : roleId === OPERATOR ? "instance_operator" : null;
  if (named) {
    // The routes an operator uses.
    const made = await t.admin.post("/instance/service-accounts", { name, role: named });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const key = await t.admin.post(`/instance/service-accounts/${made.body.id}/api-keys`, {
      name: "test",
    });
    expect(key.status, JSON.stringify(key.body)).toBe(201);
    return { id: made.body.id as string, as: t.withKey(key.body.token) };
  }
  const id = newId();
  await t.db
    .insertInto("service_account")
    .values({ id, tenant_id: null, name, disabled_at: null })
    .execute();
  if (roleId) {
    await t.db
      .insertInto("binding")
      .values({
        id: newId(),
        scope_type: "instance",
        tenant_id: null,
        workspace_id: null,
        resource_id: null,
        principal_type: "service_account",
        principal_id: id,
        role_id: roleId,
        source_resource_id: null,
      })
      .execute();
  }
  const key = await insertApiKey(t.db as never, { type: "service_account", id }, { name: "test" });
  return { id, as: t.withKey(key.token) };
}

async function tenant(slug: string) {
  const id = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
  return id;
}

beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

describe("at the instance", () => {
  test("a reader reads the instance and every tenant's figures, and changes nothing", async () => {
    const reader = await account("monitor", READER);
    expect((await reader.as.get("/instance/settings")).status).toBe(200);
    expect((await reader.as.get("/instance/figures?names=runs.ended&every=all")).status).toBe(200);
    expect((await reader.as.get("/instance/health")).status).toBe(200);
    expect((await reader.as.put("/instance/triggers", { paused: true })).status).toBe(403);
  });

  test("an operator account does routine work, and that is audited under its own name", async () => {
    const pipeline = await account("pipeline", OPERATOR);
    const paused = await pipeline.as.put("/instance/triggers", { paused: false, reason: "" });
    expect(paused.status, JSON.stringify(paused.body)).toBe(200);
    const entry = await t.db
      .selectFrom("audit_entry")
      .select(["actor_type", "actor_id"])
      .where("action", "like", "instance.%")
      .orderBy("occurred_at", "desc")
      .executeTakeFirstOrThrow();
    expect(entry).toEqual({ actor_type: "service_account", actor_id: pipeline.id });
  });

  test("no role makes an instance account able to grow itself: keys, roles, bindings, members, grants", async () => {
    // Given the operator's own role, against every rule: still it may not.
    const rogue = await account("rogue", "00000000-0000-7000-8000-000000000001");
    const roleOf = await t.db
      .selectFrom("role")
      .select(["id", "name"])
      .where("id", "=", "00000000-0000-7000-8000-000000000001")
      .executeTakeFirst();
    expect(roleOf?.name).toBe("operator_admin");
    const someone = (
      await t.admin.post("/members", {
        email: "someone@grow.example",
        name: "Someone",
        password: "a-long-password-1",
      })
    ).body.id as string;
    expect(
      (await rogue.as.post("/bindings", { memberId: someone, roleId: roleOf?.id })).status,
    ).toBe(403);
    expect(
      (
        await rogue.as.post("/members", {
          email: "another@grow.example",
          name: "Another",
          password: "a-long-password-1",
        })
      ).status,
    ).toBe(403);
    const place = await tenant("grow");
    expect(
      (await rogue.as.post(`/tenants/${place}/access-grants`, { reason: "Let me in" })).status,
    ).toBe(403);
    // Reading is not growing: what the operator role reads, it reads.
    expect((await rogue.as.get("/bindings")).status).toBe(200);
  });

  test("an account turned off holds nothing: its keys stop working", async () => {
    const off = await account("off", READER);
    expect((await off.as.get("/instance/settings")).status).toBe(200);
    await t.db
      .updateTable("service_account")
      .set({ disabled_at: new Date() })
      .where("id", "=", off.id)
      .execute();
    expect((await off.as.get("/instance/settings")).status).toBe(401);
  });
});

describe("inside a tenant", () => {
  const figures = (place: string) => `/tenants/${place}/figures?names=runs.ended&every=all`;

  test("its instance roles reach nothing inside a tenant: the tenant is not even there to it", async () => {
    const reader = await account("outside", OPERATOR);
    const place = await tenant("outside");
    expect((await reader.as.get(figures(place))).status).toBe(404);
    expect((await reader.as.get(`/tenants/${place}/workspaces`)).status).toBe(404);
  });

  test("an operator's grant lets it in for a while, audited as operator access under its name", async () => {
    const agent = await account("agent", READER);
    const place = await tenant("granted");
    const grant = await t.admin.post(`/tenants/${place}/access-grants`, {
      reason: "The agent looks at this tenant's health",
      serviceAccountId: agent.id,
      durationMinutes: 30,
    });
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
    expect(grant.body).toMatchObject({
      memberId: null,
      serviceAccount: { id: agent.id, name: "agent" },
    });
    // The operator who opened it holds nothing by it.
    const read = await agent.as.get(figures(place));
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const access = await t.db
      .selectFrom("audit_entry")
      .select(["actor_type", "actor_id", "access_grant_id"])
      .where("tenant_id", "=", place)
      .where("action", "=", "operator.access")
      .executeTakeFirstOrThrow();
    expect(access).toEqual({
      actor_type: "service_account",
      actor_id: agent.id,
      access_grant_id: grant.body.id,
    });
    // Revoked, it is out again.
    expect((await t.admin.delete(`/tenants/${place}/access-grants/${grant.body.id}`)).status).toBe(
      204,
    );
    expect((await agent.as.get(figures(place))).status).toBe(404);
  });

  test("a grant for an account turned off counts for nothing, and none is opened for one", async () => {
    const sleepy = await account("sleepy", READER);
    const place = await tenant("sleepy");
    const grant = await t.admin.post(`/tenants/${place}/access-grants`, {
      reason: "Look around",
      serviceAccountId: sleepy.id,
    });
    expect(grant.status).toBe(201);
    await t.db
      .updateTable("service_account")
      .set({ disabled_at: new Date() })
      .where("id", "=", sleepy.id)
      .execute();
    expect((await sleepy.as.get(figures(place))).status).toBe(401);
    const again = await t.admin.post(`/tenants/${place}/access-grants`, {
      reason: "Again",
      serviceAccountId: sleepy.id,
    });
    expect(again.body.detail).toMatch(/turned off/);
  });

  test("the tenant's own binding lets it in, standing, and the tenant can take it back", async () => {
    const watcher = await account("watcher");
    const place = await tenant("consents");
    const viewer = (
      await t.db
        .selectFrom("role")
        .select("id")
        .where("builtin", "=", true)
        .where("name", "=", "viewer")
        .executeTakeFirstOrThrow()
    ).id;
    const grant = await t.admin.post(`/tenants/${place}/access-grants`, {
      reason: "Set up",
      roleId: "00000000-0000-7000-8000-000000000002",
    });
    const bound = await t.admin.post(`/tenants/${place}/bindings`, {
      principalType: "service_account",
      principalId: watcher.id,
      roleId: viewer,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
    await t.admin.delete(`/tenants/${place}/access-grants/${grant.body.id}`);
    expect((await watcher.as.get(figures(place))).status).toBe(200);
    // Standing, not operator access: nothing is written as such.
    const operatorAccess = await t.db
      .selectFrom("audit_entry")
      .select("id")
      .where("tenant_id", "=", place)
      .where("action", "=", "operator.access")
      .where("actor_id", "=", watcher.id)
      .execute();
    expect(operatorAccess).toEqual([]);
    // Viewer holds no write: the tenant gave reading, and nothing more.
    expect(
      (
        await watcher.as.post(`/tenants/${place}/workspaces`, {
          slug: "nope",
          name: "Nope",
          type: "dev",
        })
      ).status,
    ).toBe(403);
  });

  test("a tenant's own service account is still held to its tenant", async () => {
    const home = await tenant("home");
    const away = await tenant("away");
    const grant = await t.admin.post(`/tenants/${home}/access-grants`, {
      reason: "Set up",
      roleId: "00000000-0000-7000-8000-000000000002",
    });
    const made = await t.admin.post(`/tenants/${home}/service-accounts`, { name: "local" });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    await t.admin.post(`/tenants/${home}/bindings`, {
      principalType: "service_account",
      principalId: made.body.id,
      roleId: "00000000-0000-7000-8000-000000000002",
    });
    const key = await t.admin.post(`/tenants/${home}/service-accounts/${made.body.id}/api-keys`, {
      name: "k",
    });
    await t.admin.delete(`/tenants/${home}/access-grants/${grant.body.id}`);
    const local = t.withKey(key.body.token);
    expect((await local.get(figures(home))).status).toBe(200);
    expect((await local.get(figures(away))).status).toBe(404);
    expect([403, 404]).toContain((await local.get("/instance/settings")).status);
  });
});

describe("the routes of operators", () => {
  const base = "/instance/service-accounts";
  const audited = async (action: string, targetId: string) =>
    t.db
      .selectFrom("audit_entry")
      .select(["actor_type", "details"])
      .where("action", "=", action)
      .where("target_id", "=", targetId)
      .execute();

  test("make, list, read, change, turn off and on, delete: each audited", async () => {
    const made = await t.admin.post(base, {
      name: "routes-one",
      description: "A monitor",
      role: "instance_reader",
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({
      name: "routes-one",
      description: "A monitor",
      role: "instance_reader",
      disabled: false,
      keys: 0,
      lastUsedAt: null,
      tenants: 0,
    });
    const id = made.body.id as string;
    expect((await t.admin.post(base, { name: "routes-one", role: "instance_reader" })).status).toBe(
      409,
    );

    const list = await t.admin.get(base);
    expect(list.status).toBe(200);
    expect(list.body.items.map((a: { name: string }) => a.name)).toContain("routes-one");

    const key = await t.admin.post(`${base}/${id}/api-keys`, { name: "k" });
    const as = t.withKey(key.body.token);
    expect((await as.get("/instance/settings")).status).toBe(200);
    expect((await t.admin.get(`${base}/${id}`)).body).toMatchObject({
      keys: 1,
      bindings: [],
      grants: [],
    });
    expect((await t.admin.get(`${base}/${id}`)).body.lastUsedAt).not.toBeNull();

    // A role change replaces its binding.
    const changed = await t.admin.patch(`${base}/${id}`, {
      role: "instance_operator",
      name: "routes-renamed",
    });
    expect(changed.body).toMatchObject({ role: "instance_operator", name: "routes-renamed" });
    const bindings = await t.db
      .selectFrom("binding")
      .select("id")
      .where("principal_id", "=", id)
      .execute();
    expect(bindings).toHaveLength(1);

    // Off stops its keys at once; on restores them.
    expect((await t.admin.patch(`${base}/${id}`, { disabled: true })).body.disabled).toBe(true);
    expect((await as.get("/instance/settings")).status).toBe(401);
    expect((await t.admin.patch(`${base}/${id}`, { disabled: false })).body.disabled).toBe(false);
    expect((await as.get("/instance/settings")).status).toBe(200);

    // A tenant's consent and an operator's grant show on it, and the delete cleans both.
    const place = await tenant("routes-place");
    await t.admin.post(`/tenants/${place}/access-grants`, {
      reason: "Set up",
      roleId: "00000000-0000-7000-8000-000000000002",
    });
    const viewer = (
      await t.db
        .selectFrom("role")
        .select("id")
        .where("builtin", "=", true)
        .where("name", "=", "viewer")
        .executeTakeFirstOrThrow()
    ).id;
    await t.admin.post(`/tenants/${place}/bindings`, {
      principalType: "service_account",
      principalId: id,
      roleId: viewer,
    });
    await t.admin.post(`/tenants/${place}/access-grants`, {
      reason: "Look around",
      serviceAccountId: id,
    });
    const detail = (await t.admin.get(`${base}/${id}`)).body;
    expect(detail.tenants).toBe(1);
    expect(detail.bindings[0]).toMatchObject({
      tenant: { id: place, slug: "routes-place" },
      workspace: null,
      role: { name: "viewer" },
    });
    expect(detail.grants[0]).toMatchObject({ tenant: { id: place }, reason: "Look around" });
    const picked = await t.admin.get(`/tenants/${place}/principals?q=routes-renamed`);
    expect(picked.body.items).toContainEqual(
      expect.objectContaining({ type: "service_account", id, instance: true }),
    );
    const named = (await t.admin.get(`/tenants/${place}/bindings`)).body.items.find(
      (b: { principalId: string }) => b.principalId === id,
    );
    expect(named.principalLabel).toContain("routes-renamed");
    // The tenant sees that it is a service account of the instance, not one of its own.
    expect(named.instance).toBe(true);

    expect((await t.admin.delete(`${base}/${id}`)).status).toBe(204);
    expect((await t.admin.get(`${base}/${id}`)).status).toBe(404);
    for (const [table, col] of [
      ["binding", "principal_id"],
      ["api_key", "owner_id"],
      ["access_grant", "service_account_id"],
    ] as const) {
      const left = await t.db.selectFrom(table).select(col).where(col, "=", id).execute();
      expect(left, table).toEqual([]);
    }
    expect((await as.get("/instance/settings")).status).toBe(401);

    for (const action of [
      "service_account.created",
      "service_account.updated",
      "service_account.deleted",
    ]) {
      const entries = await audited(action, id);
      expect(entries.length, action).toBeGreaterThan(0);
      expect(entries[0]?.details).toMatchObject({ scope: "instance" });
    }
    expect((await audited("api_key.created", key.body.id)).length).toBe(1);
  });

  test("a key ends: 90 days by default, 365 at most, and can be revoked", async () => {
    const id = (await t.admin.post(base, { name: "routes-keys", role: "instance_reader" })).body.id;
    const day = 86_400_000;
    const dflt = await t.admin.post(`${base}/${id}/api-keys`, { name: "default" });
    const days = (new Date(dflt.body.expiresAt).getTime() - Date.now()) / day;
    expect(days).toBeGreaterThan(89.9);
    expect(days).toBeLessThan(90.1);
    const over = await t.admin.post(`${base}/${id}/api-keys`, {
      name: "long",
      expiresAt: new Date(Date.now() + 366 * day).toISOString(),
    });
    expect(over.status).toBe(400);
    const past = await t.admin.post(`${base}/${id}/api-keys`, {
      name: "past",
      expiresAt: new Date(Date.now() - day).toISOString(),
    });
    expect(past.status).toBe(400);
    const ok = await t.admin.post(`${base}/${id}/api-keys`, {
      name: "year",
      expiresAt: new Date(Date.now() + 364 * day).toISOString(),
    });
    expect(ok.status).toBe(201);
    const listed = await t.admin.get(`${base}/${id}/api-keys`);
    expect(listed.body.items).toHaveLength(2);
    expect(listed.body.items[0]).not.toHaveProperty("token");
    const as = t.withKey(ok.body.token);
    expect((await as.get("/instance/settings")).status).toBe(200);
    expect((await t.admin.delete(`${base}/${id}/api-keys/${ok.body.id}`)).status).toBe(204);
    expect((await as.get("/instance/settings")).status).toBe(401);
    expect((await t.admin.delete(`${base}/${id}/api-keys/${ok.body.id}`)).status).toBe(404);
    expect((await audited("api_key.revoked", ok.body.id)).length).toBe(1);
  });

  test("a tenant's account is not found here", async () => {
    const place = await tenant("routes-own");
    await t.admin.post(`/tenants/${place}/access-grants`, {
      reason: "Set up",
      roleId: "00000000-0000-7000-8000-000000000002",
    });
    const own = await t.admin.post(`/tenants/${place}/service-accounts`, { name: "own" });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    expect((await t.admin.get(`${base}/${own.body.id}`)).status).toBe(404);
    expect((await t.admin.patch(`${base}/${own.body.id}`, { disabled: true })).status).toBe(404);
    expect((await t.admin.delete(`${base}/${own.body.id}`)).status).toBe(404);
  });

  test("a tenant admin is refused every route, and an instance account every change", async () => {
    const place = await tenant("routes-refused");
    const target = (await t.admin.post(base, { name: "routes-target", role: "instance_reader" }))
      .body.id as string;
    const adminRole = (
      await t.db
        .selectFrom("role")
        .select("id")
        .where("builtin", "=", true)
        .where("name", "=", "tenant_admin")
        .executeTakeFirstOrThrow()
    ).id;
    const grant = await t.admin.post(`/tenants/${place}/access-grants`, {
      reason: "Setup",
      roleId: adminRole,
    });
    const person = await t.admin.post(`/tenants/${place}/members`, {
      email: "tenant-admin@routes.example",
      name: "Tenant admin",
      password: "a-long-password-1",
    });
    await t.admin.post(`/tenants/${place}/bindings`, {
      principalType: "member",
      principalId: person.body.id,
      roleId: adminRole,
    });
    await t.admin.delete(`/tenants/${place}/access-grants/${grant.body.id}`);
    const login = await t.signIn("tenant-admin@routes.example", "a-long-password-1");
    const calls = (as: Client) => [
      () => as.get(base),
      () => as.get(`${base}/${target}`),
      () => as.get(`${base}/${target}/api-keys`),
      () => as.post(base, { name: "x", role: "instance_reader" }),
      () => as.patch(`${base}/${target}`, { disabled: true }),
      () => as.delete(`${base}/${target}`),
      () => as.post(`${base}/${target}/api-keys`, { name: "x" }),
      () => as.delete(`${base}/${target}/api-keys/${newId()}`),
    ];
    for (const call of calls(login)) expect([403, 404]).toContain((await call()).status);
    // Even holding the operator's own role, an instance account changes nothing here.
    const rogue = await account("routes-rogue", "00000000-0000-7000-8000-000000000001");
    const operator = await account("routes-operator", OPERATOR);
    for (const who of [rogue.as, operator.as]) {
      for (const call of calls(who).slice(3)) expect((await call()).status).toBe(403);
    }
    // Reading is allowed to one holding instance:read.
    expect((await operator.as.get(base)).status).toBe(200);
    expect((await operator.as.get(`${base}/${target}`)).status).toBe(200);
  });
});
