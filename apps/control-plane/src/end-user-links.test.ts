import { sql } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createPasswordToken, createRequestedResetToken } from "./kernel/endusers.js";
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

describe("two changes to one end user's way in at the same moment", () => {
  /**
   * Runs `first` up to where it makes the hash of the new password, starts `second`, and lets
   * `first` go on when `second` is there too or waits for a lock. So the order is always the same.
   */
  async function together<A, B>(first: () => Promise<A>, second: () => Promise<B>) {
    const { password } = await t.kernel.auth.$context;
    const hash = password.hash;
    let reached = 0;
    let go = () => {};
    const gate = new Promise<void>((resolve) => {
      go = resolve;
    });
    const spy = vi.spyOn(password, "hash").mockImplementation(async (plain) => {
      reached += 1;
      await gate;
      return hash(plain);
    });
    try {
      const one = first();
      await vi.waitFor(() => expect(reached).toBe(1), { timeout: 10_000 });
      let done = false;
      const two = second().finally(() => {
        done = true;
      });
      await vi.waitFor(
        async () => {
          const waiting = await sql<{ n: number }>`
            select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
          `.execute(t.db);
          expect(done || reached === 2 || (waiting.rows[0]?.n ?? 0) > 0).toBe(true);
        },
        { timeout: 10_000, interval: 20 },
      );
      go();
      return await Promise.all([one, two]);
    } finally {
      go();
      spy.mockRestore();
    }
  }

  async function erin(slug: string) {
    const a = await tenantWith(slug);
    const email = `erin@${slug}.example`;
    const made = await a.ann.post(`/tenants/${a.id}/end-users`, { email, name: "Erin" });
    const user = { id: made.body.endUser.id as string, tenantId: a.id };
    const resetLink = async () =>
      (
        (await t.db.transaction().execute((trx) => createRequestedResetToken(trx, user))) as {
          token: string;
        }
      ).token;
    const use = (token: string, password: string) =>
      t.anonymous.post(`/tenants/${a.id}/end-user-auth/passwords`, { token, password });
    const signIn = async (password: string) =>
      (await t.anonymous.post(`/tenants/${a.id}/end-user-auth/sign-in`, { email, password }))
        .status;
    return { ...a, user, invitation: tokenOf(made.body.invitation.url), resetLink, use, signIn };
  }

  test("of two reset links the first sets the password, and the second no longer works", async () => {
    const e = await erin("twolinks");
    const [one, two] = [await e.resetLink(), await e.resetLink()];
    const [first, second] = await together(
      () => e.use(one, "the-first-long-password"),
      () => e.use(two, "the-second-long-password"),
    );
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(second.status, JSON.stringify(second.body)).toBe(410);
    expect(second.body.code).toBe("link_expired");
    expect(await e.signIn("the-first-long-password")).toBe(200);
    expect(await e.signIn("the-second-long-password")).toBe(401);
  });

  test("the same for an invitation and a reset link", async () => {
    const e = await erin("inviteandreset");
    const reset = await e.resetLink();
    const [first, second] = await together(
      () => e.use(e.invitation, "the-first-long-password"),
      () => e.use(reset, "the-second-long-password"),
    );
    expect([first.status, second.status]).toEqual([200, 410]);
  });

  test("an account disabled while its link is used ends up disabled, and both are answered", async () => {
    const e = await erin("linkanddisable");
    const link = await e.resetLink();
    const [used, disabled] = await together(
      () => e.use(link, "the-first-long-password"),
      () => e.ann.patch(`/tenants/${e.id}/end-users/${e.user.id}`, { disabled: true }),
    );
    expect([used.status, disabled.status]).toEqual([200, 200]);
    expect(await e.signIn("the-first-long-password")).toBe(401);
  });

  test("a link that staff make while another one is used waits for it", async () => {
    const e = await erin("linkandnew");
    // The newer one is used: the older one is the first that the new link ends.
    await e.resetLink();
    const link = await e.resetLink();
    const [used, made] = await together(
      () => e.use(link, "the-first-long-password"),
      () => t.db.transaction().execute((trx) => createPasswordToken(trx, e.user, "reset")),
    );
    expect(used.status, JSON.stringify(used.body)).toBe(200);
    expect((await e.use(made.token, "the-second-long-password")).status).toBe(200);
  });
});
