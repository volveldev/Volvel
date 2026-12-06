-- The partitions of a model's derived table (decision 0021 §5, #525). A partition is a slice of the
-- one table, a day, a week (Monday to Sunday) or a month of its `incremental.by` at midnight UTC:
-- nothing in Postgres cuts the table. Each row is the last run that wrote one partition, written
-- by the runner when a model run ends, and read by the partition grid (#529).
--
-- Kept while the model is deployed with the same grain: removed with the model, when its grain
-- changes and below its `keep`. Not pruned with runs: a run that is pruned leaves the row, with no
-- run to name.
create table model_partition (
  tenant_id uuid not null references tenant (id),
  workspace_id uuid not null references workspace (id),
  -- The model, by its resource, so a rename keeps its record.
  resource_id uuid not null references resource (id) on delete cascade,
  grain text not null check (grain in ('day', 'week', 'month')),
  -- The partition's first day.
  starts date not null,
  -- The last run that wrote it, or `running` while one does.
  status text not null check (status in (
    'succeeded', 'failed', 'tests_failed', 'cancelled', 'running'
  )),
  model_run_id uuid references model_run (id) on delete set null,
  pipeline_run_id uuid references pipeline_run (id) on delete set null,
  -- Its rows after its last successful write, counted in that write's transaction.
  rows bigint,
  succeeded_at timestamptz,
  finished_at timestamptz,
  primary key (resource_id, starts)
);
create index model_partition_workspace_idx on model_partition (workspace_id);
