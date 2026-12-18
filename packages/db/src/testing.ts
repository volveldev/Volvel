import { randomBytes } from "node:crypto";
import pg from "pg";
import { dataRoleName } from "./datastore.js";

/** The Postgres started by `pnpm stack:up`. */
const DEV_STACK_URL = "postgres://platform:platform@localhost:54329/platform";

/** A prefix is a lowercase SQL name, so it needs no quoting in `create database`. */
function testDatabasePrefix(): string {
  const prefix = process.env.TEST_DATABASE_PREFIX ?? "test";
  if (!/^[a-z][a-z0-9_]{0,30}$/.test(prefix)) {
    throw new Error(
      `TEST_DATABASE_PREFIX must be lowercase letters, digits and "_", starting with a letter: "${prefix}".`,
    );
  }
  return prefix;
}

export interface TestDatabase {
  connectionString: string;
  drop(): Promise<void>;
}

/**
 * Creates an empty throwaway database on the server named by
 * TEST_DATABASE_URL, falling back to the local dev stack. Its name starts with
 * TEST_DATABASE_PREFIX (default `test`), so that a run that may leave some behind (a mutant
 * that times out, scripts/mutation.mjs) can drop its own and no one else's.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const adminUrl = process.env.TEST_DATABASE_URL ?? DEV_STACK_URL;
  const name = `${testDatabasePrefix()}_${randomBytes(8).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  try {
    await admin.connect();
    await admin.query(`create database ${name}`);
  } catch (error) {
    throw new Error(
      `Could not create a test database on ${new URL(adminUrl).host}. Start one with "pnpm stack:up" or set TEST_DATABASE_URL.`,
      { cause: error },
    );
  } finally {
    await admin.end().catch(() => {});
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return {
    connectionString: url.toString(),
    async drop() {
      const client = new pg.Client({ connectionString: adminUrl });
      await client.connect();
      try {
        await client.query(`drop database if exists ${name} with (force)`);
        // The sign-in the platform made for row requests in that database.
        await client.query(`drop role if exists "${dataRoleName(name)}"`).catch(() => {});
      } finally {
        await client.end();
      }
    },
  };
}

/**
 * Drops every database whose name starts with `prefix` and "_", and the sign-in the platform
 * made for each: what a run that set TEST_DATABASE_PREFIX left behind (a test that timed out
 * drops nothing). Answers how many it dropped.
 */
export async function dropTestDatabases(prefix: string): Promise<number> {
  if (!/^[a-z][a-z0-9_]{0,30}$/.test(prefix) || prefix === "test") {
    throw new Error(`Not a prefix of a run's own test databases: "${prefix}".`);
  }
  const client = new pg.Client({
    connectionString: process.env.TEST_DATABASE_URL ?? DEV_STACK_URL,
  });
  await client.connect();
  try {
    const { rows } = await client.query<{ datname: string }>(
      "select datname from pg_database where starts_with(datname, $1)",
      [`${prefix}_`],
    );
    for (const { datname } of rows) {
      await client.query(`drop database if exists "${datname}" with (force)`);
      await client.query(`drop role if exists "${dataRoleName(datname)}"`).catch(() => {});
    }
    return rows.length;
  } finally {
    await client.end();
  }
}
