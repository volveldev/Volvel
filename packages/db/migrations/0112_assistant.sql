-- The assistant's settings, the operator's switch for one tenant, and the role that lets a
-- person use it (#260, decision 0010).
--
-- Using the assistant is `assistant:write`, a permission no wildcard gives (`explicit` in the
-- manifest), so no existing role holds it: not `tenant_admin`'s `*:*`, and it is not added to
-- any role by name. It comes only from a binding of `assistant_user`, or of a role that names it.

insert into role (id, name, description, permissions, builtin) values
  ('00000000-0000-7000-8000-000000000012', 'assistant_user',
   'Uses the assistant. It acts with the person''s own permissions.',
   '{assistant:read,assistant:write}', true);

-- An operator turned the assistant off for this tenant. Only an operator sets it, and the
-- tenant's own settings cannot undo it. It belongs to this instance, so an export leaves it out.
alter table tenant add column assistant_blocked boolean not null default false;

-- One row per tenant, once a tenant admin has chosen a provider. Who may use the assistant is
-- not here: it is who is bound to a role that names `assistant:write`.
create table tenant_assistant (
  tenant_id uuid primary key references tenant (id),
  provider text not null check (provider in ('anthropic', 'openai', 'gemini', 'scripted')),
  -- The model's id at the provider. Null until one is chosen.
  model text,
  -- The provider's key, sealed under the tenant's key with the name `assistant:key` and the
  -- tenant's id in place of a workspace, as the repository's token is. Never returned.
  credential bytea,
  credential_set_at timestamptz,
  credential_set_by_type text,
  credential_set_by_id uuid,
  enabled boolean not null default false,
  -- Tokens a month, in and out together. Null: no cap.
  monthly_cap_tokens bigint check (monthly_cap_tokens is null or monthly_cap_tokens > 0),
  -- The last check of the saved key: its result, when, and the words for it. Never the key.
  last_check jsonb,
  updated_at timestamptz not null default now()
);
create trigger tenant_assistant_credential_set before insert or update on tenant_assistant
  for each row execute function stamp_credential_set();
