-- Every workspace table says when it last changed, whoever wrote it (#423, decision 0014 §5).
-- A statement trigger on each table appends one row to `data_change`. A background step folds
-- those rows into one mark per table in `data_mark`, so writers never wait for each other: only
-- the fold writes a mark. A dedicated database gets the same three things from its catalog
-- (`packages/db/src/datastore.ts`); a test holds the two to each other.

-- What was written, one row a statement, until the fold reads it. No key and no index: it is
-- appended to by writers and emptied by the fold.
create table data_change (
  table_id uuid not null,
  at timestamptz not null
);

-- One mark a table: how many writing statements the fold has counted, and when the last was.
create table data_mark (
  table_id uuid primary key references data_table (id) on delete cascade,
  sequence bigint not null check (sequence >= 0),
  changed_at timestamptz not null,
  folded_at timestamptz not null
);

-- Runs as its owner, so the rows role fires it and cannot write the log itself. The table's
-- catalog ID is the trigger's argument. The trigger runs after each statement: a bulk insert
-- leaves one row, and a rolled-back one none.
create function data_table_changed() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $changed$
begin
  insert into public.data_change (table_id, at) values (tg_argv[0]::uuid, clock_timestamp());
  return null;
end
$changed$;
revoke all on function data_table_changed() from public;
revoke all on data_change, data_mark from public;

-- The tables already here, active and retired.
do $marks$
declare
  found record;
begin
  for found in
    select d.id, n.nspname as schema, c.relname as name
    from data_table d
    join pg_namespace n on n.nspname = 'ws_' || replace(d.workspace_id::text, '-', '')
    join pg_class c on c.relnamespace = n.oid and c.relname = d.physical_name and c.relkind = 'r'
  loop
    execute format(
      'create trigger vx_changed after insert or update or delete or truncate on %I.%I '
      'for each statement execute function public.data_table_changed(%L)',
      found.schema, found.name, found.id
    );
  end loop;
end
$marks$;
