-- How a model's run read and wrote, as its definition said when the run started (#625): the merge
-- key, the column an incremental model reads by, its lookback, and a partitioned model's grain. A
-- run's page and `volvel run` say what the run did from it, never from today's definition. Null
-- for a run made before 0.12, which said none of it.
alter table model_run add column reads jsonb;
