-- What each step was given (#147). A test run shows, for every step, what it got as well as
-- what it gave: until now only a code step, a sub-flow, a foreach and an approval had an input
-- to show, read from the run or the child it started. The other kinds worked theirs out and
-- threw it away. A step from a run made before this has none, and reads as it did.
alter table step_run add column input jsonb;
alter table step_run add column input_ref text;

-- Inputs a person kept as named samples of a start (#147). A flow and a start are kept by their
-- keys, which survive a rename (resource.key, and the start's key or step name), so a sample
-- stays with the start it was made for. The run it came from is remembered without a foreign
-- key: deleting the run must not delete the sample.
create table flow_sample (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant (id),
  workspace_id uuid not null references workspace (id) on delete cascade,
  flow_key text not null,
  start_key text not null,
  name text not null,
  input jsonb not null,
  flow_run_id uuid,
  created_by_type text,
  created_by_id text,
  created_at timestamptz not null default now(),
  unique (workspace_id, flow_key, start_key, name)
);
create index flow_sample_start on flow_sample (workspace_id, flow_key, start_key, created_at desc);
