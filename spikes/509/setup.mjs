// Makes research0110_509 as #508's setup does, with the derived table's columns taken from the
// code model's declared output in the bundle `volvel build` wrote. Seeds 100,000 previous rows.
// PROTOTYPE #509, never merged.
import pg from "pg";
import { ADMIN, built, columnsOf, DATA_ROLE, DB, OWNER, SCHEMA, TABLE, TABLE_ID } from "./common.mjs";

const { model } = built();
const columns = columnsOf(model.body.output);
console.log("columns from the declared output:");
for (const c of columns) console.log(`  ${c.name.padEnd(11)} ${c.type.padEnd(10)} ${c.sql}`);

const admin = new pg.Client(ADMIN);
await admin.connect();
await admin.query(`drop database if exists ${DB}`);
await admin.query(`create database ${DB}`);
const r = await admin.query("select 1 from pg_roles where rolname = $1", [DATA_ROLE]);
await admin.query(`${r.rowCount ? "alter" : "create"} role ${DATA_ROLE} login password 'r509pw'`);
await admin.end();

const c = new pg.Client(OWNER);
await c.connect();
const t = `${SCHEMA}.${TABLE}`;
await c.query(`
create schema vx;
revoke all on schema vx from public;
create function vx.claim() returns jsonb language sql stable security definer set search_path = pg_catalog as
$$ select coalesce(nullif(current_setting('app.claim', true), ''), '{}')::jsonb $$;
create or replace function vx.uuid7() returns uuid
language sql volatile parallel safe set search_path = pg_catalog as $uuid7$
  select encode(
    set_bit(set_bit(overlay(uuid_send(gen_random_uuid())
      placing substring(int8send(floor(extract(epoch from clock_timestamp()) * 1000)::bigint) from 3)
      from 1 for 6), 52, 1), 53, 1),
    'hex')::uuid
$uuid7$;
grant usage on schema vx to ${DATA_ROLE};
grant execute on function vx.claim(), vx.uuid7() to ${DATA_ROLE};
create table data_change (table_id uuid not null, at timestamptz not null);
create function data_table_changed() returns trigger language plpgsql security definer
set search_path = pg_catalog, pg_temp as $f$
begin insert into public.data_change (table_id, at) values (tg_argv[0]::uuid, clock_timestamp()); return null; end $f$;
create table data_model_write (model_run_id uuid primary key, table_id uuid not null, written_at timestamptz not null default now());
grant insert on data_model_write to ${DATA_ROLE};

create schema ${SCHEMA};
grant usage on schema ${SCHEMA} to ${DATA_ROLE};
create table ${t} (
  id uuid primary key, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  ${columns.map((col) => `${col.physical} ${col.sql}`).join(", ")}
);
grant select, insert, update, delete on ${t} to ${DATA_ROLE};
alter table ${t} enable row level security;
create policy rows_read on ${t} for select to ${DATA_ROLE} using (true);
create policy rows_insert on ${t} for insert to ${DATA_ROLE} with check ((select vx.claim()) ->> 'build' = '${TABLE_ID}');
create policy rows_update on ${t} for update to ${DATA_ROLE} using ((select vx.claim()) ->> 'build' = '${TABLE_ID}');
create policy rows_delete on ${t} for delete to ${DATA_ROLE} using ((select vx.claim()) ->> 'build' = '${TABLE_ID}');
create trigger vx_changed after insert or update or delete or truncate on ${t}
  for each statement execute function public.data_table_changed('${TABLE_ID}');

create schema vx_landing;
revoke all on schema vx_landing from public;
grant usage on schema vx_landing to ${DATA_ROLE};
create unlogged table vx_landing.chunk (session uuid not null, seq integer not null, rows integer not null, bytes integer not null,
  at timestamptz not null default now(), primary key (session, seq));
`);
await c.query(`insert into ${t} (id, c_order_no, c_customer, c_amount, c_ordered_at, c_shipped_on, c_paid, c_note, c_meta)
  select vx.uuid7(), g, 'Old ' || g, 1, now(), current_date, true, null, '{}'::jsonb from generate_series(1, 100000) g`);
await c.query(`vacuum analyze ${t}`);
console.log("seeded 100,000 previous rows");
await c.end();
