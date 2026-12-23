import { afterAll, beforeAll, expect, test } from "vitest";
import { ADMIN, startTestApp, type TestApp } from "./testing.js";

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t.stop();
});

const ORIGIN = "http://localhost:8080";

/** What the proxy in front says of the caller, and the address that is on the record. */
const callers = [
  ["2001:db8:1:4::77", "2001:db8:1:4::77"],
  ["[2001:db8:1:4::78]:40001", "2001:db8:1:4::78"],
  ["203.0.113.9:40001", "203.0.113.9"],
  ["::ffff:203.0.113.10", "203.0.113.10"],
  ["203.0.113.11", "203.0.113.11"],
  // Not an address, so there is none on the record.
  ["somewhere", null],
] as const;

test.each(callers)("a member who comes from %s is on record as %s", async (said, address) => {
  const headers = { origin: ORIGIN, "x-forwarded-for": said };
  const signedIn = await t.app.inject({
    method: "POST",
    url: "/api/v1/auth/sign-in/email",
    headers,
    payload: ADMIN,
  });
  expect(signedIn.statusCode).toBe(200);
  const cookie = signedIn.cookies.map((one) => `${one.name}=${one.value}`).join("; ");

  // The session, as the person's own list shows it.
  const sessions = await t.app.inject({
    url: "/api/v1/auth/list-sessions",
    headers: { ...headers, cookie },
  });
  const listed = (sessions.json() as { ipAddress: string | null }[]).map((one) => one.ipAddress);
  expect(listed).toContain(address);

  // The sign-in, and what the member does next, name the same address.
  const slug = `t${callers.findIndex(([one]) => one === said)}`;
  const made = await t.app.inject({
    method: "POST",
    url: "/api/v1/tenants",
    headers: { ...headers, cookie },
    payload: { slug, name: slug },
  });
  expect(made.statusCode).toBe(201);
  const entries = await t.db
    .selectFrom("audit_entry")
    .select(["action", "ip_address"])
    .where("action", "in", ["member.signed_in", "tenant.created"])
    .orderBy("id", "desc")
    .limit(2)
    .execute();
  expect(entries).toEqual([
    { action: "tenant.created", ip_address: address },
    { action: "member.signed_in", ip_address: address },
  ]);
});

test("what a member does with their own account, and a refused sign-in, name the address", async () => {
  const email = "dana@ops.example";
  const { body: dana } = await t.admin.post("/members", {
    email,
    name: "Dana",
    password: "a-good-long-password",
  });
  const from = { origin: ORIGIN, "x-forwarded-for": "2001:db8:1:4::79", "user-agent": "a browser" };
  const post = (path: string, payload: object, cookie = "") =>
    t.app.inject({
      method: "POST",
      url: `/api/v1/auth${path}`,
      headers: { ...from, cookie },
      payload,
    });
  const signedIn = await post("/sign-in/email", { email, password: "a-good-long-password" });
  const cookie = signedIn.cookies.map((one) => `${one.name}=${one.value}`).join("; ");
  expect((await post("/update-user", { name: "Dana D" }, cookie)).statusCode).toBe(200);
  const passwords = {
    currentPassword: "a-good-long-password",
    newPassword: "another-long-password",
  };
  expect((await post("/change-password", passwords, cookie)).statusCode).toBe(200);
  expect((await t.admin.patch(`/members/${dana.id}`, { disabled: true })).status).toBe(200);
  const refused = await post("/sign-in/email", { email, password: "another-long-password" });
  expect(refused.statusCode).toBe(401);

  const entries = await t.db
    .selectFrom("audit_entry")
    .select(["action", "ip_address", "user_agent"])
    .where("target_id", "=", dana.id)
    .where("action", "in", ["member.renamed", "member.password_changed", "member.sign_in_refused"])
    .orderBy("id")
    .execute();
  const caller = { ip_address: "2001:db8:1:4::79", user_agent: "a browser" };
  expect(entries).toEqual([
    { action: "member.renamed", ...caller },
    { action: "member.password_changed", ...caller },
    { action: "member.sign_in_refused", ...caller },
  ]);
});
