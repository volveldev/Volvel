-- How a pipeline run was asked for (#673): with `upstream`, every model the asked model reads,
-- directly or not, ran first; with `pipeline`, the run is of every model in that folder. A retry
-- of the whole run asks the same way.
alter table pipeline_run add column upstream boolean not null default false;
alter table pipeline_run add column pipeline text;
