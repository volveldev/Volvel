-- The assistant's loop (#262, decision 0010): why a reply ended, in the words the person read;
-- one reply at a time per conversation; the writes it proposed, each waiting for the person; and
-- the tokens each person used each month, which deleting a conversation never lowers.

-- A reply ends for more reasons than a provider's step does: it waits for the person, it was
-- stopped, it reached a limit or the tenant's monthly cap.
alter table assistant_message drop constraint assistant_message_stop_check;
alter table assistant_message add constraint assistant_message_stop_check check (stop in (
  'end', 'tool', 'length', 'refusal', 'error',
  'waiting', 'rate_limited', 'cap_reached', 'limit', 'stopped'
));
-- What the person was told when the reply ended, so a reload says the same.
alter table assistant_message add column stop_message text;

-- Set while a reply is being written, so a second one waits. A reply that outlived its replica
-- is taken as over once the reply's time limit has long passed.
alter table assistant_conversation add column replying_since timestamptz;

-- A write the assistant proposed, waiting for the person's "Do it". Moved from `pending` to
-- `running` once, by a conditional update, so a double press or a second tab runs it once.
create table assistant_action (
  id uuid primary key,
  tenant_id uuid not null references tenant (id) on delete cascade,
  conversation_id uuid not null references assistant_conversation (id) on delete cascade,
  -- The assistant's message that asked for it, and the call's id there.
  message_id uuid not null references assistant_message (id) on delete cascade,
  call_id text not null,
  -- Its place among the writes of that message: they are decided in this order.
  position integer not null check (position >= 0),
  -- Where its tool works. A pending action outlives a deleted workspace, and is then refused.
  workspace_id uuid references workspace (id) on delete set null,
  tool text not null,
  input jsonb not null,
  -- The permission the tool needs, named if it is gone when the person presses Do it.
  permission text,
  -- What will happen, in the platform's words, written by the tool.
  summary text not null,
  diff jsonb,
  status text not null default 'pending'
    check (status in ('pending', 'running', 'done', 'declined', 'failed', 'expired')),
  result jsonb,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  unique (message_id, call_id)
);
create index assistant_action_conversation_idx on assistant_action (conversation_id, status);
create index assistant_action_workspace_idx on assistant_action (workspace_id);
create index assistant_action_tenant_idx on assistant_action (tenant_id);

-- The tokens each person used in a tenant each month, added to with every provider call. The
-- monthly cap and the usage a tenant admin reads come from here, so deleting a conversation
-- never lowers them. Kept 13 months after the month ends; outlives the person's membership.
create table assistant_usage (
  tenant_id uuid not null references tenant (id) on delete cascade,
  member_id uuid not null,
  -- The month, `YYYY-MM`, in UTC.
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  input_tokens bigint not null default 0 check (input_tokens >= 0),
  output_tokens bigint not null default 0 check (output_tokens >= 0),
  primary key (tenant_id, month, member_id)
);

-- What was kept before this table existed.
insert into assistant_usage (tenant_id, member_id, month, input_tokens, output_tokens)
select m.tenant_id, c.member_id, to_char(m.created_at at time zone 'UTC', 'YYYY-MM'),
  coalesce(sum(m.input_tokens), 0), coalesce(sum(m.output_tokens), 0)
from assistant_message m
join assistant_conversation c on c.id = m.conversation_id
where m.input_tokens is not null or m.output_tokens is not null
group by 1, 2, 3;
