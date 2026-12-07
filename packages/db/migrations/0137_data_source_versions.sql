-- A data source's tables as workers read them, kept as a history (decision 0026 §1, #597): a
-- version for each change, not a row for each read. A read that finds a table as its last version
-- has it only moves that version's `last_seen_at`; one that finds it different keeps a new version.
-- `data_source_description` stays the last description of each table, as before.
--
-- Not exported, as the description is not: it describes the database bound where the tenant was.
-- Removed with the workspace and the tenant. Trimmed by the instance's upkeep: every version of
-- the last 400 days, and at least the last 20 of each table, and never one an extract was built
-- from or an open finding names.
create table data_source_version (
  id uuid primary key,
  tenant_id uuid not null references tenant (id),
  workspace_id uuid not null references workspace (id),
  source text not null,
  table_name text not null,
  -- The whole description, in its connector's shape (decision 0023), or null for a table gone.
  description jsonb,
  -- What differs from the version before: `[{ column?, change, from?, to?, weight }]`.
  changes jsonb not null default '[]',
  -- The read that found it, and the last read that found it unchanged.
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  -- The task that read it (tasks are trimmed sooner, so not a reference), and what asked:
  -- a deploy, an extract's run, the schedule, or a person, with the member who asked.
  task_id uuid,
  asked text not null check (asked in ('deploy', 'run', 'schedule', 'person')),
  asked_by uuid
);
create index data_source_version_table_idx
  on data_source_version (workspace_id, source, table_name, first_seen_at desc);
create index data_source_version_tenant_idx on data_source_version (tenant_id);

-- The version an extract's table was built from (decision 0026 §1): the description beside it,
-- kept by 0134, stays the copy its runs read. Null for a table built before versions were kept.
alter table extract_built_from
  add column version_id uuid references data_source_version (id) on delete set null;

-- A change that breaks an extract (decision 0026 §5, §6): one per extract and version that breaks
-- it, with the SQL models downstream that break with it, found by checking them against stand-in
-- tables. One is open per extract at a time; a newer version that breaks it replaces it.
create table data_source_finding (
  id uuid primary key,
  tenant_id uuid not null references tenant (id),
  workspace_id uuid not null references workspace (id),
  -- The extract, by its path (the alert's gate reads `model_path`) and its resource.
  model_path text not null,
  resource_id uuid,
  source text not null,
  table_name text not null,
  version_id uuid not null references data_source_version (id) on delete cascade,
  -- The changes that break it, against the version its deploy built its table from.
  changes jsonb not null,
  -- `[{ model, error }]`: the SQL models Postgres refuses, in its words.
  breaks jsonb not null default '[]',
  -- `[{ model, why }]`: the models not checked, and why: they read one that breaks, or are code.
  unchecked jsonb not null default '[]',
  found_at timestamptz not null default now(),
  -- What the workspace's failure alert sent, as a pipeline run keeps it.
  alert jsonb,
  closed_at timestamptz,
  closed_why text check (closed_why in ('deployed', 'changed back', 'removed', 'unbound', 'replaced'))
);
create unique index data_source_finding_open_idx
  on data_source_finding (workspace_id, model_path) where closed_at is null;
create index data_source_finding_source_idx on data_source_finding (workspace_id, source);
create index data_source_finding_tenant_idx on data_source_finding (tenant_id);
