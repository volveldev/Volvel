# Fact-check: administer/how-to/access/invite-end-users

Commit: 5ebf1c80 plus the working tree, 2026-11-23. Written by the access writer.

Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Steps | `apps/console/src/screens/EndUsers.tsx` | writer, 2026-11-23; second agent, 2026-11-23 | holds as read |
| Days | `apps/control-plane/src/kernel/endusers.ts:10` | writer, 2026-11-23; second agent, 2026-11-23 | holds as read |
| Invite dialog, link dialog texts, 7-day link, 2-hour reset | `apps/console/src/screens/EndUsers.tsx:100-175`; mail file in mail-31 | second agent, 2026-11-23 | holds; run on the instance, mailed case seen in the mail file, unmailed case read from the code |
| Attribute refusals | `apps/console/src/screens/EndUsers.tsx` (Attributes); run | second agent, 2026-11-23 | corrected: a bad name is refused after Save in a notice, not at the field; a repeated name is refused at the field. fault fixed (fc): a bad attribute name is refused at the field, not after Save, confirmed in the code (Groups.tsx AttributesDialog); the page now says so |
| Status Invited -> Active after the link is used, Last signed in | `apps/console/src/screens/EndUsers.tsx:103-109` | second agent, 2026-11-23 | holds; confirmed in the browser through /portal/<slug>/set-password |

## Round four (2026-11-28): proof of an end user's email address (#31)

Lines are those of the working tree of branch `feat/end-user-email-proof`, before its commit. Paths are under `apps/control-plane/src`. Read in code, not run.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Where mail is sent, sign-up makes the account with `awaiting_proof`, mails a link and signs nobody in; the API answers 202 with `awaitingProof`, `email`, `sent`. | `routes/endusers.ts:1066-1130` (`proving = kernel.mail.configured`, 202 at `:1128`); `kernel/apps/front.ts:452-480`; `kernel/endusers.ts:276-297` (`sendProofLink`) | writer, read in code, not run, 2026-11-28 | holds |
| The sign-up link is good for 48 hours and works once; its subject and mail are sent only where mail is set up. | `kernel/endusers.ts:13` (`PROVE_HOURS`), `:232-250` (`proveWithToken`, `used_at` set), `:276-297` | writer, read in code, not run, 2026-11-28 | holds |
| Sign-in with the right password is refused, 403 `email_unproved`, and mails a new link that ends the older one; the portal says "Your email address is not proved yet. A new link has gone to …"; a wrong password says only that the email or password is wrong. | `routes/endusers.ts:1001-1017`; `kernel/endusers.ts:299-308` (`refuseUnproved`), `:118-135` (`createPasswordToken` ends older tokens); `kernel/apps/front.ts:416-433`; `packages/manifest/src/errors.ts:232` | writer, read in code, not run, 2026-11-28 | holds |
| Where the instance sends no mail, sign-up signs the person in at once and the address stays unproved. | `routes/endusers.ts:1096-1141`; test "where the instance sends no mail, sign-up signs the person in, and the address is unproved" (`apps.test.ts` ("where the instance sends no mail, sign-up signs the person in…")) | writer, read in code, not run, 2026-11-28 | holds |
| A mailed invitation or reset link proves the address; a link a member of staff copied out of the console does not (`mailed` is set only when the link was emailed). Once proved, an address stays proved. | `routes/endusers.ts:201` (`noteMailed` after a send); `kernel/endusers.ts:198-201`, `:208-215`, `:217-229` (`coalesce`, first proof kept), `:396` | writer, read in code, not run, 2026-11-28 | holds |
| The API shows `emailProvedAt` (null while unproved) and `awaitingProof`; the console shows Proved, Not proved and Waiting for the link. | `routes/endusers.ts:69-110`; `apps/console/src/screens/EndUsers.tsx` (`StatePill` `email_proved`, `email_unproved`, `awaiting_proof`); `apps/console/src/kit/status.tsx` | writer, read in code, not run, 2026-11-28 | holds |
| `email` cannot be given as an attribute in the console; the API refuses it. | `routes/endusers.ts:433-438` | writer, read in code, not run, 2026-11-28 | holds |
| `PATCH /tenants/{t}/end-users/{id}` with an attribute `email` answers 400. | `routes/endusers.ts:433-438`; test `apps.test.ts` ("a tenant cannot set an attribute called email…") | writer, read in code, not run, 2026-11-28 | holds |
