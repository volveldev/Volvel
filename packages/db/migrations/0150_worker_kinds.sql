-- What a worker takes, and the runs whose wait for a worker a person was told of (#1206).
--
-- A worker says with each claim which kinds of job it takes. A worker that is connected and never
-- takes the read of a data source looked the same as one that is busy, so the read waited for ever.
-- Null for a worker that has not asked for work since this column: what it takes is not known.
alter table worker add column kinds text[];

-- Whether the alert "still waiting for a worker" was sent for the run: it is sent once.
alter table pipeline_run add column wait_told boolean not null default false;
