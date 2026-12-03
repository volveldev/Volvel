-- How hard the assistant thinks before it answers, as a tenant admin sets it (#375). Thinking is
-- billed as output, so a reply's cost follows it. Standard unless a tenant admin changes it.
alter table tenant_assistant add column thinking text not null default 'standard'
  check (thinking in ('light', 'standard', 'thorough'));

-- The setting each step of a reply was written with, beside its provider, model and tokens: what
-- was used is read with how hard it thought. Null for a message written before, and for the person's.
alter table assistant_message add column thinking text
  check (thinking in ('light', 'standard', 'thorough'));

-- And in the month's counter, which is never lowered: the tokens sent and written at each setting,
-- as `{"standard": {"input": 1200, "output": 300}}`. Tokens counted before the setting are under none.
alter table assistant_usage add column by_thinking jsonb not null default '{}'::jsonb;
