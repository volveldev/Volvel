-- A data source only workers reach (decision 0024, #593). Its binding says so (`reach`), and may
-- name the pool of workers that reads it in this workspace (`pool`), over its definition's
-- `worker:`. The control plane never connects to a `workers` binding: Test, health and its tables
-- are tasks on a worker of that pool. Every binding before 0.12 is reached by the instance.
alter table data_source_binding
  add column reach text not null default 'instance'
    check (reach in ('instance', 'workers')),
  add column pool text
    check (pool is null or (pool ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and pool <> 'default'));

-- One kind of task reads a source for a person: `read-source`, with an `op` (`check` for Test and
-- the health check; a page of rows, later). Its worker is given the source as for an extract.
alter table task drop constraint task_kind_check;
alter table task add constraint task_kind_check
  check (kind in ('describe', 'deliver', 'test-connection', 'describe-source', 'extract', 'read-source'));

-- What the last check found when it is not what `ok` says: `unknown`, a check no worker took
-- (decision 0024 §7). Not checked is not failing, and keeps what the check before found. Null:
-- as `ok` says, reached or failing, as every check before 0.12.
alter table health_check
  add column state text check (state in ('ok', 'failing', 'unknown'));
