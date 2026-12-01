-- A person's conversations with the assistant, kept per person under the tenant's retention and
-- export (#261, decision 0010). Nobody but the person reads them, tenant admins included.

create table assistant_conversation (
  id uuid primary key,
  tenant_id uuid not null references tenant (id) on delete cascade,
  member_id uuid not null references member (id) on delete cascade,
  -- The workspace it was started in. A conversation outlives the workspace.
  workspace_id uuid references workspace (id) on delete set null,
  -- Null until it is named, or until its first message names it.
  title text check (title is null or char_length(title) between 1 and 80),
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  -- What every message of it used, added up as each is kept.
  input_tokens bigint not null default 0 check (input_tokens >= 0),
  output_tokens bigint not null default 0 check (output_tokens >= 0),
  -- A person who leaves the tenant takes their conversations in it with them.
  foreign key (tenant_id, member_id) references tenant_member (tenant_id, member_id)
    on delete cascade
);
create index assistant_conversation_list_idx
  on assistant_conversation (tenant_id, member_id, last_message_at desc);
-- What retention removes: whole conversations, by their last message.
create index assistant_conversation_last_idx on assistant_conversation (tenant_id, last_message_at);
create index assistant_conversation_workspace_idx on assistant_conversation (workspace_id);
create index assistant_conversation_member_idx on assistant_conversation (member_id);

create table assistant_message (
  id uuid primary key,
  conversation_id uuid not null references assistant_conversation (id) on delete cascade,
  tenant_id uuid not null references tenant (id) on delete cascade,
  seq integer not null check (seq >= 1),
  -- The roles of the neutral conversation format (@volvel/assistant): `user` is the person.
  role text not null check (role in ('user', 'assistant', 'tool')),
  -- The format's parts, with what a provider asked to have sent back (`meta`) kept intact.
  parts jsonb not null check (jsonb_typeof(parts) = 'array'),
  -- Where the person was when they sent it (#263).
  context jsonb,
  provider text,
  model text,
  -- What the provider reported this message used. Null where nothing was asked of it.
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  cached_tokens integer check (cached_tokens >= 0),
  -- Why the reply ended: the format's stop reasons.
  stop text check (stop in ('end', 'tool', 'length', 'refusal', 'error')),
  created_at timestamptz not null default now(),
  unique (conversation_id, seq)
);
-- This month's usage of a tenant is one indexed sum.
create index assistant_message_usage_idx on assistant_message (tenant_id, created_at);

-- How long conversations are kept after their last message: a tenant's own, or the instance's
-- (RETENTION_ASSISTANT_DAYS).
alter table tenant_retention add column assistant_days integer
  check (assistant_days between 1 and 3650);
