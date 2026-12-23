-- What a model had read of its inputs when its workspace arrived here as a copy: an import or a
-- clone (#1182). A copy counts the writes of its tables from the start again, so the counts that the
-- model's runs recorded where it came from say nothing here. These are counts of the copy, each by
-- the ID that the input's table has in the tenant's data: a table that is renamed keeps its ID, and
-- one that is made again has another. They hold until the next write to that table.
create table model_copied (
  resource_id uuid primary key references resource (id) on delete cascade,
  tenant_id uuid not null references tenant (id),
  workspace_id uuid not null references workspace (id),
  -- Whether a good run had written the table the copy arrived with.
  built boolean not null,
  -- The counts its last good run had read.
  read jsonb not null,
  -- The counts of which it is not known if a run had read them: they start no append by themselves.
  -- Null for a copy older than this table, until they are taken (below).
  unknown jsonb,
  copied_at timestamptz not null default now()
);
create index model_copied_workspace_idx on model_copied (workspace_id);
create index model_copied_tenant_idx on model_copied (tenant_id);

-- The copies made before this table: clones with data, and the workspaces of an imported tenant.
-- Nobody wrote down what their models had read. So an append model that has had no good run since
-- does not start by itself for what its inputs hold now. The background step takes the counts,
-- because they are in the database that has the tenant's tables. An import is known by its entry in
-- the audit log: one whose entry is deleted already is not found.
--
-- The times come from the clocks of the database, of replicas and of the instance a tenant came
-- from, so each comparison has ten minutes to spare, always to the side of marking the model. One
-- that is marked in error does not wait if its last good run read what is there now.
insert into model_copied (resource_id, tenant_id, workspace_id, built, read, unknown)
select r.id, r.tenant_id, r.workspace_id, true, '{}', null
from resource r
join workspace w on w.id = r.workspace_id
cross join lateral (
  select max(made.at) as at from (
    select c.finished_at as at from workspace_clone c
    where c.workspace_id = w.id and c.with_data and c.status = 'succeeded'
    union all
    select e.occurred_at from audit_entry e
    where e.tenant_id = w.tenant_id and e.target_type = 'tenant'
      and e.target_id = w.tenant_id::text and e.action = 'tenant.imported'
      and e.occurred_at >= w.created_at - interval '10 minutes'
  ) made
) copy
where copy.at is not null and r.kind = 'model' and r.body->>'writeMode' = 'append'
  -- Made after the copy, a model has only its own runs.
  and r.created_at <= copy.at + interval '10 minutes'
  and not exists (
    select 1 from model_run m
    where m.resource_id = r.id and m.status = 'succeeded'
      -- One that started before the copy was whole may have read only some of the rows, whenever it
      -- ended.
      and m.started_at > copy.at + interval '10 minutes'
      -- An ID begins with its time in milliseconds, by the clock of the replica that made the run.
      -- So only the runs since the copy are read, with a day to spare, and not all of a model's.
      and m.id >= (lpad(to_hex((extract(epoch from copy.at - interval '1 day') * 1000)::bigint),
        12, '0') || repeat('0', 20))::uuid
  );
