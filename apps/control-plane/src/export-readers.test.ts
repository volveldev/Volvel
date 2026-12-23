import { randomBytes } from "node:crypto";
import { type IncomingMessage, request } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { newId } from "@volvel/db";
import { afterAll, beforeAll, expect, test } from "vitest";
import { exportLimits, readerBoundStream } from "./routes/portability.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * An export holds a database connection while its reader reads the download. A few slow readers
 * must not take every connection: the instance writes a few exports at once, a tenant one, and
 * a reader that stops taking its export has it ended.
 */
const PASSWORD = "a-good-long-password";
let t: TestApp;
let port: number;
const people: { tenant: string; client: Client }[] = [];
const held: IncomingMessage[] = [];

async function tenantWithAdmin(slug: string) {
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const tenant = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const made = await t.admin.post(`/tenants/${tenant}/members`, {
    email: `admin@${slug}.example`,
    name: "admin",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: made.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  // An export that fits in the connection's own buffers is written to the end whether or not
  // anyone reads it, and gives its place back: on some machines these tenants' did, and the test
  // passed or failed by the size of a buffer. Each tenant now carries more than any buffer holds.
  await t.db
    .insertInto("audit_entry")
    .values({
      id: newId(),
      tenant_id: tenant,
      workspace_id: null,
      actor_type: "system",
      actor_id: null,
      api_key_id: null,
      access_grant_id: null,
      action: "test.filler",
      target_type: "tenant",
      target_id: tenant,
      details: JSON.stringify({ filler: randomBytes(12 * 1024 * 1024).toString("hex") }),
      ip_address: null,
      user_agent: null,
      request_id: null,
    })
    .execute();
  const client = await t.signIn(`admin@${slug}.example`, PASSWORD);
  people.push({ tenant, client });
  return { tenant, client };
}

/** Asks for an export and reads none of it: a reader that has stopped. */
function slowExport(who: { tenant: string; client: Client }) {
  return new Promise<{ status: number; headers: IncomingMessage["headers"]; res: IncomingMessage }>(
    (resolve, reject) => {
      const body = JSON.stringify({ passphrase: "a-long-enough-passphrase" });
      const req = request(
        {
          host: "127.0.0.1",
          port,
          method: "POST",
          path: `/api/v1/tenants/${who.tenant}/exports`,
          headers: {
            ...who.client.headers,
            origin: t.kernel.config.publicUrl,
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
          },
        },
        (res) => {
          res.pause();
          held.push(res);
          resolve({ status: res.statusCode ?? 0, headers: res.headers, res });
        },
      );
      req.on("error", reject);
      req.end(body);
    },
  );
}

/** Lets go of every export still held: a place never waits for the time a stalled one is given. */
function letGo() {
  for (const res of held.splice(0)) res.destroy();
}

/** Asks until there is a place: one let go is given back a moment later. */
async function whenThereIsRoom<T extends { status: number }>(ask: () => Promise<T>): Promise<T> {
  for (;;) {
    const answer = await ask();
    if (answer.status !== 429) return answer;
    await sleep(100);
  }
}

beforeAll(async () => {
  t = await startTestApp();
  await t.app.listen({ host: "127.0.0.1", port: 0 });
  port = (t.app.server.address() as AddressInfo).port;
  for (const slug of ["slow-a", "slow-b", "slow-c", "slow-d"]) await tenantWithAdmin(slug);
}, 60_000);
afterAll(async () => {
  letGo();
  await t?.stop();
});

test("slow readers cannot hold more exports than the instance allows, and the next is told when to come back", async () => {
  const before = { ...exportLimits };
  exportLimits.atOnce = 3;
  exportLimits.stallMs = 60_000;
  try {
    const [a, b, c, d] = people as [
      (typeof people)[0],
      (typeof people)[0],
      (typeof people)[0],
      (typeof people)[0],
    ];
    for (const who of [a, b, c]) expect((await slowExport(who)).status).toBe(200);
    const fourth = await slowExport(d);
    expect(fourth.status).toBe(429);
    expect(Number(fourth.headers["retry-after"])).toBeGreaterThan(0);
    // One tenant has one export at a time, whatever the instance's room.
    exportLimits.atOnce = 10;
    expect((await slowExport(a)).status).toBe(429);
  } finally {
    letGo();
    Object.assign(exportLimits, before);
  }
});

test("an export whose reader stops taking it is ended and its place is given back", async () => {
  const before = { ...exportLimits };
  // No export is ended for its reader yet, however late the next is asked.
  exportLimits.stallMs = Number.POSITIVE_INFINITY;
  try {
    const who = people[3] as (typeof people)[0];
    const first = await whenThereIsRoom(() => slowExport(who));
    expect(first.status).toBe(200);
    // While it is held, the tenant has no second one.
    expect((await slowExport(who)).status).toBe(429);
    // Now it is. Were its place kept, this would ask until the test's time is over.
    exportLimits.stallMs = 400;
    const next = await whenThereIsRoom(() => slowExport(who));
    expect(next.status).toBe(200);
  } finally {
    letGo();
    Object.assign(exportLimits, before);
  }
}, 30_000);

test("an export read in full still works", async () => {
  const who = people[0] as (typeof people)[0];
  const done = await whenThereIsRoom(() =>
    who.client.post(`/tenants/${who.tenant}/exports`, {
      passphrase: "a-long-enough-passphrase",
    }),
  );
  expect(done.status).toBe(200);
});

test("a reader that takes a chunk every so often, never stalling, is still ended after the export's total time", async () => {
  const before = { ...exportLimits };
  exportLimits.stallMs = 5000;
  exportLimits.totalMs = 600;
  try {
    async function* chunks() {
      for (;;) yield Buffer.alloc(64 * 1024);
    }
    let released = false;
    const stream = readerBoundStream(chunks(), () => {
      released = true;
    });
    const ended = new Promise<void>((resolve) => stream.once("close", () => resolve()));
    stream.on("error", () => undefined);
    // One chunk every 100 ms: well inside the stall time, for ever.
    const reader = setInterval(() => stream.read(), 100);
    await Promise.race([ended, sleep(4000)]);
    clearInterval(reader);
    expect(released, "the export kept its place with a reader that never stalled").toBe(true);
  } finally {
    Object.assign(exportLimits, before);
  }
}, 15_000);

test("a tenant may be given more than one export at once", async () => {
  const before = { ...exportLimits };
  exportLimits.perTenant = 2;
  exportLimits.atOnce = 10;
  try {
    const who = people[1] as (typeof people)[0];
    // Both stay open until the test lets them go, however late the third is asked.
    exportLimits.stallMs = Number.POSITIVE_INFINITY;
    expect((await whenThereIsRoom(() => slowExport(who))).status).toBe(200);
    expect((await slowExport(who)).status).toBe(200);
    expect((await slowExport(who)).status).toBe(429);
  } finally {
    letGo();
    Object.assign(exportLimits, before);
  }
}, 30_000);

test("with no time limit, a reader that takes a chunk every so often keeps its export", async () => {
  const before = { ...exportLimits };
  exportLimits.stallMs = 5000;
  exportLimits.totalMs = 0;
  try {
    async function* chunks() {
      for (;;) yield Buffer.alloc(64 * 1024);
    }
    let released = false;
    const stream = readerBoundStream(chunks(), () => {
      released = true;
    });
    stream.on("error", () => undefined);
    const reader = setInterval(() => stream.read(), 100);
    await sleep(1500);
    clearInterval(reader);
    expect(released).toBe(false);
    stream.destroy();
  } finally {
    Object.assign(exportLimits, before);
  }
}, 15_000);

test("the limits are the instance's settings", async () => {
  const before = { ...exportLimits };
  const other = await startTestApp({
    config: {
      limits: {
        ...t.kernel.config.limits,
        exportsAtOnce: 7,
        exportsPerTenant: 2,
        exportStallSeconds: 90,
        exportMaxMinutes: 0,
      },
    },
  });
  try {
    expect(exportLimits).toMatchObject({
      atOnce: 7,
      perTenant: 2,
      stallMs: 90_000,
      totalMs: 0,
      retryAfterSeconds: 30,
    });
  } finally {
    await other.stop();
    Object.assign(exportLimits, before);
  }
}, 60_000);
