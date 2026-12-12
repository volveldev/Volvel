-- The assistant's reply runs on the instance apart from the page that asked for it (#725,
-- decision 0029). The page may close, reload or go to the documentation: the turn goes on, its
-- events are kept as it goes, and a page that comes back reads what it missed, then the rest.

-- The conversation's latest turn, and the last message kept before it: a page that comes back
-- draws the messages up to there, then the turn from its events.
alter table assistant_conversation add column turn_id uuid;
alter table assistant_conversation add column turn_from_seq integer;
-- Written every few seconds by the replica that runs the turn. A turn whose replica stopped
-- writing it (the instance restarted or failed) is taken as lost, and ended `cut_off`.
alter table assistant_conversation add column replying_beat timestamptz;
-- A reply that ended and that the person has not seen yet: `ready`, or `waiting` on them (a
-- change to confirm, or a question). The console's dot on the assistant's button shows it, and
-- it goes once the conversation is shown.
alter table assistant_conversation add column unseen text check (unseen in ('ready', 'waiting'));

-- The events of a conversation's latest turn, in order, as the stream sends them. A new turn
-- in the conversation removes the earlier one's. Never exported: the kept messages hold the reply.
create table assistant_turn_event (
  tenant_id uuid not null references tenant (id) on delete cascade,
  conversation_id uuid not null references assistant_conversation (id) on delete cascade,
  turn_id uuid not null,
  seq integer not null check (seq >= 1),
  type text not null,
  data jsonb not null,
  primary key (conversation_id, turn_id, seq)
);
create index assistant_turn_event_tenant_idx on assistant_turn_event (tenant_id);
