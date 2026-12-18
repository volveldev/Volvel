import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";

let t: TestApp;
let roles: Record<string, string>;

beforeAll(async () => {
  t = await startTestApp();
  roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

/** A tenant with one admin, Ann, signed in. */
async function tenantWith(slug: string) {
  const id = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
  const grant = await t.admin.post(`/tenants/${id}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const ann = await t.admin.post(`/tenants/${id}/members`, {
    email: `ann@${slug}.example`,
    name: "Ann",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${id}/bindings`, {
    principalType: "member",
    principalId: ann.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${id}/access-grants/${grant.body.id}`);
  return { id, annId: ann.body.id as string, ann: await t.signIn(`ann@${slug}.example`, PASSWORD) };
}

const tokenOf = (url: string) => new URL(url).searchParams.get("token") as string;

describe("an end user's invitation and reset links", () => {
  test("an end-user link ends when its maker can no longer make it", async () => {
    const a = await tenantWith("eulinks");
    const invited = await a.ann.post(`/tenants/${a.id}/end-users`, {
      email: "erin@eulinks.example",
      name: "Erin",
    });
    expect(invited.status, JSON.stringify(invited.body)).toBe(201);
    const reset = await a.ann.post(`/tenants/${a.id}/end-users/${invited.body.endUser.id}/links`, {
      purpose: "reset",
    });
    expect(reset.status, JSON.stringify(reset.body)).toBe(201);
    await t.db
      .deleteFrom("binding")
      .where("principal_type", "=", "member")
      .where("principal_id", "=", a.annId)
      .execute();
    const set = await t.anonymous.post(`/tenants/${a.id}/end-user-auth/passwords`, {
      token: tokenOf(reset.body.url),
      password: PASSWORD,
    });
    expect(set.status, JSON.stringify(set.body)).toBe(410);
  });

  test("an end-user link works while its maker still holds end_user:write", async () => {
    const a = await tenantWith("eulinksok");
    const invited = await a.ann.post(`/tenants/${a.id}/end-users`, {
      email: "erin@eulinksok.example",
      name: "Erin",
    });
    const set = await t.anonymous.post(`/tenants/${a.id}/end-user-auth/passwords`, {
      token: tokenOf(invited.body.invitation.url),
      password: PASSWORD,
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
  });

  test("a link handed back never proves an address", async () => {
    const a = await tenantWith("euproof");
    const provedOf = async (id: string) =>
      (
        await t.db
          .selectFrom("end_user")
          .select("email_proved_at")
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).email_proved_at;

    // No mail: the link comes back to whoever made it, and using it proves nothing.
    const handed = await a.ann.post(`/tenants/${a.id}/end-users`, {
      email: "hal@euproof.example",
      name: "Hal",
    });
    expect(handed.body.invitation).toMatchObject({ emailed: false });
    expect(handed.body.invitation.url).toContain("token=");
    const set = await t.anonymous.post(`/tenants/${a.id}/end-user-auth/passwords`, {
      token: tokenOf(handed.body.invitation.url),
      password: PASSWORD,
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(await provedOf(handed.body.endUser.id)).toBeNull();

    // Mail: the link goes only to the address, is not handed back, and using it proves it (#31).
    const sent: { to: string; text: string }[] = [];
    t.kernel.mail.deliver = async (message) => {
      sent.push(message);
    };
    try {
      const mailed = await a.ann.post(`/tenants/${a.id}/end-users`, {
        email: "mia@euproof.example",
        name: "Mia",
      });
      expect(mailed.body.invitation).toMatchObject({ emailed: true, url: null });
      const reset = await a.ann.post(`/tenants/${a.id}/end-users/${handed.body.endUser.id}/links`, {
        purpose: "reset",
      });
      expect(reset.body).toMatchObject({ emailed: true, url: null });
      const url = /http\S+/.exec(sent.find((one) => one.to === "mia@euproof.example")?.text ?? "");
      const used = await t.anonymous.post(`/tenants/${a.id}/end-user-auth/passwords`, {
        token: tokenOf(url?.[0] as string),
        password: PASSWORD,
      });
      expect(used.status, JSON.stringify(used.body)).toBe(200);
      expect(await provedOf(mailed.body.endUser.id)).not.toBeNull();
    } finally {
      t.kernel.mail.deliver = undefined;
    }
  });
});
