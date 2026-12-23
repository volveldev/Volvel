---
title: Set up the instance's mail
description: "Give the instance a mail server so it sends invitations, reset links and approval mail, and try mail without a server."
subjects: [install]
---

## Set up the instance's mail

By the end the instance sends the mail it owns: end users' invitations and password-reset links, a one-time link for a member's new password, and approval mail for flows.

## Before you start

- An SMTP server the control plane can reach, and an address mail is sent from.
- Mail is recommended for an instance people use, and not required. Without it the instance sends nothing: whoever makes an invitation is shown the link to pass on, and "Forgot your password" tells people to ask.
- Where mail is set up, signing up mails a link, and the address is proved when it is used. Read [What mail proves](#what-mail-proves) before you build rules on an email address.

## Set it up

:::steps
1. In `deploy/compose/.env`, set both. The first is the server as a URL, `smtp://user:password@host:port` or `smtps://user:password@host:port`:

   ```bash
   SMTP_URL=smtps://user:password@smtp.example.com:465
   MAIL_FROM=Volvel <no-reply@example.com>
   ```

   They must be set together. Setting one alone is refused with "SMTP_URL and MAIL_FROM must be set together."
2. Check the settings: `docker compose -f deploy/compose/compose.yaml run --rm --no-deps control-plane node dist/main.js check-config`.
3. Restart the instance. `GET /api/v1/instance` answers `"mail": true`.
:::

## The result

The instance sends mail itself. When a flow waits for an approval, each member who may decide it gets a mail with a link of their own: the members of the tenant who hold `approval:write` in the workspace and, when the step names groups or roles, are among them. Suspended and disabled members are not mailed, nor is an operator inside the tenant on an access grant. At most 50 are mailed for one step; the rest see it in the console.

A link:

- is the approver's own, and enough by itself: it opens a page with what is asked and Approve and Reject, with no sign-in. Opening it decides nothing, so a mail scanner that fetches links does no harm;
- works once, and only until 48 hours have passed, the step's own timeout comes, or anyone decides the approval. Then every link to it stops working;
- is checked again when used: a member suspended, or no longer allowed to decide, since the mail went out is refused.

A forwarded link can be used once by whoever holds it, and decides as the approver it was sent to. The decision is recorded as that member's, with `via: "email"` in the audit log.

A tenant sends mail from its flows through its own `smtp` connection, made by a worker. The instance's `SMTP_URL` is not used for that, and the mail server must be reachable from where workers run.

## What mail proves

An address a person types is not one they own. When a tenant lets people create their own account, what happens depends on whether the instance sends mail.

**With mail.** Sign-up makes the account and mails a link to the address, good for 48 hours. It signs nobody in. The link opens a page with **Finish and sign in**, and only that button uses the link, so a mail scanner that opens the link does not spend it. Until the button is pressed, a sign-in with the right password is refused ("Your email address is not proved yet. A new link has gone to …"; the API answers 403 `email_unproved`). Each such attempt mails a new link and ends the older one. A wrong password only says the email or the password is wrong. The API's sign-up answers 202 with `awaitingProof`, `email` and `sent`.

**Without mail.** Sign-up signs the person in at once, as before, and the address stays **unproved**.

What proves an address, with mail: using the sign-up link, or using an invitation or reset link that was mailed. A link a member of staff copied from the console and passed on does not prove it. An identity provider that vouches for the address proves it too, and so does a directory's SCIM push on the same terms. See [What proves an end user's email address](../../../develop/explanation/apps/app-access). Once proved, an address stays proved.

What mail also changes:

- An invitation made in the console is emailed. The console and the API do not show the link, so only the person who gets the email has it. The account has no password until its link is opened, so whoever opens it is someone who can read that mailbox. Without mail, the person who made the invitation passes the link on.
- "Forgot your password" sends a reset link to the address. The owner of an address can use it to take back an account someone else made with it: using the link sets a new password and signs out every session of the account. Without mail, the page tells people to ask.

Accounts made before the proof existed are unproved until one of these happens.

An app sees the result. The built-in attribute `email` holds an end user's address once it is proved, and is missing before. A table rule that matches `email` therefore matches only proved addresses. Without mail, nobody who signs up is proved, so such a rule matches none of them: invite them from the console (see [Invite end users](../../../administer/how-to/access/invite-end-users)) or have them sign in through an identity provider. Do not key an app's rules, or a script's or a flow's decisions, on the address as typed. Rules that name a person by their ID, a group or an attribute you set are not affected.

## Try mail without a server

`MAIL_CAPTURE_DIR=/some/folder` writes each message the instance would send to a file there (`To:`, `Subject:`, then the text), readable, and sends nothing. It overrides `SMTP_URL`, and **Instance**, then **Health**, says "Written to files, for development". The instance warns in its log when it starts. It is for development and tests, never for an instance people use: the files hold one-time links.

On an instance installed with [Compose](install-with-compose), a second Compose file, `deploy/compose/compose.captured-mail.yaml`, sets it. The mail then goes to a folder of your machine that you name in `MAIL_DIR`.

:::steps
1. Make the folder. The outer folder is private, so that other users of the machine cannot read the links. The inner one is open, because the instance writes there as a user of its own:

   ```bash
   mkdir -p "$HOME/volvel-mail/files"
   chmod 700 "$HOME/volvel-mail"
   chmod 777 "$HOME/volvel-mail/files"
   ```

2. From the repository root, start the instance with both files. This also works when the instance runs already:

   ```bash
   export MAIL_DIR="$HOME/volvel-mail/files"
   docker compose -f deploy/compose/compose.yaml -f deploy/compose/compose.captured-mail.yaml up -d --wait
   ```

   `GET /api/v1/instance` answers `"mail": true`.
3. To stop keeping mail, start the instance with the first file alone: `docker compose -f deploy/compose/compose.yaml up -d --wait`. Then delete the folder.
:::

## If it does not work

- **People who sign up are not getting their link.** The sign-up page says the link could not be sent. Check `SMTP_URL`, `MAIL_FROM` and the log. Signing in with the password sends a new link.
- **Invitations are not arriving.** Check `SMTP_URL`, `MAIL_FROM` and the instance's log, which names the address that could not be sent to.
- **The log says "MAIL_CAPTURE_DIR is set: mail is written to files there and nothing is sent. For development only".** Remove `MAIL_CAPTURE_DIR`.
- **A tenant's flow cannot send mail.** That is the tenant's `smtp` connection, not this setting.

Related: [Settings](../../reference/settings).
