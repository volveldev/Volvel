-- The files to remove from the file storage. The storage is not part of a transaction, so a file
-- that has to go is written down here in the transaction that removes its last row, and its entry
-- goes when the file is gone. An entry holds the key and no name of a person or a tenant.
create table object_removal (
  key text primary key,
  not_before timestamptz not null default now(),
  tries integer not null default 0,
  since timestamptz not null default now(),
  held_until timestamptz
);
create index object_removal_due on object_removal (not_before);
comment on table object_removal is
  'Files to remove from the file storage. An entry goes when its file is gone.';
comment on column object_removal.not_before is
  'The file is not removed before this time: the next try, or the time that a file has to get its row.';
comment on column object_removal.since is
  'When the file was first to be removed. The log says so when it is still there a day later.';
comment on column object_removal.held_until is
  'Set while the storage is asked to remove the file: whether it is there is not known until then. It runs out, for a process that stopped.';
