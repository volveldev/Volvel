-- One model in one pipeline run (decision 0014 §1, #400): what it wrote, how, and whether its
-- tests held. The run of a pipeline that groups them (`pipeline_run`), the queue that starts them
-- and the order they wait in are #401's; it adds the foreign key from `pipeline_run_id`.
create table model_run (
  id uuid primary key,
  tenant_id uuid not null references tenant (id),
  workspace_id uuid not null references workspace (id),
  -- The pipeline run it is part of. Null for one started on its own, before #401.
  pipeline_run_id uuid,
  -- No foreign key: a run outlives the model it ran, as a flow run outlives its flow.
  resource_id uuid,
  model_path text not null,
  model_key text not null,
  -- The derived table's path, which is the model's when it ran.
  table_path text not null,
  -- Its place in the pipeline run's order, from 0.
  position integer not null default 0,
  status text not null check (status in (
    'waiting', 'queued', 'running', 'succeeded', 'failed', 'tests_failed', 'blocked', 'skipped',
    'cancelled'
  )),
  -- The queue's job, once it is put on the queue (#401).
  job_id text,
  -- The run of the same model it waits for, when one is queued or running.
  waiting_for uuid references model_run (id) on delete set null,
  write_mode text not null check (write_mode in ('replace', 'append', 'merge')),
  -- The statement the platform built and ran (decision 0012 §3). The model's SQL as written is on
  -- its bundle.
  statement text,
  -- How many rows the SELECT gave, and what the write did with them.
  rows_given bigint,
  rows_inserted bigint,
  rows_updated bigint,
  rows_deleted bigint,
  -- Rows read from each input, by its path: `{"orders": 400000}`.
  rows_read jsonb,
  -- Each input's change mark when the run started: `{"orders": 12}` (decision 0014 §5).
  input_marks jsonb,
  -- Each test, whether it held, and a sample of the rows that broke it.
  tests jsonb,
  -- The backend running the write, so that a cancel can stop it (`pg_cancel_backend`).
  backend_pid integer,
  -- What went wrong: `{ code, message }`, in words a person reads.
  error jsonb,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index model_run_workspace_idx on model_run (workspace_id, id desc);
create index model_run_model_idx on model_run (workspace_id, model_path, id desc);
create index model_run_pipeline_idx on model_run (pipeline_run_id) where pipeline_run_id is not null;
