import { randomBytes } from "node:crypto";
import { type IncomingMessage, request } from "node:http";
import type { AddressInfo } from "node:net";
import { Database, newId, sql } from "@volvel/db";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { exportLimits } from "./routes/portability.js";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/** One export of a tenant at a time holds for all the replicas of an instance (#1413). */

let t: TestApp;
let other: TestApp["app"];
let database: Database;
let otherLimits: typeof exportLimits;
let ports: { one: number; two: number };
const tenants: { id: string; client: Client }[] = [];
let held: IncomingMessage[] = [];

beforeAll(async () => {
  t = await startTestApp();
  for (const slug of ["rep-a", "rep-b"]) {
    const made = await tenantWith(t, slug, ["alice"]);
    tenants.push({ id: made.id, client: made.clients.alice as Client });
    // More than the buffers of a connection hold, so an export that nobody reads stays open.
    const details = JSON.stringify({ filler: randomBytes(12 * 1024 * 1024).toString("hex") });
    await sql`
      insert into audit_entry (id, tenant_id, actor_type, action, target_type, details)
      values (${newId()}, ${made.id}, 'system', 'test.filler', 'tenant', ${details})
    `.execute(t.db);
  }
  const { rows } = await sql<{ name: string }>`select current_database() as name`.execute(t.db);
  const url = new URL(process.env.TEST_DATABASE_URL as string);
  url.pathname = `/${rows[0]?.name}`;
  // A second process has its own copy of every module, and its own counts.
  vi.resetModules();
  const { buildApp } = await import("./app.js");
  otherLimits = (await import("./routes/portability.js")).exportLimits;
  database = new Database({ connectionString: url.href, maxConnections: 6 });
  const { storage } = t.kernel;
  other = await buildApp({ database, storage, version: "1.2.3", config: { ...t.config } });
  await t.app.listen({ host: "127.0.0.1", port: 0 });
  await other.listen({ host: "127.0.0.1", port: 0 });
  const portOf = (app: TestApp["app"]) => (app.server.address() as AddressInfo).port;
  ports = { one: portOf(t.app), two: portOf(other) };
}, 120_000);
afterEach(async () => {
  for (const res of held) res.destroy();
  held = [];
  await vi.waitFor(async () => expect(await holders()).toEqual([]), 10_000);
});
afterAll(async () => {
  await other?.close();
  await database?.close();
  await t?.stop();
});

/** The connections that hold a place for an export. */
const holders = async () =>
  (
    await sql<{ pid: number }>`
      select l.pid from pg_locks l join pg_stat_activity a using (pid)
      where l.locktype = 'advisory' and l.granted and a.datname = current_database()
        and a.application_name = 'volvel-holds'
    `.execute(t.db)
  ).rows.map((row) => row.pid);

/** Asks a replica for an export and reads none of it. */
const ask = (port: number, who = tenants[0]) =>
  new Promise<{ status: number; headers: IncomingMessage["headers"]; text: () => Promise<string> }>(
    (resolve, reject) => {
      const body = JSON.stringify({ passphrase: "a-long-enough-passphrase" });
      const path = `/api/v1/tenants/${who?.id}/exports`;
      const headers = {
        ...who?.client.headers,
        origin: t.config.publicUrl,
        "content-type": "application/json",
        "content-length": String(body.length),
      };
      const req = request({ host: "127.0.0.1", port, method: "POST", path, headers }, (res) => {
        res.pause();
        res.on("error", () => undefined);
        held.push(res);
        const text = async () => {
          let all = "";
          for await (const chunk of res) all += chunk;
          return all;
        };
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text });
      });
      req.on("error", reject);
      req.end(body);
    },
  );

test("a tenant that one replica exports is refused by the other, with the same answer", async () => {
  expect((await ask(ports.one)).status).toBe(200);
  const [same, second] = [await ask(ports.one), await ask(ports.two)];
  expect(same.status, "control: the same replica").toBe(429);
  expect(second.status, "the other replica").toBe(429);
  expect(second.headers["retry-after"]).toBe(same.headers["retry-after"]);
  const words = async (one: typeof same) => JSON.parse(await one.text()).detail;
  expect(await words(second)).toBe(await words(same));
  expect((await ask(ports.two, tenants[1])).status, "another tenant").toBe(200);
});

test("its place is free for the other replica when the export ends", async () => {
  expect((await ask(ports.one)).status).toBe(200);
  expect((await ask(ports.two)).status).toBe(429);
  held[0]?.destroy();
  await vi.waitFor(async () => expect((await ask(ports.two)).status).toBe(200), 5000);
});

test("a replica that is gone holds no place", async () => {
  expect((await ask(ports.one)).status).toBe(200);
  const [holder] = await holders();
  expect(holder).toBeDefined();
  await sql`select pg_terminate_backend(${holder})`.execute(t.db);
  expect((await ask(ports.two)).status).toBe(200);
});

test("the setting for one tenant counts the exports of every replica", async () => {
  exportLimits.perTenant = 2;
  otherLimits.perTenant = 2;
  try {
    expect((await ask(ports.one)).status).toBe(200);
    expect((await ask(ports.two)).status).toBe(200);
    expect((await ask(ports.two)).status).toBe(429);
  } finally {
    exportLimits.perTenant = 1;
    otherLimits.perTenant = 1;
  }
});

test("an export that cannot take its place is refused and leaves none taken", async () => {
  const { openSession } = t.kernel;
  t.kernel.openSession = () => Promise.reject(new Error("no connection"));
  try {
    expect((await ask(ports.one)).status).toBe(500);
  } finally {
    t.kernel.openSession = openSession;
  }
  expect((await ask(ports.one)).status).toBe(200);
});
