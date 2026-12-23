-- A trigger source's run gives an answer, and the answer starts the trigger's script or flow. This
-- is set as that run ends and cleared in the transaction that starts what it asked for, so an
-- answer that could not be passed on is found and passed on later (#1040). Null for every other
-- run, and for a source's run that ended before this column was kept.
alter table run add column relay_pending_since timestamptz;
comment on column run.relay_pending_since is
  'When this trigger source''s run ended, while its answer has not yet been passed on to what it starts.';
create index run_relay_pending_idx on run (relay_pending_since) where relay_pending_since is not null;
