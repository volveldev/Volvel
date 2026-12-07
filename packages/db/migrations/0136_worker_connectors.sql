-- Workers say which databases they read (decision 0023 §9, #588). A worker names, in its claim,
-- the connectors it has a reader for; a task that reads a data source carries its source's
-- connector, and only a worker that names it takes the task.
--
-- Null on a worker: it said nothing, as a worker older than 0.12 does, and reads Postgres only.
alter table worker add column connectors text[];

-- Null on a task: it reads no data source, and any worker of its pool that takes its kind may
-- take it. Tasks queued before this read Postgres, the only connector there was.
alter table task add column connector text;
