-- A code model's run (decision 0017, #517): the `run` a worker runs its code in. The model run
-- names it, so its page shows that run's logs. No foreign key, as `run.model_run_id` has none:
-- a tenant's runs and model runs are imported apart, and a run's retention may take it first.
alter table model_run add column run_id uuid;
