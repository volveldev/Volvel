-- An app end user's own settings, kept so they follow the person from browser to browser:
-- the order of a table's columns, for now. The end-user side of member_preference, with the
-- same limits: never audited, the instance's to keep, and gone with the person.
create table end_user_preference (
  end_user_id uuid not null references end_user (id) on delete cascade,
  key text not null check (char_length(key) between 1 and 120),
  value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (end_user_id, key)
);
