-- Model folders a tenant admin lets the assistant run without asking, in Auto (#497). A model is
-- listed by its resource, in `assistant_unasked_run`; a folder by its path in its workspace, and
-- it covers every model deployed under it, at the time the assistant runs one.
create table assistant_unasked_folder (
  tenant_id uuid not null references tenant (id) on delete cascade,
  workspace_id uuid not null references workspace (id) on delete cascade,
  path text not null check (path <> ''),
  added_at timestamptz not null default now(),
  primary key (workspace_id, path)
);
create index assistant_unasked_folder_tenant_idx on assistant_unasked_folder (tenant_id);
