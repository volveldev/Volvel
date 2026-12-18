import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { createTestDatabase, type TestDatabase } from "@volvel/db/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * A database location's address. Tenants on a location read their rows from wherever it points,
 * so a new address either reaches the same database, or every tenant there is told why it moved.
 */

// biome-ignore lint/suspicious/noExplicitAny: bodies are inspected freely
type Any = any;

let t: TestApp;
let first: TestDatabase;
let second: TestDatabase;
let instanceKey: Client;
let memberKey: Client;

/** The same database, spelled another way: what a new host name or a replica that took over gives. */
const respelled = (connectionString: string) => {
  const address = new URL(connectionString);
  address.searchParams.set("application_name", "spelled-again");
  return address.toString();
};

const put = (as: Client, name: string, body: Record<string, unknown>) =>
  as.put(`/instance/database-locations/${name}`, body);

async function tenantOn(location: string, slug: string): Promise<string> {
  const made = await t.admin.post("/tenants", {
    slug,
    name: slug,
    dataLocation: location,
    addCreator: true,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.id;
}

async function removeTenant(id: string, slug: string) {
  const gone = await t.admin.post(`/tenants/${id}/deletion`, { confirm: slug });
  expect(gone.status, JSON.stringify(gone.body)).toBe(204);
}

const instanceEntries = async () =>
  (await t.admin.get("/audit?action=database_location.set")).body.items as Any[];
const tenantEntries = async (tenant: string) =>
  (await t.admin.get(`/tenants/${tenant}/audit?action=database_location.address_changed`)).body
    .items as Any[];

beforeAll(async () => {
  t = await startTestApp();
  [first, second] = await Promise.all([createTestDatabase(), createTestDatabase()]);
  const account = await t.admin.post("/instance/service-accounts", {
    name: "locations",
    role: "instance_operator",
  });
  expect(account.status, JSON.stringify(account.body)).toBe(201);
  const key = await t.admin.post(`/instance/service-accounts/${account.body.id}/api-keys`, {
    name: "locations",
  });
  expect(key.status, JSON.stringify(key.body)).toBe(201);
  instanceKey = t.withKey(key.body.token);
  const own = await t.admin.post("/api-keys", { name: "own" });
  expect(own.status, JSON.stringify(own.body)).toBe(201);
  memberKey = t.withKey(own.body.token);
}, 60_000);

afterAll(async () => {
  await t?.stop();
  await Promise.all([first?.drop(), second?.drop()]);
}, 60_000);

describe("a location no tenant uses", () => {
  test("changes its address freely for a signed-in operator, with no reason", async () => {
    expect((await put(t.admin, "free", { connectionString: first.connectionString })).status).toBe(
      204,
    );
    const moved = await put(t.admin, "free", { connectionString: second.connectionString });
    expect(moved.status, JSON.stringify(moved.body)).toBe(204);
    const entry = (await instanceEntries())[0];
    expect(entry.details).toMatchObject({ name: "free" });
    expect(entry.details).not.toHaveProperty("reason");
    expect((await t.admin.delete("/instance/database-locations/free")).status).toBe(204);
  });

  test("an instance API key registers, describes and removes a location, and leaves its address to a signed-in operator", async () => {
    for (const key of [instanceKey, memberKey]) {
      const registered = await put(key, "by-key", {
        connectionString: first.connectionString,
        description: "made with a key",
      });
      expect(registered.status, JSON.stringify(registered.body)).toBe(204);
      // The same address again is not a change of address.
      expect((await put(key, "by-key", { connectionString: first.connectionString })).status).toBe(
        204,
      );
      expect((await put(key, "by-key", { description: "described with a key" })).status).toBe(204);
      const moved = await put(key, "by-key", { connectionString: second.connectionString });
      expect(moved.status, JSON.stringify(moved.body)).toBe(403);
      expect(moved.body.detail).toMatch(/operator signed in to the console/);
      expect(moved.body.detail).toMatch(/An API key can register a location/);
      // It still points where it did.
      const row = (await t.admin.get("/instance/database-locations")).body.items.find(
        (one: Any) => one.name === "by-key",
      );
      expect(row.database).toBe(new URL(first.connectionString).pathname.slice(1));
      expect((await key.delete("/instance/database-locations/by-key")).status).toBe(204);
    }
  });
});

describe("a location tenants use", () => {
  let tenant: string;
  let other: string;

  beforeAll(async () => {
    expect((await put(t.admin, "used", { connectionString: first.connectionString })).status).toBe(
      204,
    );
    tenant = await tenantOn("used", "on-used");
    other = await tenantOn("used", "also-on-used");
  }, 60_000);

  afterAll(async () => {
    await removeTenant(tenant, "on-used");
    await removeTenant(other, "also-on-used");
    await t.admin.delete("/instance/database-locations/used");
  }, 60_000);

  test("moves at once to a new address of the same database, and its tenants' logs stay as they were", async () => {
    const moved = await put(t.admin, "used", {
      connectionString: respelled(first.connectionString),
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(204);
    expect((await instanceEntries())[0].details).toMatchObject({
      name: "used",
      tenants: 2,
      sameDatabase: true,
    });
    expect(await tenantEntries(tenant)).toEqual([]);
    expect(await tenantEntries(other)).toEqual([]);
  });

  test("moves to another database only with a reason, and every tenant there sees it in its audit log", async () => {
    const asked = await put(t.admin, "used", { connectionString: second.connectionString });
    expect(asked.status, JSON.stringify(asked.body)).toBe(400);
    expect(asked.body.detail).toMatch(/The new address reaches another database/);
    expect(asked.body.detail).toMatch(/2 tenants keep their tables in "used"/);
    expect(asked.body.errors).toEqual([expect.objectContaining({ path: "/body/reason" })]);
    // The field says why a reason is asked for, where the person types it.
    expect(asked.body.errors[0].message).toMatch(/^The new address reaches another database\./);
    expect(
      (await put(t.admin, "used", { connectionString: second.connectionString, reason: "  " }))
        .status,
    ).toBe(400);
    // Nothing changed: it still reaches the first database.
    const before = (await t.admin.get("/instance/database-locations")).body.items.find(
      (one: Any) => one.name === "used",
    );
    expect(before.database).toBe(new URL(first.connectionString).pathname.slice(1));

    const tooLong = await put(t.admin, "used", {
      connectionString: second.connectionString,
      reason: "x".repeat(501),
    });
    expect(tooLong.status).toBe(400);

    const reason = "The first server is retired; its copy was restored on the second.";
    const moved = await put(t.admin, "used", {
      connectionString: second.connectionString,
      reason: `  ${reason} `,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(204);
    const instance = (await instanceEntries())[0];
    expect(instance.details).toMatchObject({
      name: "used",
      tenants: 2,
      sameDatabase: false,
      reason,
    });
    expect(instance.targetLabel).toBe("used");
    for (const one of [tenant, other]) {
      const entries = await tenantEntries(one);
      expect(entries).toHaveLength(1);
      expect(entries[0].details).toMatchObject({
        name: "used",
        database: new URL(second.connectionString).pathname.slice(1),
        from: { database: new URL(first.connectionString).pathname.slice(1) },
        reason,
      });
      expect(JSON.stringify(entries[0])).not.toMatch(/postgres:\/\/|password/);
      // The log says which location moved, by its name.
      expect(entries[0].targetLabel).toBe("used");
    }
  });

  test("asks for a reason when the database it points at now does not answer, since the two cannot be compared", async () => {
    // Its server is gone: the stored address reaches nothing.
    await t.db
      .updateTable("database_location")
      .set({
        connection_encrypted: t.kernel.data.seal(
          "used",
          "postgres://nobody:nothing@127.0.0.1:1/none",
        ),
        updated_at: new Date(),
      })
      .where("name", "=", "used")
      .execute();
    await t.kernel.data.forget("used");
    const asked = await put(t.admin, "used", { connectionString: second.connectionString });
    expect(asked.status, JSON.stringify(asked.body)).toBe(400);
    expect(asked.body.detail).toMatch(/does not answer, so Volvel cannot compare the two/);
    const moved = await put(t.admin, "used", {
      connectionString: second.connectionString,
      reason: "The old server is down for good; the replica is the database now.",
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(204);
    expect(await tenantEntries(tenant)).toHaveLength(2);
  });

  test("is not given a new address with an instance API key, even of the same database", async () => {
    for (const key of [instanceKey, memberKey]) {
      const refused = await put(key, "used", {
        connectionString: respelled(second.connectionString),
        reason: "A key cannot give one.",
      });
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
      // Its description is still the key's to change.
      expect((await put(key, "used", { description: "for two tenants" })).status).toBe(204);
    }
  });
});

describe("a location whose server stops answering while the instance has it open", () => {
  test("asks for a reason, and then moves, as when its server was gone before", async () => {
    // The tenant's database is reached through a relay, which then goes away: the instance
    // still holds the store it opened, and its server no longer answers.
    const target = new URL(first.connectionString);
    const sockets = new Set<Socket>();
    const relay = createServer((inbound) => {
      const outbound = connect(Number(target.port || 5432), target.hostname);
      for (const one of [inbound, outbound]) {
        sockets.add(one);
        one.on("error", () => {});
        one.on("close", () => sockets.delete(one));
      }
      inbound.pipe(outbound).pipe(inbound);
    });
    await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
    const relayed = new URL(first.connectionString);
    relayed.hostname = "127.0.0.1";
    relayed.port = String((relay.address() as AddressInfo).port);
    const registered = await put(t.admin, "relayed", { connectionString: relayed.toString() });
    expect(registered.status, JSON.stringify(registered.body)).toBe(204);
    const tenant = await tenantOn("relayed", "on-relayed");
    await t.kernel.data.location("relayed");
    const closed = new Promise<void>((resolve) => relay.close(() => resolve()));
    for (const one of sockets) one.destroy();
    await closed;

    const asked = await put(t.admin, "relayed", { connectionString: first.connectionString });
    expect(asked.status, JSON.stringify(asked.body)).toBe(400);
    expect(asked.body.errors[0].message).toMatch(/does not answer, so Volvel cannot compare/);
    const reason = "The relay is gone; the tenant's database is reached directly now.";
    const moved = await put(t.admin, "relayed", {
      connectionString: first.connectionString,
      reason,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(204);
    const entries = await tenantEntries(tenant);
    expect(entries).toHaveLength(1);
    expect(entries[0].details).toMatchObject({ name: "relayed", reason });

    await removeTenant(tenant, "on-relayed");
    expect((await t.admin.delete("/instance/database-locations/relayed")).status).toBe(204);
  }, 60_000);
});
