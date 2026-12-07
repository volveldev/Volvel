-- The description of its source table an extract model's derived table was built from, at its
-- last deploy (#606). Its runs read the source as that deploy read it: their columns, conversions
-- and the check of the source's columns in the snapshot come from it, never from a newer read of
-- the table (the extract editor reads it again between deploys). A deploy that rebuilds the
-- extract's table writes it again.
--
-- Removed with the model. Not exported, as `data_source_description` is not: it describes the
-- database bound where the tenant was.
create table extract_built_from (
  tenant_id uuid not null references tenant (id),
  workspace_id uuid not null references workspace (id),
  -- The extract model, by its resource, so a rename keeps its record.
  resource_id uuid primary key references resource (id) on delete cascade,
  source text not null,
  table_name text not null,
  -- `{ name, columns: [{ name, type, typtype, category, domain?, nullable }], key }`, as
  -- `data_source_description` holds it.
  description jsonb not null,
  -- When a worker read it, and when the deploy built the table from it.
  described_at timestamptz not null,
  built_at timestamptz not null default now()
);
create index extract_built_from_workspace_idx on extract_built_from (workspace_id);
