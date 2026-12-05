// Makes research0110_508 with the platform's layout, simplified: the vx schema, a claim read from
// app.claim (unsigned here), vx.uuid7(), a data role, and a derived table of 12 columns whose write
// rules let in only the claim whose build is its ID. Seeds it with 1,000,000 previous rows.
import { CreateBucketCommand } from "@aws-sdk/client-s3";
import pg from "pg";
import { ADMIN, BUCKET, COLUMNS, DATA_ROLE, DB, OWNER, TABLE_ID, q, s3 } from "./common.mjs";

const admin = new pg.Client(ADMIN);
await admin.connect();
await admin.query(`drop database if exists ${DB}`);
await admin.query(`create database ${DB}`);
const r = await admin.query("select 1 from pg_roles where rolname = $1", [DATA_ROLE]);
await admin.query(`${r.rowCount ? "alter" : "create"} role ${DATA_ROLE} login password 'r508pw'`);
await admin.end();

const c = new pg.Client(OWNER);
await c.connect();
const cols = COLUMNS.map(([n, t]) => `c_${n} ${t}`).join(", ");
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

create schema ws_bench;
grant usage on schema ws_bench to ${DATA_ROLE};
create table ws_bench.t_orders (
  id uuid primary key, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  ${cols}
);
create index on ws_bench.t_orders (c_order_no);
grant select, insert, update, delete on ws_bench.t_orders to ${DATA_ROLE};
alter table ws_bench.t_orders enable row level security;
create policy rows_read on ws_bench.t_orders for select to ${DATA_ROLE} using (true);
create policy rows_insert on ws_bench.t_orders for insert to ${DATA_ROLE} with check ((select vx.claim()) ->> 'build' = '${TABLE_ID}');
create policy rows_update on ws_bench.t_orders for update to ${DATA_ROLE} using ((select vx.claim()) ->> 'build' = '${TABLE_ID}');
create policy rows_delete on ws_bench.t_orders for delete to ${DATA_ROLE} using ((select vx.claim()) ->> 'build' = '${TABLE_ID}');
create trigger vx_changed after insert or update or delete or truncate on ws_bench.t_orders
  for each statement execute function public.data_table_changed('${TABLE_ID}');

-- Today's path, for comparison: the same columns, written 1,000 rows a transaction.
create table ws_bench.t_today (like ws_bench.t_orders including all);
grant select, insert, update, delete on ws_bench.t_today to ${DATA_ROLE};

-- Where staging tables live (way 1): the owner's; the data role may only use the schema.
create schema vx_landing;
revoke all on schema vx_landing from public;
grant usage on schema vx_landing to ${DATA_ROLE};
create table vx_landing.chunk (session uuid not null, seq integer not null, rows integer not null, bytes integer not null,
  at timestamptz not null default now(), primary key (session, seq));
`);
// The previous rows: a replace deletes these.
await c.query(`insert into ws_bench.t_orders (id, ${COLUMNS.map(([n]) => `c_${n}`).join(", ")})
  select vx.uuid7(), g, 'Old ' || g, 'north', 'new', 1.00, 1, now(), current_date, true, null, 0, '{}'::jsonb
  from generate_series(1, 1000000) g`);
await c.query("vacuum analyze ws_bench.t_orders");
const size = await c.query("select pg_size_pretty(pg_total_relation_size('ws_bench.t_orders')) s");
console.log("seeded 1,000,000 previous rows,", size.rows[0].s);
await c.end();

const store = s3();
try {
  await store.send(new CreateBucketCommand({ Bucket: BUCKET }));
} catch (e) {
  if (!/BucketAlready/.test(e.name)) throw e;
}
console.log("bucket", BUCKET, "ready");
store.destroy();
