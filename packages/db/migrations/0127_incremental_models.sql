-- Incremental models (decision 0019, #522). A pipeline run may read everything: a full refresh,
-- asked for with the run, replaces the whole table of each model it runs. A model run records the
-- column it read by, the window it read, as Postgres writes that column's type, and the highest
-- value of it its table held after the write. The watermark a run starts from is read from the
-- table itself, never from these records, so a clone, an import or a restore carries it with the
-- rows. A backfill's range and slices (`range_from`, `range_to`, `slice`) are #524's.
alter table pipeline_run add column full_refresh boolean not null default false;
alter table model_run add column window_by text;
alter table model_run add column window_from text;
alter table model_run add column window_to text;
alter table model_run add column watermark text;
