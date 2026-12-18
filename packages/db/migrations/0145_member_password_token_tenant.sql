-- The tenant a member's password link was made in. Null for a link an operator made at the
-- instance. When a link that was handed back to whoever made it (not mailed) is used, the rules
-- for making it are checked again in that tenant: the account must still belong to it alone and
-- hold nothing at the instance, and whoever made it must still hold as much as the account does.
alter table member_password_token
  add column made_in_tenant_id uuid references tenant (id) on delete cascade;
comment on column member_password_token.made_in_tenant_id is
  'The tenant the link was made in, or null where an operator made it at the instance.';
create index member_password_token_made_in_tenant_idx
  on member_password_token (made_in_tenant_id);

-- A link handed back before this column was kept does not say where it was made, so it cannot be
-- checked again. It stops working; whoever made it can make a new one.
delete from member_password_token where used_at is null and not mailed;

-- Who made an end user's invitation or reset link, where someone of the tenant made it. Null for a
-- link the person asked for themselves, and for the link sign-up mails. When such a link is used,
-- whoever made it must still hold `end_user:write` in the tenant.
alter table end_user_token add column made_by_type text;
alter table end_user_token add column made_by_id uuid;
comment on column end_user_token.made_by_type is
  'The kind of principal (member or service_account) who made the link for someone else. Null where the person asked for it.';
comment on column end_user_token.made_by_id is
  'The id of that principal. It is not a foreign key: if they go away, the link stops working.';

-- Until now an invitation or a reset link that staff made was handed back to them even where it was
-- also mailed, and it was marked mailed, so using it proved the address. Such a link not used yet
-- stays good, but using it proves nothing. A link mailed from now on is not handed back.
update end_user_token set mailed = false
  where used_at is null and purpose in ('invite', 'reset');
