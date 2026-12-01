import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * The attribute names a tenant's people carry (#297): what a row rule's Attribute and a person's
 * Attributes offer, so one attribute is spelt one way. Names and counts, never a value.
 */

const PASSWORD = "a-good-long-password";

let t: TestApp;
let tenant: string;
let dev: string;
let alice: Client;
let roles: Record<string, string>;

async function member(email: string, roleId: string, workspaceId?: string): Promise<Client> {
  const made = await alice.post(`/tenants/${tenant}/members`, {
    email,
    name: email,
    password: PASSWORD,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const bound = await alice.post(`/tenants/${tenant}/bindings`, {
    ...(workspaceId ? { workspaceId } : {}),
    principalType: "member",
    principalId: made.body.id,
    roleId,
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
  tenant = (await t.admin.post("/tenants", { slug: "names", name: "Names" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const admin = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@names.example",
    name: "Alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: admin.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@names.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "main", name: "Main", type: "dev" })
  ).body.id;

  const person = async (email: string, attributes: Record<string, string>) => {
    const made = await alice.post(`/tenants/${tenant}/end-users`, { email });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    if (Object.keys(attributes).length > 0) {
      const set = await alice.patch(`/tenants/${tenant}/end-users/${made.body.endUser.id}`, {
        attributes,
      });
      expect(set.status, JSON.stringify(set.body)).toBe(200);
    }
    return made.body.endUser.id as string;
  };
  await person("george@owner.example", { client_id: "C-1" });
  await person("hana@owner.example", { client_id: "C-2", region: "north" });
  const proved = await person("ivy@owner.example", { client_id: "C-3" });
  await person("jon@owner.example", {});
  // Ivy's address is proved: she carries the built-in `email` too.
  await t.db
    .updateTable("end_user")
    .set({ email_proved_at: new Date() })
    .where("id", "=", proved)
    .execute();

  // Another tenant's people are not counted.
  const other = (await t.admin.post("/tenants", { slug: "other", name: "Other" })).body.id;
  await t.db
    .insertInto("end_user")
    .values({
      id: crypto.randomUUID(),
      tenant_id: other,
      email: "x@other.example",
      attributes: JSON.stringify({ client_id: "Z", secret_name: "Z" }),
    })
    .execute();
}, 60_000);

afterAll(async () => {
  await t.stop();
});

const expected = [
  { name: "client_id", count: 3 },
  { name: "email", count: 1, builtIn: true },
  { name: "region", count: 1 },
];

describe("attribute names (#297)", () => {
  test("a row rule's editor is given every name its people carry, with how many carry it", async () => {
    const read = await alice.get(`/tenants/${tenant}/workspaces/${dev}/attribute-names`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.items).toEqual(expected);
    // Names and counts only: never a value.
    const text = JSON.stringify(read.body);
    for (const value of ["C-1", "C-2", "C-3", "north", "ivy@owner.example"]) {
      expect(text).not.toContain(value);
    }
  });

  test("the tenant's list of end users gives the same names, for a person's Attributes", async () => {
    const read = await alice.get(`/tenants/${tenant}/end-users/attribute-names`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.items).toEqual(expected);
  });

  test("someone who may not change a table's rules is refused", async () => {
    const viewer = await member("vic@names.example", roles.viewer as string, dev);
    const refused = await viewer.get(`/tenants/${tenant}/workspaces/${dev}/attribute-names`);
    expect(refused.status).toBe(403);
    // A developer may change the rules, and is given the names.
    const developer = await member("dee@names.example", roles.developer as string, dev);
    const given = await developer.get(`/tenants/${tenant}/workspaces/${dev}/attribute-names`);
    expect(given.status, JSON.stringify(given.body)).toBe(200);
    expect(given.body.items).toEqual(expected);
  });
});
