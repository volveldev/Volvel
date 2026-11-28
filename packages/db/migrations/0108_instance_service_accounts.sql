-- Service accounts of the instance (#36, owner, 2026-11-28): a key that is not a person, made by
-- an operator, holding roles at the instance, so that a monitor, a deploy pipeline or an agent can
-- do an operator's routine work without an operator's key. An account with no tenant is the
-- instance's. Inside a tenant it holds nothing by its instance roles: it gets in by an operator's
-- access grant (time-limited, audited as operator access) or by the tenant's own binding.

alter table service_account alter column tenant_id drop not null;
comment on column service_account.tenant_id is
  'The tenant the account belongs to. Null for an account of the instance, which operators make.';
-- Turned off: none of its keys works, and nothing it holds counts.
alter table service_account add column disabled_at timestamptz;
-- An instance account's name is unique among the instance's (a tenant's are unique in the tenant).
create unique index service_account_instance_name_idx on service_account (name)
  where tenant_id is null;

-- A grant is an operator's, or an instance account's: one of the two.
alter table access_grant alter column member_id drop not null;
alter table access_grant
  add column service_account_id uuid references service_account (id) on delete cascade;
alter table access_grant
  add constraint access_grant_one_holder check ((member_id is null) <> (service_account_id is null));
create index access_grant_service_account_idx on access_grant (service_account_id)
  where service_account_id is not null;

-- What an instance account may be given at the instance. Neither gives what makes keys, roles,
-- bindings, members, accounts or grants: a key that leaked makes no more keys or power.
insert into role (id, name, description, permissions, builtin) values
  ('00000000-0000-7000-8000-000000000020', 'instance_reader',
   'Reads the instance: its settings, health, figures of every tenant, and the list of tenants. For a monitor.',
   '{instance:read,tenant:read}', true),
  ('00000000-0000-7000-8000-000000000021', 'instance_operator',
   'Reads the instance, and does an operator''s routine work: pausing triggers, the instance''s audit log. For a pipeline or an agent.',
   '{instance:read,instance:write,tenant:read,audit:read}', true);
