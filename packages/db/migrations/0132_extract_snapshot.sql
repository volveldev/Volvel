-- An extract's run (decision 0018, #521): the source table its worker read, and the snapshot it
-- read it in. `{ source, table, at, rows }`: the data source's path and the table's name are kept
-- when the read is asked of a worker; the source's clock at the snapshot and the rows it gave once
-- the worker has read them. Null for a model that is not an extract.
alter table model_run add column snapshot jsonb;
