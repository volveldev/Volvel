-- What the console deleted, of what the repository has: the resource's row is gone, and with it the
-- hash that says so. It has no path: a folder that moves leaves nothing here to follow it. A row
-- goes when the resource is made again, when a deploy of the repository comes without it, and with
-- its workspace. Nothing is known of what was deleted before this table.
create table resource_deletion (
  workspace_id uuid not null references workspace (id) on delete cascade,
  key text not null,
  tenant_id uuid not null references tenant (id),
  kind text not null,
  -- As `resource.basis_hash`: what the repository last had of it.
  basis_hash text not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, key)
);
comment on column bundle.console_changes is
  'What of the version the repository did not have when the version last ran here, and what of the repository''s the console had deleted: key, hash, kind and path, no value. Null: not known.';
