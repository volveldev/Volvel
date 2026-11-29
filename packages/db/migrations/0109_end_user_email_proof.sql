-- An end user's email address, proved (#31). Until now anyone could sign up to an app with any
-- address, and an app that showed a person the rows carrying their address showed them to
-- whoever typed it.

-- When the address was proved: a link mailed to it was used, or an identity provider vouched
-- for it. Null is unproved, which every account made before this is.
alter table end_user add column email_proved_at timestamptz;

-- Signed up where the instance sends mail, and the link not used yet: no sign-in until it is.
alter table end_user add column awaiting_proof boolean not null default false;

-- A third kind of link: the one sign-up mails, which proves the address and signs the person in.
alter table end_user_token drop constraint end_user_token_purpose_check;
alter table end_user_token add constraint end_user_token_purpose_check
  check (purpose in ('invite', 'reset', 'prove'));

-- Whether the link went by mail. Only a link that went to the address proves it: a link staff
-- copied from the console proves nothing about who holds the mailbox.
alter table end_user_token add column mailed boolean not null default false;
