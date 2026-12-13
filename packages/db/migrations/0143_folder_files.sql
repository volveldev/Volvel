-- A folder's own file, `folder.yaml`, replaces a pipeline's `pipeline.yaml` (decision 0031). A
-- pipeline's file was the kind `pipeline` at the folder's path (`vetbase`). A folder's file is the
-- kind `folder` at `<folder>/folder` (`vetbase/folder`), since the folder's own path is often
-- another resource's.
--
-- Drafts of a pipeline's file become drafts of the folder's file, with their history. The key
-- becomes the new path, unless the draft's key was not its path. A draft whose new path or key is
-- taken already is left as it is: its deploy then says why. Deployed resources are not changed
-- here: every bundle is read with a pipeline's file as a folder's file, and the next deploy
-- replaces the old resource (`upgradeBundle`, `deployBundle`).
update resource_draft as draft
set
  kind = 'folder',
  key = case when draft.key = draft.path then draft.path || '/folder' else draft.key end,
  path = draft.path || '/folder'
where draft.kind = 'pipeline'
  and not exists (
    select 1 from resource_draft as other
    where other.workspace_id = draft.workspace_id
      and (other.path = draft.path || '/folder'
        or other.key = case when draft.key = draft.path then draft.path || '/folder' else draft.key end)
      and other.path <> draft.path
  );

update resource_draft_history as kept
set
  kind = 'folder',
  key = case when kept.key = kept.path then kept.path || '/folder' else kept.key end,
  path = kept.path || '/folder'
where kept.kind = 'pipeline';

-- The palette remembers a folder opened, as it does a resource.
alter table member_recent_item drop constraint if exists member_recent_item_kind_check;
alter table member_recent_item add constraint member_recent_item_kind_check check (
  kind in (
    'script', 'flow', 'app', 'interface', 'table', 'trigger', 'schedule', 'connection', 'event',
    'doc', 'variable', 'query', 'data_source', 'run', 'flow_run', 'pipeline_run', 'folder'
  )
);
