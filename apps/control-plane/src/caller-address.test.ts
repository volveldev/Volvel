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
