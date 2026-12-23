-- An idempotency key belongs to the script or flow it started, not to the path that had then
-- (#1169). A path can pass to another script, which then starts its own run with the same key.
-- `run` and `flow_run` each get:
--   * one run for a key of a script or flow, kept by the database. A run without one (what ran is
--     no longer in the registry) is not held to it: an empty value is never equal to another.
--   * the index by path as it was, not unique now: runs are looked for by their path too.

-- A script that was renamed twice, or whose old path passed to another, could start again with a
-- key it had used. The first run keeps the key, as "the same key returns the first run" says. The
-- later ones get a key of their own, as a run that was sent none. The pairs are found first: to number
-- every run took three times as long.
update run set idempotency_key = gen_random_uuid()::text
from (
  select r.id, row_number() over (partition by r.resource_id, r.idempotency_key order by r.created_at, r.id) as nth
  from run as r join (
    select resource_id, idempotency_key from run where resource_id is not null
    group by resource_id, idempotency_key having count(*) > 1
  ) as twice on twice.resource_id = r.resource_id and twice.idempotency_key = r.idempotency_key
) as same
where same.id = run.id and same.nth > 1;
update flow_run set idempotency_key = gen_random_uuid()::text
from (
  select r.id, row_number() over (partition by r.resource_id, r.idempotency_key order by r.created_at, r.id) as nth
  from flow_run as r join (
    select resource_id, idempotency_key from flow_run where resource_id is not null
    group by resource_id, idempotency_key having count(*) > 1
  ) as twice on twice.resource_id = r.resource_id and twice.idempotency_key = r.idempotency_key
) as same
where same.id = flow_run.id and same.nth > 1;

create unique index run_resource_key_idx on run (resource_id, idempotency_key);
create unique index flow_run_resource_key_idx on flow_run (resource_id, idempotency_key);

create index run_path_key_idx on run (workspace_id, script_path, idempotency_key);
create index flow_run_path_key_idx on flow_run (workspace_id, flow_path, idempotency_key);

-- Last: from here to the end of the migration, runs cannot be read either.
alter table run drop constraint run_workspace_id_script_path_idempotency_key_key;
alter table flow_run drop constraint flow_run_workspace_id_flow_path_idempotency_key_key;
