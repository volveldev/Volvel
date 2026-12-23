import { sql } from "@volvel/db";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type Trx, transact } from "./kernel/audit.js";
import { startTestApp, type TestApp } from "./testing.js";

/**
 * A change to a tenant whose tables are in a database of its own commits in two places: there
 * first, then in the platform's. What happens when the first one does not commit.
 */

/** The connections of a dedicated database's own pool (`DataStores`). */
const CONNECTIONS = 5;

let t: TestApp;
let tenant: string;
let ws: string;

beforeAll(async () => {
  t = await startTestApp({ tablesInOwnDatabase: true });
  tenant = (await t.admin.post("/tenants", { slug: "own", name: "Own" })).body.id;
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("name", "=", "tenant_admin")
    .where("builtin", "=", true)
    .executeTakeFirstOrThrow();
  await t.admin.post(`/tenants/${tenant}/access-grants`, { reason: "Setup", roleId: role.id });
  const made = await t.admin.post(`/tenants/${tenant}/workspaces`, {
    slug: "main",
    name: "Main",
    type: "dev",
  });
  ws = `/tenants/${tenant}/workspaces/${made.body.id}`;
  await sql`create table seen (n int)`.execute(t.tables);
  await sql`create table seen (n int)`.execute(t.db);
});
afterAll(() => t?.stop());

const save = (name: string) =>
  t.admin.put(`${ws}/resources/${name}`, {
    kind: "table",
    schemaVersion: 1,
    ownership: "ui",
    body: { columns: { label: { type: "text" } } },
  });

/** Every connection of the tenant's database at once. */
async function allUsable() {
  const pids = await Promise.all(
    Array.from({ length: CONNECTIONS }, async () => {
      const { rows } = await sql<{ pid: number }>`
        select pg_backend_pid() as pid from pg_sleep(0.3)`.execute(t.tables);
      return rows[0]?.pid;
    }),
  );
  return new Set(pids).size;
}

/** Rows that each database kept, and whether the platform's left a transaction open. */
async function kept() {
  const count = async (db: typeof t.db) =>
    (await sql<{ n: number }>`select count(*)::int as n from seen`.execute(db)).rows[0]?.n;
  const { rows } = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity
    where datname = current_database() and state like 'idle in transaction%'`.execute(t.db);
  return { tenant: await count(t.tables), platform: await count(t.db), open: rows[0]?.n };
}

/** A change in both databases; `last` is the last thing it does in the tenant's. */
const change = (last: (db: Trx) => Promise<unknown>) =>
  transact(t.db, async (trx) => {
    const { db } = await t.kernel.data.within(trx, tenant);
    await sql`insert into seen values (1)`.execute(db);
    await sql`insert into seen values (1)`.execute(trx);
    await last(db);
  });

test("a database that refuses at the commit gets its connections back, and works when it agrees again", async () => {
  for (let i = 0; i <= CONNECTIONS; i++) expect((await save(`t${i}`)).status).toBe(201);
  await sql`create function refuse() returns trigger language plpgsql as
    $$ begin raise exception 'refused at the commit'; end $$`.execute(t.tables);
  await sql`create constraint trigger refuse after update on data_table
    deferrable initially deferred for each row execute function refuse()`.execute(t.tables);
  for (let i = 0; i <= CONNECTIONS; i++) {
    expect((await t.admin.delete(`${ws}/resources/t${i}`)).status).toBe(500);
    // Neither side deleted it.
    expect((await t.admin.get(`${ws}/resources/t${i}`)).status).toBe(200);
  }
  expect(await allUsable()).toBe(CONNECTIONS);
  await sql`drop trigger refuse on data_table`.execute(t.tables);
  expect((await t.admin.delete(`${ws}/resources/t0`)).status).toBe(204);
});

test("a link that is lost before the commit costs no connection, though it cannot be rolled back either", async () => {
  for (let i = 0; i <= CONNECTIONS; i++) {
    const cut = change(async (db) => {
      const { rows } = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(db);
      await sql`select pg_terminate_backend(${rows[0]?.pid})`.execute(t.db);
      await new Promise((go) => setTimeout(go, 50));
    });
    await expect(cut).rejects.toThrow();
  }
  expect(await allUsable()).toBe(CONNECTIONS);
  expect(await kept()).toEqual({ tenant: 0, platform: 0, open: 0 });
});

test("an error of the tenant's database that was passed over rolls back both", async () => {
  for (let i = 0; i <= CONNECTIONS; i++) {
    const failed = change((db) =>
      sql`select 1/0`.execute(db).catch(() => {
        // Passed over: the transaction is over all the same, and its commit says so.
      }),
    );
    await expect(failed).rejects.toThrow("Transaction was aborted");
    expect(await kept()).toEqual({ tenant: 0, platform: 0, open: 0 });
  }
  expect(await allUsable()).toBe(CONNECTIONS);
});
