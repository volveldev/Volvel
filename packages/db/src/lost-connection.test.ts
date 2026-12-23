import { type AddressInfo, connect, createServer, Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { type Kysely, sql } from "kysely";
import pg from "pg";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { Database } from "./database.js";
import { openExternalPostgres } from "./external.js";
import {
  endWhenSilent,
  KEEP_ALIVE_MS,
  setConnection,
  surviveLostConnections,
} from "./lost-connection.js";
import { closeOpenTransactions } from "./open-transaction.js";
import type { PlatformSchema } from "./schema.js";
import { createTestDatabase, type TestDatabase } from "./testing.js";

let testDb: TestDatabase;
beforeAll(async () => {
  testDb = await createTestDatabase();
});
afterAll(async () => {
  await testDb.drop();
});
afterEach(() => vi.restoreAllMocks());

test("a connection lost between two statements of a transaction refuses the next, and the process goes on", async () => {
  const seen: string[] = [];
  const pool = surviveLostConnections(
    new pg.Pool({ connectionString: testDb.connectionString, max: 2 }),
    (error) => seen.push(error.message),
  );
  pool.on("error", () => {});
  const other = new pg.Pool({ connectionString: testDb.connectionString, max: 1 });
  other.on("error", () => {});
  try {
    const client = await pool.connect();
    await client.query("begin");
    const pid = (await client.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]
      ?.pid;
    // The server hangs up on a connection that is checked out and idle, as a restart does.
    await other.query("select pg_terminate_backend($1)", [pid]);
    await sleep(300);
    // Without the listener the `error` it emitted had ended this process before here.
    expect(seen.length).toBeGreaterThan(0);
    await expect(client.query("select 1")).rejects.toThrow();
    client.release();
    // The pool gave the broken connection up, and the next statement gets a new one.
    expect((await pool.query("select 1 as one")).rows[0]?.one).toBe(1);
  } finally {
    await pool.end();
    await other.end();
  }
});

/**
 * A proxy that is alive but, once told to stall, takes every byte and passes none on. It closes
 * nothing, so neither side is told: the answer of the system behind it is all there is to see.
 */
async function silentProxy(connectionString: string) {
  const to = new URL(connectionString);
  let stalled = false;
  const open = new Set<Socket>();
  const server = createServer((from) => {
    const there = connect(Number(to.port), to.hostname);
    // Only the connections there were are dead: one made after is passed on.
    let dead = false;
    open.add(from);
    const pass = (other: Socket) => (data: Buffer) => {
      dead ||= stalled;
      if (!dead) other.write(data);
    };
    from.on("data", pass(there)).on("error", () => {});
    there.on("data", pass(from)).on("error", () => {});
    from.on("close", () => {
      open.delete(from);
      there.destroy();
    });
    there.on("close", () => !dead && from.destroy());
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const through = new URL(connectionString);
  through.hostname = "127.0.0.1";
  through.port = String((server.address() as AddressInfo).port);
  return {
    connectionString: through.toString(),
    stall: (on: boolean) => {
      stalled = on;
    },
    async close() {
      for (const one of open) one.destroy();
      await new Promise((done) => server.close(done));
    },
  };
}

test("a statement the database never answers ends, and the pool's next connection works", async () => {
  const proxy = await silentProxy(testDb.connectionString);
  const pool = surviveLostConnections(
    new pg.Pool({
      connectionString: proxy.connectionString,
      max: 1,
      onConnect: async (client) => endWhenSilent(client, 600),
    }),
  );
  pool.on("error", () => {});
  try {
    // One that is answered in time is left alone, as is a connection that waits for longer.
    const client = await pool.connect();
    await client.query("select pg_sleep(0.3)");
    await sleep(800);
    await client.query("begin");
    proxy.stall(true);
    await expect(client.query("select 1")).rejects.toMatchObject({
      code: "ETIMEDOUT",
      message: "Connection terminated: the database gave no answer in 1 seconds.",
    });
    await expect(client.query("rollback")).rejects.toThrow();
    client.release();
    proxy.stall(false);
    expect((await pool.query("select 1 as one")).rows[0]?.one).toBe(1);
  } finally {
    await pool.end();
    await proxy.close();
  }
}, 15_000);

test("every connection asks whether the other side is there, and has the server ask too", async () => {
  const asks = vi.spyOn(Socket.prototype, "setKeepAlive");
  const database = new Database({ connectionString: testDb.connectionString });
  await database.migrate();
  await database.queue.start();
  const store = await database.openDataStore(Buffer.alloc(32, 7));
  const listener = await database.listen({ channels: ["nothing"], onMessage: () => {} });
  const session = await database.openSession(() => {});
  try {
    const settings = async (db: Kysely<PlatformSchema>) =>
      (
        await sql<Record<string, string>>`
          select current_setting('tcp_keepalives_idle') as idle,
            current_setting('client_connection_check_interval') as looks,
            current_setting('TimeZone') as zone,
            current_setting('idle_in_transaction_session_timeout') as waits
        `.execute(db)
      ).rows[0];
    // The zone is set as a connection is made, too (#1066): neither takes the place of the other.
    const usual = { idle: "30", looks: "10s", zone: "UTC", waits: "0" };
    expect(await settings(database.router.platform())).toEqual(usual);
    expect(await settings(store.owner)).toEqual(usual);
    expect(await settings(store.rows)).toEqual(usual);
    // A model run holds its table's locks: between two statements it does not wait for long.
    expect(await settings(store.models)).toEqual({ ...usual, waits: "5min" });
    // A session holds locks for as long as it is there, so its server has to know when it is not.
    await session.query("create table seen as select current_setting('tcp_keepalives_idle') as v");
    expect((await sql`select v from seen`.execute(database.router.platform())).rows).toEqual([
      { v: "30" },
    ]);
    const lent = await store.landing();
    lent?.release();
    const { rows } = await sql<{ name: string }>`
      select application_name as name from pg_stat_activity where datname = current_database()
    `.execute(store.owner);
    expect(new Set(rows.map((row) => row.name))).toEqual(
      new Set([
        "",
        "volvel-queue",
        "volvel-data",
        "volvel-models",
        "volvel-landing",
        "volvel-events",
        "volvel-holds",
      ]),
    );
    expect(asks.mock.calls.length).toBeGreaterThanOrEqual(rows.length);
    for (const call of asks.mock.calls) expect(call).toEqual([true, KEEP_ALIVE_MS]);
  } finally {
    session.close();
    await listener.close();
    await store.close();
    await database.close();
  }
}, 60_000);

test("one given back with an open transaction is not said to be lost, nor the other way round", async () => {
  const said: string[] = [];
  const pool = closeOpenTransactions(
    surviveLostConnections(
      new pg.Pool({
        connectionString: testDb.connectionString,
        max: 1,
        onConnect: async (client) => {
          endWhenSilent(client, 5_000);
          await setConnection(client);
        },
      }),
      (error) => said.push(`lost: ${error.message}`),
    ),
    (error) => said.push(`open: ${error.message}`),
  );
  pool.on("error", (error) => said.push(`idle: ${error.message}`));
  const other = new pg.Pool({ connectionString: testDb.connectionString, max: 1 });
  try {
    const left = await pool.connect();
    await left.query("begin");
    left.release();
    expect((await pool.query("select 1 as one")).rows[0]?.one).toBe(1);
    await sleep(300);
    expect(said).toEqual([expect.stringMatching(/^open: .*still open/)]);

    said.length = 0;
    const cut = await pool.connect();
    await cut.query("begin");
    const { rows } = await cut.query<{ pid: number }>("select pg_backend_pid() as pid");
    await other.query("select pg_terminate_backend($1)", [rows[0]?.pid]);
    await sleep(300);
    cut.release();
    expect((await pool.query("select 1 as one")).rows[0]?.one).toBe(1);
    expect(said.length).toBeGreaterThan(0);
    expect(said.filter((one) => !one.startsWith("lost: "))).toEqual([]);
  } finally {
    await pool.end();
    await other.end();
  }
});

test("a server that does not know a setting is used without it, which is said once", async () => {
  const said: string[] = [];
  const client = new pg.Client({ connectionString: testDb.connectionString });
  await client.connect();
  try {
    for (const _ of [1, 2]) {
      await setConnection(client, (error) => said.push(error.message), { no_such_setting: "1" });
    }
    expect((await client.query("select 1 as one")).rows[0]?.one).toBe(1);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/no_such_setting/);
  } finally {
    await client.end();
  }
});

test("a data source's connection asks whether the source is there", async () => {
  const asks = vi.spyOn(Socket.prototype, "setKeepAlive");
  const at = new URL(testDb.connectionString);
  const source = openExternalPostgres({
    host: at.hostname,
    port: Number(at.port),
    database: at.pathname.slice(1),
    user: decodeURIComponent(at.username),
    password: decodeURIComponent(at.password),
  });
  try {
    await sql`select 1`.execute(source);
    expect(asks.mock.calls).toEqual([[true, KEEP_ALIVE_MS]]);
  } finally {
    await source.destroy();
  }
});
