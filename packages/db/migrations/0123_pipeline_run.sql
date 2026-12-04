-- The runner of models (decision 0014, #401): a `pipeline_run` for each start, grouping the
-- `model_run` of each model in it (#400), started by a person, the CLI, the API, a schedule, or
-- an input that changed, and run in order on the `models` queue.

create table pipeline_run (
  id uuid primary key,
  tenant_id uuid not null references tenant (id),
  workspace_id uuid not null references workspace (id),
  -- The workspace's active bundle when it started, for the version the run log shows.
  bundle_id uuid references bundle (id) on delete set null,
  status text not null check (status in ('running', 'succeeded', 'failed', 'cancelled')),
  -- The model asked for first: the run log's target. With `models`, what was asked.
  model_path text not null,
  models text[] not null,
  downstream boolean not null default false,
  -- "Run from here to": the models a path must reach.
  to_models text[] not null default '{}',
  trigger_type text not null check (trigger_type in ('manual', 'schedule', 'inputs', 'retry')),
  trigger_detail jsonb not null default '{}',
  started_by_type text not null,
  started_by_id uuid,
  -- Where it was asked from.
  started_from text not null
    check (started_from in ('console', 'cli', 'api', 'assistant', 'trigger')),
  idempotency_key text,
  retry_of uuid references pipeline_run (id) on delete set null,
  tags text[] not null default '{}',
  error jsonb,
  error_summary text,
  -- The failure alert sent for it, as a flow run's.
  alert jsonb,
  trace_id text,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (workspace_id, idempotency_key)
);
create index pipeline_run_workspace_idx on pipeline_run (workspace_id, id desc);
create index pipeline_run_going_idx on pipeline_run (workspace_id) where status = 'running';
create index pipeline_run_model_idx on pipeline_run (workspace_id, model_path, id desc);
create trigger pipeline_run_error_summary before insert or update of error on pipeline_run
  for each row execute function set_error_summary();

-- A model run started before this existed has no pipeline run; every one from now on does.
alter table model_run
  add constraint model_run_pipeline_run_fkey
    foreign key (pipeline_run_id) references pipeline_run (id) on delete cascade,
  -- The model runs of the same pipeline run whose tables it reads: it waits for them.
  add column after uuid[] not null default '{}';
create index model_run_going_idx on model_run (workspace_id, model_path)
  where status in ('waiting', 'queued', 'running');

-- A model's table went past its freshness target: one row each time, so one alert each time.
create table model_freshness (
  id uuid primary key,
  tenant_id uuid not null references tenant (id),
  workspace_id uuid not null references workspace (id),
  model_path text not null,
  stale_since timestamptz not null,
  -- When a run that succeeded made it fresh again. Null while it is stale.
  fresh_at timestamptz,
  alert jsonb,
  created_at timestamptz not null default now()
);
create index model_freshness_open_idx on model_freshness (workspace_id, model_path)
  where fresh_at is null;

-- How many model runs a workspace runs at once (decision 0014 §4). Null: the instance's default.
alter table workspace add column model_runs_at_once integer
  check (model_runs_at_once between 1 and 64);

-- A model's triggers are registered as any other (decision 0014 §6): a schedule, and inputs changed.
alter table trigger_state drop constraint trigger_state_type_check;
alter table trigger_state
  add constraint trigger_state_type_check
    check (type in ('schedule', 'webhook', 'event', 'form', 'inputs'));
alter table trigger_state drop constraint trigger_state_target_kind_check;
alter table trigger_state
  add constraint trigger_state_target_kind_check check (target_kind in ('script', 'flow', 'model'));

-- Live updates: as for runs and flow runs, what changed and never the data.
create function notify_pipeline_run_event() returns trigger language plpgsql as $$
begin
  if vx_quiet() then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then
    return null;
  end if;
  perform pg_notify('vx_runs', json_build_object(
    't', new.tenant_id,
    'w', new.workspace_id,
    'k', 'pipeline_run',
    'id', new.id,
    's', new.status,
    'p', new.model_path,
    'by', new.started_by_type || ':' || coalesce(new.started_by_id::text, '')
  )::text);
  return null;
end $$;

create function notify_model_run_event() returns trigger language plpgsql as $$
declare
  owner record;
begin
  if vx_quiet() then
    return null;
  end if;
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then
    return null;
  end if;
  select started_by_type, started_by_id into owner from pipeline_run where id = new.pipeline_run_id;
  perform pg_notify('vx_runs', json_build_object(
    't', new.tenant_id,
    'w', new.workspace_id,
    'k', 'model_run',
    'id', new.id,
    's', new.status,
    'p', new.model_path,
    'pipeline', new.pipeline_run_id,
    'by', coalesce(owner.started_by_type || ':' || coalesce(owner.started_by_id::text, ''), '')
  )::text);
  return null;
end $$;

create trigger pipeline_run_event after insert or update of status on pipeline_run
  for each row execute function notify_pipeline_run_event();
create trigger model_run_event after insert or update of status on model_run
  for each row execute function notify_model_run_event();

-- Reading and running models follows flow runs (decision 0014 §7): the built-in roles that hold
-- `flow_run:*` or `flow_run:write` hold the same of model runs. Reading is in `*:read` already.
update role
  set permissions = (
    select array_agg(distinct p order by p) from unnest(permissions || '{model_run:*}'::text[]) as p
  )
  where builtin and 'flow_run:*' = any(permissions);
update role
  set permissions = (
    select array_agg(distinct p order by p)
    from unnest(permissions || '{model_run:write}'::text[]) as p
  )
  where builtin and name <> 'agent_runner' and 'flow_run:write' = any(permissions);

-- What a model's write left beside the catalog, in the database that holds the table: read when a
-- run's record was not written after its write, to say whether the write was kept (§3).
create table data_model_write (
  model_run_id uuid primary key,
  table_id uuid not null,
  written_at timestamptz not null default now()
);
revoke all on data_model_write from public;

-- The palette remembers a pipeline run opened, as it does a run and a flow run.
alter table member_recent_item drop constraint if exists member_recent_item_kind_check;
alter table member_recent_item add constraint member_recent_item_kind_check check (
  kind in (
    'script', 'flow', 'app', 'interface', 'table', 'trigger', 'schedule', 'connection', 'event',
    'doc', 'variable', 'query', 'data_source', 'run', 'flow_run', 'pipeline_run'
  )
);
