import { sql, type Transaction } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Database } from "./database.js";
import {
  changeTrigger,
  claimSignature,
  type DataStore,
  dataRoleName,
  openDataStore,
} from "./datastore.js";
import type { PlatformSchema } from "./schema.js";
import { createTestDatabase, type TestDatabase } from "./testing.js";

const secret = Buffer.alloc(32, 7);
let platformDb: TestDatabase;
let dedicatedDb: TestDatabase;
let database: Database;

beforeAll(async () => {
  platformDb = await createTestDatabase();
  dedicatedDb = await createTestDatabase();
  database = new Database({ connectionString: platformDb.connectionString });
  await database.migrate();
});
afterAll(async () => {
  await database.close();
  await platformDb.drop();
  await dedicatedDb.drop();
});

const shape = async (db: Parameters<ReturnType<typeof sql>["execute"]>[0]) =>
  (
    await sql<{ line: string }>`
      select table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '-') as line
      from information_schema.columns
      where table_schema = 'public' and table_name in ('data_table', 'data_column', 'data_change', 'data_mark', 'data_model_write')
      order by 1
    `.execute(db)
  ).rows.map((row) => row.line);
const indexes = async (db: Parameters<ReturnType<typeof sql>["execute"]>[0]) =>
  (
    await sql<{ line: string }>`
      select indexdef as line from pg_indexes
      where schemaname = 'public' and tablename in ('data_table', 'data_column', 'data_change', 'data_mark', 'data_model_write') order by 1
    `.execute(db)
  ).rows.map((row) => row.line);

/** The change trigger's function (#423): its definition, owner's rights, and who may run it. */
const marker = async (db: Parameters<ReturnType<typeof sql>["execute"]>[0]) =>
  (
    await sql<{ line: string }>`
      select pg_get_functiondef(p.oid) || ' definer=' || p.prosecdef || ' acl=' || coalesce(array_to_string(p.proacl, ','), '-') as line
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'data_table_changed'
    `.execute(db)
  ).rows.map((row) =>
    row.line.replace(/\b[a-z0-9_]+=X\//g, "owner=X/").replace(/\/[a-z0-9_]+/g, "/owner"),
  );

describe("data stores", () => {
  test("a dedicated database gets the same catalog the migrations give the platform database", async () => {
    const store = await openDataStore({ connectionString: dedicatedDb.connectionString, secret });
    try {
      expect(await shape(store.owner)).toEqual(await shape(database.router.platform()));
      expect(await indexes(store.owner)).toEqual(await indexes(database.router.platform()));
      expect(await marker(store.owner)).toEqual(await marker(database.router.platform()));
      expect((await marker(store.owner)).length).toBe(1);
      // It has nothing else of the platform's.
      const tables = await sql<{ name: string }>`
        select table_name as name from information_schema.tables where table_schema = 'public' order by 1
      `.execute(store.owner);
      expect(tables.rows.map((row) => row.name)).toEqual([
        "data_change",
        "data_column",
        "data_mark",
        "data_model_write",
        "data_table",
      ]);
    } finally {
      await store.close();
    }
  });

  test("opening a store twice is harmless, and each database has a sign-in of its own", async () => {
    const [a, b] = await Promise.all([
      openDataStore({ connectionString: dedicatedDb.connectionString, secret }),
      openDataStore({ connectionString: dedicatedDb.connectionString, secret }),
    ]);
    const shared = await database.openDataStore(secret);
    try {
      expect(a.role).toBe(b.role);
      expect(a.role).not.toBe(shared.role);
      expect(shared.shared).toBe(true);
      expect(a.shared).toBe(false);
      const name = new URL(dedicatedDb.connectionString).pathname.slice(1);
      expect(a.role).toBe(dataRoleName(name));
      await a.ping();
      await shared.ping();
      const who = await sql<{ who: string }>`select current_user as who`.execute(shared.rows);
      expect(who.rows[0]?.who).toBe(shared.role);
      // The restricted sign-in cannot read the platform's own tables.
      await expect(sql`select * from tenant`.execute(shared.rows)).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await a.close();
      await b.close();
      await shared.close();
    }
  });

  test("tables and policies made for the role of an earlier version are handed to the new sign-in", async () => {
    const platform = database.router.platform();
    const schema = "ws_0123456789abcdef0123456789abcdef";
    // What a phase 4 instance left behind: a server-wide role named in grants and policies.
    await sql`do $$ begin create role platform_data nologin; exception when duplicate_object then null; end $$`.execute(
      platform,
    );
    await sql
      .raw(`
      create schema ${schema};
      create table ${schema}.t_orders (id uuid primary key, owner_id uuid, note text);
      alter table ${schema}.t_orders enable row level security;
      grant usage on schema ${schema} to platform_data;
      grant select, insert, update, delete on ${schema}.t_orders to platform_data;
      create policy rows on ${schema}.t_orders for all to platform_data using (true) with check (true);
      insert into ${schema}.t_orders values ('00000000-0000-7000-8000-000000000001', null, 'kept');
    `)
      .execute(platform);
    const store = await database.openDataStore(secret);
    try {
      const seen = await sql<{
        note: string;
      }>`select note from ${sql.id(schema, "t_orders")}`.execute(store.rows);
      expect(seen.rows).toEqual([{ note: "kept" }]);
    } finally {
      await store.close();
      await sql.raw(`drop schema ${schema} cascade`).execute(platform);
    }
  });

  test("row policies of every shape are handed to the new sign-in (HOST-02)", async () => {
    const platform = database.router.platform();
    const schema = "ws_fedcba9876543210fedcba9876543210";
    await sql`do $$ begin create role p29_old_role nologin; exception when duplicate_object then null; end $$`.execute(
      platform,
    );
    await sql
      .raw(`
      create schema ${schema};
      create table ${schema}.t_rules (id uuid primary key, note text);
      alter table ${schema}.t_rules enable row level security;
      grant usage on schema ${schema} to p29_old_role;
      grant select, insert, update, delete on ${schema}.t_rules to p29_old_role;
      create policy rows_read on ${schema}.t_rules for select to p29_old_role using (true);
      create policy rows_insert on ${schema}.t_rules for insert to p29_old_role with check (true);
      create policy rows_update on ${schema}.t_rules for update to p29_old_role using (true) with check (true);
      create policy rows_delete on ${schema}.t_rules for delete to p29_old_role using (true);
      insert into ${schema}.t_rules values ('00000000-0000-7000-8000-000000000002', 'kept');
    `)
      .execute(platform);
    const store = await database.openDataStore(secret);
    try {
      const seen = await sql<{
        note: string;
      }>`select note from ${sql.id(schema, "t_rules")}`.execute(store.rows);
      expect(seen.rows).toEqual([{ note: "kept" }]);
      await sql`insert into ${sql.id(schema, "t_rules")} values ('00000000-0000-7000-8000-000000000003', 'new')`.execute(
        store.rows,
      );
    } finally {
      await store.close();
      await sql.raw(`drop schema ${schema} cascade`).execute(platform);
      await sql.raw("drop role if exists p29_old_role").execute(platform);
    }
  });

  test("the migration puts the change trigger on every workspace table made before it (#423)", async () => {
    const older = await createTestDatabase();
    const before = new Database({ connectionString: older.connectionString });
    try {
      await before.migrate(119);
      const db = before.router.platform();
      const workspace = "0190a000-0000-7000-8000-000000000001";
      const tableId = "0190a000-0000-7000-8000-000000000002";
      const schema = `ws_${workspace.replaceAll("-", "")}`;
      await sql
        .raw(`
        create schema ${schema};
        create table ${schema}.t_old (id uuid primary key, note text);
        insert into data_table (id, tenant_id, workspace_id, name, physical_name, status)
        values ('${tableId}', '${workspace}', '${workspace}', 'old', 't_old', 'active');
      `)
        .execute(db);
      await before.migrate();
      await sql
        .raw(
          `insert into ${schema}.t_old select gen_random_uuid(), 'x' from generate_series(1, 10)`,
        )
        .execute(db);
      const logged = await sql<{ table_id: string }>`select table_id from data_change`.execute(db);
      expect(logged.rows).toEqual([{ table_id: tableId }]);
    } finally {
      await before.close();
      await older.drop();
    }
  });

  test("a table that lacks the change trigger, or has it for another table, gets it when the store opens (#423)", async () => {
    const workspace = "0190a000-0000-7000-8000-000000000003";
    const schema = `ws_${workspace.replaceAll("-", "")}`;
    const ids = ["0190a000-0000-7000-8000-000000000004", "0190a000-0000-7000-8000-000000000005"];
    const first = await openDataStore({ connectionString: dedicatedDb.connectionString, secret });
    try {
      // What a dump made before marks leaves, and one whose catalog ID was changed under it.
      await sql
        .raw(`
        create schema ${schema};
        create table ${schema}.t_bare (id uuid primary key);
        create table ${schema}.t_wrong (id uuid primary key);
        create trigger vx_changed after insert on ${schema}.t_wrong
          for each statement execute function public.data_table_changed('${workspace}');
        insert into data_table (id, tenant_id, workspace_id, name, physical_name, status) values
          ('${ids[0]}', '${workspace}', '${workspace}', 'bare', 't_bare', 'active'),
          ('${ids[1]}', '${workspace}', '${workspace}', 'wrong', 't_wrong', 'retired');
      `)
        .execute(first.owner);
    } finally {
      await first.close();
    }
    const store = await openDataStore({ connectionString: dedicatedDb.connectionString, secret });
    try {
      await sql
        .raw(`
        insert into ${schema}.t_bare values (gen_random_uuid());
        insert into ${schema}.t_wrong values (gen_random_uuid());
        truncate ${schema}.t_wrong;
      `)
        .execute(store.owner);
      const logged = await sql<{ table_id: string }>`
        select table_id from data_change order by table_id
      `.execute(store.owner);
      expect(logged.rows.map((row) => row.table_id)).toEqual([ids[0], ids[1], ids[1]]);
    } finally {
      await sql
        .raw(
          `drop schema ${schema} cascade; delete from data_table where workspace_id = '${workspace}'; delete from data_change;`,
        )
        .execute(store.owner);
      await store.close();
    }
  });

  test("a model's record of its write is kept only for the table its claim was signed to build", async () => {
    const built = "0190a000-0000-7000-8000-000000000006";
    const other = "0190a000-0000-7000-8000-000000000007";
    for (const store of [
      await openDataStore({ connectionString: dedicatedDb.connectionString, secret }),
      await database.openDataStore(secret),
    ]) {
      const claim = store.sign(
        JSON.stringify({ workspace: built, build: built, exp: Math.floor(Date.now() / 1000) + 60 }),
      );
      const record = (table: string) =>
        store.rows.transaction().execute(async (trx) => {
          await sql`select set_config('app.claim', ${claim}, true)`.execute(trx);
          await sql`insert into data_model_write (model_run_id, table_id) values (gen_random_uuid(), ${table})`.execute(
            trx,
          );
        });
      try {
        await record(built);
        await expect(record(other)).rejects.toThrow(/row-level security/);
        // Without a claim, nothing is recorded.
        await expect(
          sql`insert into data_model_write (model_run_id, table_id) values (gen_random_uuid(), ${built})`.execute(
            store.rows,
          ),
        ).rejects.toThrow(/row-level security/);
        // The owner reads every record, as the platform does after a lost write.
        const kept = await sql<{ table_id: string }>`
          select table_id from data_model_write
        `.execute(store.owner);
        expect(kept.rows.map((row) => row.table_id)).toEqual([built]);
      } finally {
        await sql`delete from data_model_write`.execute(store.owner);
        await store.close();
      }
    }
  });

  test("the data role may call only the functions of rules that check the claim's workspace", async () => {
    const schema = "ws_0190a0000000700080000000000000aa";
    const first = await openDataStore({ connectionString: dedicatedDb.connectionString, secret });
    try {
      await sql
        .raw(`
        create schema ${schema};
        create function ${schema}.rr_checked() returns setof uuid language sql stable
          as $rr$ select null::uuid where ((select vx.claim()) ->> 'workspace') = '0190a000-0000-7000-8000-0000000000aa' $rr$;
        create function ${schema}.rr_unchecked() returns setof uuid language sql stable
          as $rr$ select null::uuid $rr$;
        revoke all on function ${schema}.rr_checked() from public;
        revoke all on function ${schema}.rr_unchecked() from public;
      `)
        .execute(first.owner);
    } finally {
      await first.close();
    }
    const store = await openDataStore({ connectionString: dedicatedDb.connectionString, secret });
    try {
      const may = async (name: string) =>
        (
          await sql<{ ok: boolean }>`
            select has_function_privilege(${store.role}, ${`${schema}.${name}()`}, 'execute') as ok
          `.execute(store.owner)
        ).rows[0]?.ok;
      expect(await may("rr_checked")).toBe(true);
      expect(await may("rr_unchecked")).toBe(false);
    } finally {
      await sql.raw(`drop schema ${schema} cascade`).execute(store.owner);
      await store.close();
    }
  });
});

describe("a store that opens beside a deploy", () => {
  const schema = "ws_0190a0000000700080000000000000bb";
  const stock = sql.id(schema, "stock");
  const open = () => openDataStore({ connectionString: dedicatedDb.connectionString, secret });
  const mayRead = async (store: DataStore, table: string) =>
    (
      await sql<{ ok: boolean }>`
        select has_table_privilege(${store.role}, ${`${schema}.${table}`}, 'select') as ok
      `.execute(store.owner)
    ).rows[0]?.ok;
  let serving: DataStore;

  beforeAll(async () => {
    serving = await open();
    await sql`create schema ${sql.id(schema)}`.execute(serving.owner);
    await sql`create table ${stock} (id int)`.execute(serving.owner);
    // The next one to open gives the role its rights, as on a restored database.
    await (await open()).close();
    expect(await mayRead(serving, "stock")).toBe(true);
  });
  afterAll(async () => {
    await sql.raw(`drop schema ${schema} cascade`).execute(serving.owner);
    await serving.close();
  });

  /** Opens a store while a transaction holds what `change` did, and says whether it had to wait. */
  async function openBeside(change: (trx: Transaction<PlatformSchema>) => Promise<unknown>) {
    let opened: Promise<DataStore> | undefined;
    let done = false;
    const waited = await serving.owner.transaction().execute(async (trx) => {
      await change(trx);
      opened = open().then((store) => {
        done = true;
        return store;
      });
      opened.catch(() => {});
      await expect.poll(async () => done || (await waiting()) > 0, { timeout: 10_000 }).toBe(true);
      return !done;
    });
    const store = (await opened) as DataStore;
    await store.close();
    return waited;
  }
  /** How many sessions of this database wait for another's lock. */
  const waiting = async () =>
    Number(
      (
        await sql<{ n: number }>`
          select count(*) as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
        `.execute(serving.owner)
      ).rows[0]?.n,
    );

  test("does not wait for a table that a deploy changes, and does not fail", async () => {
    const changes = {
      "a column": sql`alter table ${stock} add column extra int`,
      "the schema": sql`grant usage on schema ${sql.id(schema)} to ${sql.id(serving.role)}`,
      "the catalog": sql`insert into data_table (id, tenant_id, workspace_id, name, physical_name, status)
        values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'active')`,
      "a dropped table": sql`drop table ${stock}`,
    };
    for (const [what, change] of Object.entries(changes)) {
      expect(await openBeside((trx) => change.execute(trx)), what).toBe(false);
    }
    await sql`create table if not exists ${stock} (id int)`.execute(serving.owner);
  });

  test("waits for a table whose right is missing, then gives it", async () => {
    await sql`create table ${sql.id(schema, "restored")} (id int)`.execute(serving.owner);
    const waited = await openBeside((trx) =>
      sql`alter table ${sql.id(schema, "restored")} add column extra int`.execute(trx),
    );
    expect(waited).toBe(true);
    expect(await mayRead(serving, "restored")).toBe(true);
  });

  test("leaves a table that is dropped while it waits", async () => {
    await sql`create table ${sql.id(schema, "leaving")} (id int)`.execute(serving.owner);
    const waited = await openBeside((trx) =>
      sql`drop table ${sql.id(schema, "leaving")}`.execute(trx),
    );
    expect(waited).toBe(true);
  });

  test("brings a catalog that an earlier version made up to date", async () => {
    await sql.raw("comment on table data_table is null").execute(serving.owner);
    await sql.raw("alter table data_table drop column built_by").execute(serving.owner);
    await (await open()).close();
    expect(await shape(serving.owner)).toEqual(await shape(database.router.platform()));
  });

  test("runs its own statements after a replica of another version ran its own, and says so", async () => {
    const mark = async () =>
      (
        await sql<{ mark: string }>`
          select obj_description('data_table'::regclass, 'pg_class') as mark
        `.execute(serving.owner)
      ).rows[0]?.mark;
    const own = await mark();
    expect(own).toMatch(/^volvel:[0-9a-f]{64}$/);
    const kept = await sql`select id from data_table`.execute(serving.owner);
    await sql.raw("comment on table data_table is 'volvel:another'").execute(serving.owner);
    await sql
      .raw(
        "create or replace function data_table_changed() returns trigger language plpgsql as 'begin return null; end'",
      )
      .execute(serving.owner);
    await (await open()).close();
    expect(await mark()).toBe(own);
    const { rows } = await sql<{ body: string }>`
      select prosrc as body from pg_proc where proname = 'data_table_changed'
    `.execute(serving.owner);
    expect(rows[0]?.body).toContain("insert into public.data_change");
    expect((await sql`select id from data_table`.execute(serving.owner)).rows).toEqual(kept.rows);
  });
});

describe("what is written into a statement by hand", () => {
  const id = "0199d0aa-0000-7000-8000-00000000abcd";
  test("a table's catalog ID is a UUID, all of it, or no trigger is made", () => {
    expect(() => changeTrigger("ws", "t_orders", id)).not.toThrow();
    for (const bad of [
      `${id}'); drop table x; --`,
      `x${id}`,
      id.toUpperCase(),
      id.replace(/-/g, ""),
      "0199d0aa-0-7000-8000-00000000abcd",
      "0199d0aa-0000-7-8000-00000000abcd",
      "0199d0aa-0000-7000-8-00000000abcd",
      "0199d0aa-0000-7000-8000-0",
      "0-0000-7000-8000-00000000abcd",
      "zzzzzzzz-0000-7000-8000-00000000abcd",
      "0199d0aa-zzzz-7000-8000-00000000abcd",
      "0199d0aa-0000-zzzz-8000-00000000abcd",
      "0199d0aa-0000-7000-zzzz-00000000abcd",
      "0199d0aa-0000-7000-8000-zzzzzzzzzzzz",
    ]) {
      expect(() => changeTrigger("ws", "t_orders", bad), bad).toThrow(
        `A table's catalog ID is not a UUID: ${bad}`,
      );
    }
  });

  test("a claim's signature is two rounds of SHA-256 with the key in front", () => {
    const key = Buffer.from("k".repeat(32));
    expect(claimSignature(key, '{"workspace":"é"}')).toMatch(/^[0-9a-f]{64}$/);
    expect(claimSignature(key, "a")).not.toBe(claimSignature(Buffer.from("j".repeat(32)), "a"));
    expect(claimSignature(key, "a")).not.toBe(claimSignature(key, "b"));
  });
});

describe("the right to limit temporary files (#401)", () => {
  test("is there for each of many databases prepared at the same moment", async () => {
    const databases = await Promise.all(Array.from({ length: 12 }, () => createTestDatabase()));
    const stores = await Promise.all(
      databases.map(({ connectionString }) => openDataStore({ connectionString, secret })),
    );
    try {
      const without: string[] = [];
      for (const store of stores) {
        const { rows } = await sql<{ has: boolean }>`
          select has_parameter_privilege(${store.role}, 'temp_file_limit', 'set') as has
        `.execute(store.owner);
        if (!rows[0]?.has) without.push(store.role);
      }
      expect(without).toEqual([]);
    } finally {
      await Promise.all(stores.map((store) => store.close()));
      await Promise.all(databases.map((one) => one.drop()));
    }
  });

  test("when it cannot be given, a model's connection says why, once", async () => {
    const own = await createTestDatabase();
    const address = new URL(own.connectionString);
    const name = address.pathname.slice(1);
    const owner = `${name}_owner`;
    const platform = database.router.platform();
    await sql.raw(`create role ${owner} login createrole password 'plain'`).execute(platform);
    await sql.raw(`alter database ${name} owner to ${owner}`).execute(platform);
    address.username = owner;
    address.password = "plain";
    const said: string[] = [];
    const store = await openDataStore({
      connectionString: address.toString(),
      secret,
      modelTempFileLimitMb: 5,
      onConnectionError: (error) => said.push(error.message),
    });
    try {
      await Promise.all([1, 2].map(() => sql`select pg_sleep(0.1)`.execute(store.models)));
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(
        /could not give the data role the right to it: permission denied for parameter temp_file_limit/,
      );
    } finally {
      await store.close();
      await own.drop();
      await sql.raw(`drop role ${owner}`).execute(platform);
    }
  });
});
