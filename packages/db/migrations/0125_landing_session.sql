-- A landing session (decision 0016, #515): the rows one attempt of a model run's work gives,
-- staged chunk by chunk in an unlogged table of the data store (`vx_landing.s_<id>`), then
-- written into the derived table by the model's write, in one transaction.
create table landing_session (
  id uuid primary key,
  tenant_id uuid not null references tenant (id),
  workspace_id uuid not null references workspace (id),
  -- Kept with its model run, and gone when its retention takes it.
  model_run_id uuid not null references model_run (id) on delete cascade,
  -- The job whose attempt lands the rows: a worker task, or a run.
  holder_kind text not null check (holder_kind in ('task', 'run')),
  holder_id uuid not null,
  attempt integer not null,
  -- The derived table's catalog ID, and its columns when the session opened:
  -- `[{ "name", "physical", "type" }]`, in order, with their Postgres types.
  table_id uuid not null,
  columns jsonb not null,
  -- The dedicated database location the derived table is in; null for Volvel's own.
  location text,
  status text not null default 'open'
    check (status in ('open', 'committed', 'writing', 'written', 'failed', 'dropped')),
  -- What was taken: chunks, rows, and bytes of CSV before compression. Read again from the
  -- chunk ledger in the data store after each chunk, so that a lost answer is still counted.
  chunks integer not null default 0,
  rows bigint not null default 0,
  bytes bigint not null default 0,
  -- The write queued at commit.
  job_id text,
  -- Why it failed or was dropped: `{ code, message }`, in words a person reads.
  error jsonb,
  created_at timestamptz not null default now(),
  ended_at timestamptz,
  -- When its staged rows were dropped from the data store. Null while they may be there.
  cleared_at timestamptz,
  unique (holder_kind, holder_id, attempt)
);
create index landing_session_run_idx on landing_session (model_run_id);
create index landing_session_uncleared_idx on landing_session (location) where cleared_at is null;
create index landing_session_tenant_idx on landing_session (tenant_id);

-- A run that is the work of a model run (decision 0017: a code model's run), which lands its rows
-- through a session under the run's attempt. No foreign key: a tenant's runs are imported before
-- its model runs.
alter table run add column model_run_id uuid;
create index run_model_run_idx on run (model_run_id) where model_run_id is not null;
