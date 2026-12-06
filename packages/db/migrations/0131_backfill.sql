-- A backfill (decision 0019 §6, #524): one pipeline run over a range of days, both included, cut
-- into day, week (Monday to Sunday) or month slices at midnight UTC, the first and last cut to the
-- range. Each slice of a model is a model run of its own, whose window is the slice; `slice` is
-- its place in the range, from 0. A model that is not incremental runs once, with no slice.
alter table pipeline_run
  add column range_from date,
  add column range_to date,
  add column slice text check (slice in ('day', 'week', 'month')),
  add constraint pipeline_run_range_check check (
    (range_from is null) = (range_to is null)
    and (range_from is null) = (slice is null)
    and (range_to is null or range_to >= range_from)
  );
alter table model_run add column slice integer check (slice >= 0);
