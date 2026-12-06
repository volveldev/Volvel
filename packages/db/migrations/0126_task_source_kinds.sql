-- Two kinds of task that read a tenant's data source on its worker (decision 0018): an extract
-- copies one of its tables into a derived table, and describe-source reads its tables' columns.
-- The worker is given the one source the task names, while it holds the task.
alter table task drop constraint task_kind_check;
alter table task add constraint task_kind_check
  check (kind in ('describe', 'deliver', 'test-connection', 'describe-source', 'extract'));
