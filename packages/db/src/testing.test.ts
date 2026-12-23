import pg from "pg";
import { afterEach, describe, expect, test, vi } from "vitest";
import { dataRoleName, openDataStore } from "./datastore.js";
import { createTestDatabase, dropTestDatabases, type TestDatabase } from "./testing.js";

const secret = Buffer.alloc(32, 7);
const nameOf = (database: TestDatabase) => new URL(database.connectionString).pathname.slice(1);

/** A database with the role the platform makes for row requests in it. */
async function prepared(): Promise<TestDatabase> {
  const database = await createTestDatabase();
  const store = await openDataStore({ connectionString: database.connectionString, secret });
  await store.close();
  return database;
}

async function query(database: TestDatabase, text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: database.connectionString });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}

/** Which of the databases' roles are on the server, asked from a database that stays. */
async function rolesOf(names: string[]): Promise<string[]> {
  const asking = await createTestDatabase();
  try {
    const rows = await query(asking, "select rolname from pg_roles where rolname = any ($1)", [
      names.map(dataRoleName),
    ]);
    return rows.map((row) => row.rolname);
  } finally {
    await asking.drop();
  }
}

afterEach(() => vi.unstubAllEnvs());

describe("a test database that is dropped", () => {
  test("takes the role the platform made for it along", async () => {
    const database = await prepared();
    expect(await rolesOf([nameOf(database)])).toHaveLength(1);
    await database.drop();
    expect(await rolesOf([nameOf(database)])).toEqual([]);
  });

  test("needs no role: one the platform never opened is dropped too", async () => {
    const database = await createTestDatabase();
    await expect(database.drop()).resolves.toBeUndefined();
  });

  test("leaves no role when many are dropped at once", async () => {
    const databases = await Promise.all(Array.from({ length: 8 }, prepared));
    await Promise.all(databases.map((database) => database.drop()));
    expect(await rolesOf(databases.map(nameOf))).toEqual([]);
  });

  test("says so when its role cannot be dropped", async () => {
    const database = await prepared();
    const other = await createTestDatabase();
    const role = dataRoleName(nameOf(database));
    await query(other, `create table kept (); grant select on kept to "${role}"`);
    try {
      await expect(database.drop()).rejects.toThrow(/cannot be dropped/);
    } finally {
      await other.drop();
      await database.drop();
    }
    expect(await rolesOf([nameOf(database)])).toEqual([]);
  });

  test("by its prefix takes its role along too", async () => {
    const prefix = `testing_${process.pid}`;
    vi.stubEnv("TEST_DATABASE_PREFIX", prefix);
    const names = [nameOf(await prepared()), nameOf(await prepared())];
    vi.unstubAllEnvs();
    expect(await dropTestDatabases(prefix)).toBe(2);
    expect(await rolesOf(names)).toEqual([]);
  });
});
