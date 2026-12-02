-- Auto (#288, decision 0010, 3): a chat in which the assistant works through a task by itself,
-- and still asks before what it cannot undo.

-- Whether people of the tenant may turn Auto on in a chat. Allowed unless a tenant admin says no.
alter table tenant_assistant add column auto_allowed boolean not null default true;

-- The flows and scripts a tenant admin lets the assistant run without asking, in Auto. A row
-- goes with its resource, and so with its workspace and its tenant.
create table assistant_unasked_run (
  resource_id uuid primary key references resource (id) on delete cascade,
  tenant_id uuid not null references tenant (id) on delete cascade,
  workspace_id uuid not null references workspace (id) on delete cascade,
  added_at timestamptz not null default now()
);
create index assistant_unasked_run_tenant_idx on assistant_unasked_run (tenant_id);
create index assistant_unasked_run_workspace_idx on assistant_unasked_run (workspace_id);

-- The chat's mode: every new chat asks first; the person turns Auto on for one chat.
alter table assistant_conversation add column mode text not null default 'ask_first'
  check (mode in ('ask_first', 'auto'));

-- What Auto did by itself, with no card, is kept as an action like any other, marked `auto`, so
-- the chat lists it and the person can undo a draft it saved (`undone_at`).
alter table assistant_action add column auto boolean not null default false;
alter table assistant_action add column undone_at timestamptz;
