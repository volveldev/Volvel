-- What of a version is the console's, by resource key: what the repository last had of it, and the
-- marks that say so. It is kept when the version stops being the one that runs, and is copied with
-- the version to another workspace. Everything it does not name is as the repository has it. An
-- upload names nothing. Null is "not known", also for what a replica of an older version writes
-- during the upgrade.
alter table bundle add column console_changes jsonb;
comment on column bundle.console_changes is
  'What of the version the repository did not have when the version last ran here: key, hash and path, no value. Null: not known.';

-- What was not kept before this column. Also called for a tenant that an older instance exported.
create function mark_unknown_versions(of_tenant uuid default null) returns void
language sql as $$
  -- A version copied by a promotion or a clone was kept as an upload, whatever it was where it
  -- came from. It is what the first of its content in the tenant is, unless that is a copy too.
  with copied as (
    select b.id, b.tenant_id, b.digest,
      exists (
        select 1 from deployment d
        where d.bundle_id = b.id and d.promoted_from_workspace_id is not null
      ) or b.id::text in (
        select a.target_id from audit_entry a where a.action = 'bundle.promoted'
      ) as is_copy,
      b.origin
    from bundle b
    where of_tenant is null or b.tenant_id = of_tenant
  ), first as (
    select distinct on (tenant_id, digest) tenant_id, digest, is_copy, origin
    from copied order by tenant_id, digest, id
  )
  update bundle b set origin = 'compose'
  from first f
  where b.tenant_id = f.tenant_id and b.digest = f.digest
    and b.origin = 'upload' and b.console_changes is null
    and (f.origin <> 'upload' or f.is_copy);

  -- What a repository uploaded is all the repository's. Only the audit log says that a version was
  -- made by an upload and not by a copy. Where its entry is gone, the version stays "not known".
  update bundle set console_changes = '{}'
  where origin = 'upload' and console_changes is null
    and (of_tenant is null or tenant_id = of_tenant)
    and id::text in (
      select a.target_id from audit_entry a
      where a.action = 'bundle.uploaded' and not coalesce(a.details ? 'alreadyStored', false)
    );

  -- A clone did not copy what the repository last had. Where the original is still the same, it is
  -- what the original says. Where it is not, nobody knows.
  update resource t
  set basis_hash = case when s.id is null then 'unknown' else s.basis_hash end
  from workspace_clone c
  join resource mine on mine.workspace_id = c.workspace_id
  left join resource s on s.workspace_id = c.source_workspace_id
    and s.key = mine.key and s.path = mine.path and s.ownership = 'ui'
    and s.title is not distinct from mine.title and s.body = mine.body
  where t.id = mine.id and t.ownership = 'ui' and t.basis_hash is null
    and t.path not like 'core/%'
    and t.created_at <= c.finished_at
    and (of_tenant is null or c.tenant_id = of_tenant);

  -- An export does not hold the record of a clone. What a workspace got with its first version,
  -- when that was a copy, is what a clone would have made.
  update resource t
  set basis_hash = 'unknown'
  from (
    select distinct on (workspace_id) workspace_id, promoted_from_workspace_id, created_at
    from deployment where tenant_id = of_tenant order by workspace_id, id
  ) d
  where t.workspace_id = d.workspace_id and d.promoted_from_workspace_id is not null
    and t.ownership = 'ui' and t.basis_hash is null and t.path not like 'core/%'
    and t.created_at <= d.created_at;
$$;
select mark_unknown_versions();
