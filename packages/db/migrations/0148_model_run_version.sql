-- Which version of its model a run read, so that one change of an input starts a failing model once
-- and a new version of the model starts it again (#1071). Null for a run made before this one: what
-- it read is counted another way now, and is compared as it is.
alter table model_run add column model_version integer;

-- A model's runs are found by its resource, which a rename keeps, and never by its path (#1074).
create index model_run_resource_idx on model_run (resource_id, id desc);

-- So is the time its table went stale. One of a model that is gone, or renamed since, keeps null.
alter table model_freshness add column resource_id uuid;
update model_freshness f set resource_id = r.id
  from resource r
  where r.workspace_id = f.workspace_id and r.kind = 'model' and r.path = f.model_path;
drop index model_freshness_open_idx;
create index model_freshness_open_idx on model_freshness (resource_id) where fresh_at is null;
