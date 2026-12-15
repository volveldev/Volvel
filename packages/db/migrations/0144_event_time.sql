-- Operate › Events is narrowed to a time window, as Runs is (#857). Without this, a window that
-- holds few events reads every older event of the workspace to find them.
create index event_workspace_time_idx on event (workspace_id, occurred_at desc);
