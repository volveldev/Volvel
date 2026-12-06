-- The history write mode (decision 0020, #523). A history model keeps each version of a key's row:
-- a run closes the current versions whose tracked values changed and opens new ones, and a full
-- read closes the keys it no longer gives. A run records how many versions it closed for each.
-- Versions opened are `rows_inserted`, current versions changed in place `rows_updated`, and a
-- history run deletes nothing.
alter table model_run drop constraint model_run_write_mode_check;
alter table model_run add constraint model_run_write_mode_check
  check (write_mode in ('replace', 'append', 'merge', 'history'));
alter table model_run add column rows_closed bigint;
alter table model_run add column rows_gone bigint;
