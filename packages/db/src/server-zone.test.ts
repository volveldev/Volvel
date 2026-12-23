import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Database } from "./database.js";
import { type DataStore, openDataStore } from "./datastore.js";
import { createTestDatabase, type TestDatabase } from "./testing.js";

/**
 * A server, or one database of it, may be set to any time zone. A day is a day in UTC all the
 * same (#1066), so every connection the platform makes works in UTC: its own, and those of a
 * tenant's data store, the instance's or one of the tenant's own.
 */
let made: TestDatabase;
let own: TestDatabase;
let database: Database;
const stores: DataStore[] = [];

const inLosAngeles = async () => {
  const one = await createTestDatabase();
  const plain = new Database({ connectionString: one.connectionString });
  const name = new URL(one.connectionString).pathname.slice(1);
  await sql`alter database ${sql.id(name)} set timezone to 'America/Los_Angeles'`.execute(
    plain.router.platform(),
  );
  await plain.close();
  return one;
};

beforeAll(async () => {
  [made, own] = await Promise.all([inLosAngeles(), inLosAngeles()]);
  database = new Database({ connectionString: made.connectionString });
  await database.migrate();
  const secret = Buffer.alloc(32, 7);
  stores.push(await database.openDataStore(secret));
  stores.push(await openDataStore({ connectionString: own.connectionString, secret }));
});

afterAll(async () => {
  for (const store of stores) await store.close();
  await database?.close();
  await Promise.all([made?.drop(), own?.drop()]);
});

const zoneOf =
  "select current_setting('TimeZone') as zone, '2026-12-05 03:00+00'::timestamptz::date::text as day";

describe("a database set to another time zone", () => {
  test.each([
    ["the instance's", 0],
    ["a tenant's own", 1],
  ])("%s: each connection of its data store works in UTC", async (_, at) => {
    const store = stores[at] as DataStore;
    for (const db of [store.owner, store.rows, store.models]) {
      const found = await sql.raw(zoneOf).execute(db);
      expect(found.rows).toEqual([{ zone: "UTC", day: "2026-12-05" }]);
    }
    const landing = await store.landing();
    try {
      const found = await landing?.client.query(zoneOf);
      expect(found?.rows).toEqual([{ zone: "UTC", day: "2026-12-05" }]);
    } finally {
      landing?.release();
    }
  });

  test("the connection that holds locks outside the pool works in UTC", async () => {
    const session = await database.openSession(() => {});
    try {
      // A session gives no rows back, so this fails when the zone is another one.
      await session.query("select 1 / (current_setting('TimeZone') = $1)::int", ["UTC"]);
    } finally {
      session.close();
    }
  });
});
