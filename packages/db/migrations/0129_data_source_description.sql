-- What a worker last read of a data source's table (decision 0018 §5): its columns, their types
-- in the source, and its key, from a `describe-source` task. An extract model's derived table is
-- made from it at deploy, and it is kept so that a deploy with no worker to answer can use it.
create table data_source_description (
  tenant_id uuid not null references tenant (id),
  workspace_id uuid not null references workspace (id),
  -- The data source, by path, and the table, by its name in the schema the source is bound to.
  source text not null,
  table_name text not null,
  -- `{ name, columns: [{ name, type, typtype, category, domain?, nullable }], key }`, or null when
  -- the source was read and has no such table.
  description jsonb,
  -- When the worker read it, and the task it read it in.
  described_at timestamptz not null,
  task_id uuid,
  primary key (workspace_id, source, table_name)
);
create index data_source_description_tenant_idx on data_source_description (tenant_id);
