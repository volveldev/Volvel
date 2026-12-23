import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestApp, type TestApp } from "./testing.js";

/** The tenant list offers what opens: a tenant a member is suspended in is not in it (SHL-15). */

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

test("a member suspended in a tenant does not see it in the tenant list", async () => {
  const kept = (await t.admin.post("/tenants", { slug: "kept", name: "Kept", addCreator: true }))
    .body.id;
  const left = (await t.admin.post("/tenants", { slug: "left", name: "Left", addCreator: true }))
    .body.id;
  const password = "a-good-long-password";
  let sam = "";
  for (const tenant of [kept, left]) {
    const made = await t.admin.post(`/tenants/${tenant}/members`, {
      email: "sam@list.example",
      name: "Sam",
      password,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    sam = made.body.id ?? sam;
    // Sam's owner has proved the account (a mailed link), so a second tenant adding it ends nothing.
    await t.db.updateTable("member").set({ proved_at: new Date() }).where("id", "=", sam).execute();
  }
  const client = await t.signIn("sam@list.example", password);
  const slugs = async () =>
    ((await client.get("/tenants")).body.items as { slug: string }[]).map((i) => i.slug).sort();
  expect(await slugs()).toEqual(["kept", "left"]);
  const suspended = await t.admin.patch(`/tenants/${left}/members/${sam}`, { suspended: true });
  expect(suspended.status, JSON.stringify(suspended.body)).toBe(200);
  expect(await slugs()).toEqual(["kept"]);
});

test("the list and one tenant say whether the caller may rename it (SHL-11)", async () => {
  const id = (await t.admin.post("/tenants", { slug: "named", name: "Named", addCreator: true }))
    .body.id;
  const row = (await t.admin.get("/tenants")).body.items.find(
    (one: { id: string }) => one.id === id,
  );
  expect(row.mayRename).toBe(true);
  expect((await t.admin.get(`/tenants/${id}`)).body.mayRename).toBe(true);
  const made = await t.admin.post(`/tenants/${id}/members`, {
    email: "reader@list.example",
    name: "Reader",
    password: "a-good-long-password",
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const reader = await t.signIn("reader@list.example", "a-good-long-password");
  const seen = (await reader.get("/tenants")).body.items.find(
    (one: { id: string }) => one.id === id,
  );
  // A member added with no role reads the tenant but may not change it.
  expect(seen?.mayRename).toBe(false);
});

test("an operator who is not in a tenant is told they may change it when the route lets them (P31)", async () => {
  const id = (
    await t.admin.post("/tenants", { slug: "outside", name: "Outside", addCreator: false })
  ).body.id;
  const row = (await t.admin.get("/tenants")).body.items.find(
    (one: { id: string }) => one.id === id,
  );
  const patched = await t.admin.patch(`/tenants/${id}`, { consoleCode: false });
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  expect(row.mayRename).toBe(true);
  expect((await t.admin.get(`/tenants/${id}`)).body.mayRename).toBe(true);
});

/** A person who belongs to two tenants, visited in the console in this order. */
async function inTwo(name: string) {
  const ids: string[] = [];
  let member = "";
  for (const slug of [`${name}-stays`, `${name}-left`]) {
    const { id } = (await t.admin.post("/tenants", { slug, name: slug, addCreator: true })).body;
    const made = await t.admin.post(`/tenants/${id}/members`, {
      email: `${name}@list.example`,
      ...(member ? {} : { name, password: "a-good-long-password" }),
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    member = made.body.id;
    ids.push(id);
  }
  const person = await t.signIn(`${name}@list.example`, "a-good-long-password");
  const [stays, left] = ids as [string, string];
  for (const tenantId of [stays, left]) {
    expect((await person.put("/me/recent", { tenantId })).status).toBe(204);
  }
  return { person, member, stays, left };
}
const recent = async (client: { get: TestApp["admin"]["get"] }) =>
  ((await client.get("/me/recent")).body.items as { tenantId: string }[]).map((i) => i.tenantId);

test("the places to come back to leave out a tenant the person was removed from", async () => {
  const { person, member, stays, left } = await inTwo("removed");
  expect(await recent(person)).toEqual([left, stays]);
  expect((await t.admin.delete(`/tenants/${left}/members/${member}`)).status).toBe(204);
  expect(await recent(person)).toEqual([stays]);
});

test("and one the person is suspended in, until they are resumed", async () => {
  const { person, member, stays, left } = await inTwo("paused");
  await t.admin.patch(`/tenants/${left}/members/${member}`, { suspended: true });
  expect(await recent(person)).toEqual([stays]);
  await t.admin.patch(`/tenants/${left}/members/${member}`, { suspended: false });
  expect(await recent(person)).toEqual([left, stays]);
});

test("an operator comes back to a tenant for as long as an access grant opens it", async () => {
  const { id } = (
    await t.admin.post("/tenants", { slug: "granted", name: "Granted", addCreator: true })
  ).body;
  await t.admin.put("/me/recent", { tenantId: id });
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("name", "=", "tenant_admin")
    .where("builtin", "=", true)
    .executeTakeFirstOrThrow();
  const grant = await t.admin.post(`/tenants/${id}/access-grants`, {
    reason: "Support",
    roleId: role.id,
  });
  expect(grant.status, JSON.stringify(grant.body)).toBe(201);
  const mine = t.db.updateTable("tenant_member").where("tenant_id", "=", id);
  await mine.set({ suspended_at: new Date() }).execute();
  expect(await recent(t.admin)).toContain(id);
  await t.db.deleteFrom("tenant_member").where("tenant_id", "=", id).execute();
  expect(await recent(t.admin)).toContain(id);
  await t.db
    .updateTable("access_grant")
    .set({ revoked_at: new Date() })
    .where("id", "=", grant.body.id)
    .execute();
  expect(await recent(t.admin)).not.toContain(id);
});

test("a suspended member is told that they are suspended, and not to ask for a role", async () => {
  const { person, member, left } = await inTwo("told");
  const refused = async () => (await person.get(`/tenants/${left}/bindings`)).body.detail;
  expect(await refused()).toBe("This needs the binding:read permission.");
  await t.admin.patch(`/tenants/${left}/members/${member}`, { suspended: true });
  expect(await refused()).toBe(
    "You are suspended in this tenant, so your roles here do not count. Ask an administrator of the tenant to resume you.",
  );
  expect((await person.get(`/tenants/${left}/bindings`)).body.code).toBe("membership_suspended");
  // Someone who is not in the tenant is told nothing about it.
  const { person: other } = await inTwo("other");
  expect((await other.get(`/tenants/${left}/bindings`)).status).toBe(404);
});
