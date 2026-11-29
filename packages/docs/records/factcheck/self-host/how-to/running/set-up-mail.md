# Fact-check: self-host/how-to/running/set-up-mail.md

Written at commit `14f7d5b9`. Lines are those of that commit. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `SMTP_URL` is `smtp:` or `smtps:`; set with `MAIL_FROM`. | `apps/control-plane/src/config.ts:248-252`; run: check-config printed "SMTP_URL and MAIL_FROM must be set together." | writer, 2026-11-23 | holds |
| Approval mail goes to members with `approval:write`; at most 50; link 48 h; opening decides nothing. | `kernel/flows/approvers.ts:248` (`MAX_ASKED`), `approval-links.ts:20` (`LINK_HOURS`) | writer, 2026-11-23 | holds for 50 and 48; the rest carried from `docs/self-hosting.md` |
| `MAIL_CAPTURE_DIR` overrides SMTP; Compose does not pass it. | `config.ts:255`; `compose.yaml` (absent) | writer, 2026-11-23 | holds |
| `GET /api/v1/instance` has `mail`. | run: `"mail":false` | writer, 2026-11-23 | holds |
| A mail was actually sent. | none | writer, 2026-11-23 | NOT RUN: no mail server |

## Second check (2026-11-23)

Run with a node SMTP sink on the execution network: `check-config`, `mail:true`, a member's password link arrived with the expected subject and text. Page gained the member password link (`member-resets.ts:37`). `MAIL_CAPTURE_DIR` run: file written, SMTP_URL ignored, warning logged. Approval mail not run; 48 h and 50 hold in code.

## Round three (2026-11-26): what mail does and does not prove

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Sign-up takes any address and signs the person in at once, mail or not | `apps/control-plane/src/routes/endusers.ts:1013-1055`; `kernel/apps/front.ts:379-411`; `kernel/endusers.ts:40-75` (`createEndUser` checks nothing; `end_user` has no verified column) | writer, code, 2026-11-26 | holds |
| An invitation made in the console makes an account with no password; its link is emailed when mail is set up | `routes/endusers.ts:150-170`, `:264-310`; `kernel/endusers.ts:40-75` | writer, code, 2026-11-26 | holds |
| "Forgot your password" sends a link only when mail is set up; using a link sets the password and deletes the account's app sessions | `kernel/apps/front.ts:465-503`; `kernel/endusers.ts:205-262` (`app_session` deleted at `:258`) | writer, code, 2026-11-26 | holds |
| A provider of end users refuses an email the provider says is not verified | `kernel/sso/people.ts:89-93` | writer, code, 2026-11-26 | holds (only when the answer says false) |
| The address is stored trimmed and in lower case, and an app sees it as `email` | `kernel/endusers.ts:16-24`; `kernel/apps/sessions.ts:122-134` | writer, code, 2026-11-26 | holds |
| End users are made by sign-up, invitation, or a provider (sign-in or push); the console has no bulk import of them | `routes/endusers.ts:264`; `kernel/sso/people.ts:156`; `kernel/sso/scim.ts:663` | writer, code, 2026-11-26 | holds |

## Round four (2026-11-28): proof of an end user's email address (#31)

Lines are those of the working tree of branch `feat/end-user-email-proof`, before its commit. Paths are under `apps/control-plane/src`. Read in code, not run.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Where mail is sent, sign-up makes the account with `awaiting_proof`, mails a link and signs nobody in; the API answers 202 with `awaitingProof`, `email`, `sent`. | `routes/endusers.ts:1066-1130` (`proving = kernel.mail.configured`, 202 at `:1128`); `kernel/apps/front.ts:452-480`; `kernel/endusers.ts:276-297` (`sendProofLink`) | writer, read in code, not run, 2026-11-28 | holds |
| The sign-up link is good for 48 hours and works once; its subject and mail are sent only where mail is set up. | `kernel/endusers.ts:13` (`PROVE_HOURS`), `:232-250` (`proveWithToken`, `used_at` set), `:276-297` | writer, read in code, not run, 2026-11-28 | holds |
| The link opens a page with **Finish and sign in**; only its POST uses the token. | `kernel/apps/front.ts:504-529` (GET shows `provePage`, POST calls `proveWithToken`); `kernel/apps/pages.ts:228-244` | writer, read in code, not run, 2026-11-28 | holds |
| `POST /tenants/{t}/end-user-auth/proofs { token }` answers 200 with the session and signs the person in. | `routes/endusers.ts:1138-1175` | writer, read in code, not run, 2026-11-28 | holds |
| Sign-in with the right password is refused, 403 `email_unproved`, and mails a new link that ends the older one; the portal says "Your email address is not proved yet. A new link has gone to …"; a wrong password says only that the email or password is wrong. | `routes/endusers.ts:1001-1017`; `kernel/endusers.ts:299-308` (`refuseUnproved`), `:118-135` (`createPasswordToken` ends older tokens); `kernel/apps/front.ts:416-433`; `packages/manifest/src/errors.ts:232` | writer, read in code, not run, 2026-11-28 | holds |
| Where the instance sends no mail, sign-up signs the person in at once and the address stays unproved. | `routes/endusers.ts:1096-1141`; test "where the instance sends no mail, sign-up signs the person in, and the address is unproved" (`apps.test.ts` ("where the instance sends no mail, sign-up signs the person in…")) | writer, read in code, not run, 2026-11-28 | holds |
| A mailed invitation or reset link proves the address; a link a member of staff copied out of the console does not (`mailed` is set only when the link was emailed). Once proved, an address stays proved. | `routes/endusers.ts:201` (`noteMailed` after a send); `kernel/endusers.ts:198-201`, `:208-215`, `:217-229` (`coalesce`, first proof kept), `:396` | writer, read in code, not run, 2026-11-28 | holds |
| An identity provider proves the address when its domain is proved for the provider, the provider says the email is verified, or, for SAML, the tenant has `trustEmail`. | `kernel/sso/people.ts:250-258`; test with `trustEmail` in `sso.test.ts` ("a signed assertion makes the person…") | writer, read in code, not run, 2026-11-28 | holds |
| A SCIM push proves the address on the same terms (proved domain, or `trustEmail`). | `kernel/sso/scim.ts:771-772` | writer, read in code, not run, 2026-11-28 | holds |
| The built-in attribute `email` holds the address once proved and is missing before; a tenant's own attribute of that name is replaced; rules read it through the same function. | `kernel/endusers.ts:536-548` (`endUserAttributes`); `kernel/data/rows.ts:156-169` (`scopeFor`); test "a rule on the built-in email matches a proved address, and never one only typed (#31)" (`apps.test.ts` ("a rule on the built-in email matches a proved address…")) | writer, read in code, not run, 2026-11-28 | holds |
| Accounts made before are unproved until one of the above happens. | `end_user.email_proved_at` is null by default (`kernel/endusers.ts:74-77`, migration `0109_end_user_email_proof.sql`) | writer, read in code, not run, 2026-11-28 | holds |

The flow with mail is run by `apps.test.ts` ("sign-up is off until the tenant turns it on"):
portal and API sign-up mail a link and do not sign in (`202`), a sign-in before it is used is
`403 email_unproved` and mails a new link, opening the link uses nothing, its POST signs in with
`emailProved: true`, it works once, and the older link is ended.
