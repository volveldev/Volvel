import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { closeOpenTransactions } from "./open-transaction.js";
import { createTestDatabase, type TestDatabase } from "./testing.js";

let testDb: TestDatabase;
let pool: pg.Pool;
const said: string[] = [];

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = closeOpenTransactions(
    new pg.Pool({ connectionString: testDb.connectionString, max: 1 }),
    (error) => said.push(error.message),
  );
  await pool.query("create table kept (n int)");
});
afterAll(async () => {
  await pool.end();
  await testDb.drop();
});

const pidOf = async (on: pg.Pool | pg.PoolClient) =>
  (await on.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]?.pid;

test.each([
  ["in progress", "insert into kept values (1)"],
  ["that failed", "select 1/0"],
])("a connection given back with a transaction %s is closed, and said", async (_, statement) => {
  said.length = 0;
  const client = await pool.connect();
  const before = await pidOf(client);
  await client.query("begin");
  await client.query(statement).catch(() => {});
  client.release();
  // The pool has room for one, so this waits for nothing that is still counted.
  expect(await pidOf(pool)).not.toBe(before);
  expect(said).toEqual([expect.stringContaining("with a transaction still open")]);
  expect(said[0]).not.toContain("insert");
  expect((await pool.query("select * from kept")).rows).toEqual([]);
  expect(pool.totalCount).toBe(1);
});

test("a connection whose transaction ended is kept, and nothing is said", async () => {
  said.length = 0;
  const before = await pidOf(pool);
  for (const end of ["commit", "rollback"]) {
    const client = await pool.connect();
    await client.query("begin");
    await client.query("select 1");
    await client.query(end);
    client.release();
  }
  expect(await pidOf(pool)).toBe(before);
  expect(said).toEqual([]);
});
