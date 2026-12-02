-- A reply cut off by a closed page or a lost connection is not one the person stopped (#359).
-- Both end the reply and keep what was written; only Stop asks for it first, and says so here.
alter table assistant_message drop constraint assistant_message_stop_check;
alter table assistant_message add constraint assistant_message_stop_check check (stop in (
  'end', 'tool', 'length', 'refusal', 'error',
  'waiting', 'rate_limited', 'cap_reached', 'limit', 'stopped', 'cut_off'
));

-- When the person last pressed Stop in this conversation. A reply whose connection closes after
-- it was asked to stop, and after it started, was stopped; any other closed connection cut it off.
alter table assistant_conversation add column stop_asked_at timestamptz;
