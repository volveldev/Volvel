# Fact-check: administer/reference/screens/end-users

Commit: 5ebf1c80 plus the working tree, 2026-11-23. Written by the access writer.

Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Columns, status rule, search, 50 per page | `apps/console/src/screens/EndUsers.tsx:100-400` | writer, 2026-11-23; second agent, 2026-11-23 | holds as read |
| Links: invite 7 days, reset 2 hours | `apps/control-plane/src/kernel/endusers.ts:10-11` | writer, 2026-11-23; second agent, 2026-11-23 | holds as read |
| Attributes: name pattern, 500 | `apps/control-plane/src/routes/endusers.ts:311-312` | writer, 2026-11-23; second agent, 2026-11-23 | holds as read |
| Group dialogs | `apps/console/src/screens/Groups.tsx:385-684` | writer, 2026-11-23; second agent, 2026-11-23 | holds as read |
| Sign-up switch label | `apps/console/src/screens/Branding.tsx:557` | writer, 2026-11-23; second agent, 2026-11-23 | holds as read |
| Invite, inspector buttons, Attributes, Groups tab, link dialogs, statuses | `apps/console/src/screens/EndUsers.tsx`, `Groups.tsx` | second agent, 2026-11-23 | holds; driven in the browser (Rename, Delete not run) |
| Attribute name refused at the field | run | second agent, 2026-11-23 | partly: only a repeated name is refused at the field; a bad name is refused after Save in a notice. fault fixed (fc): a bad attribute name is now refused at the field with "<name> cannot be a name. Use lowercase letters, digits and underscores, ..." and Save sends nothing, confirmed in the code (Groups.tsx AttributesDialog); the page now says so |

## Round four (2026-11-28): proof of an end user's email address (#31)

Lines are those of the working tree of branch `feat/end-user-email-proof`, before its commit. Paths are under `apps/control-plane/src`. Read in code, not run.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The API shows `emailProvedAt` (null while unproved) and `awaitingProof`; the console shows Proved, Not proved and Waiting for the link. | `routes/endusers.ts:69-110`; `apps/console/src/screens/EndUsers.tsx` (`StatePill` `email_proved`, `email_unproved`, `awaiting_proof`); `apps/console/src/kit/status.tsx` | writer, read in code, not run, 2026-11-28 | holds |
| Where mail is sent, sign-up makes the account with `awaiting_proof`, mails a link and signs nobody in; the API answers 202 with `awaitingProof`, `email`, `sent`. | `routes/endusers.ts:1066-1130` (`proving = kernel.mail.configured`, 202 at `:1128`); `kernel/apps/front.ts:452-480`; `kernel/endusers.ts:276-297` (`sendProofLink`) | writer, read in code, not run, 2026-11-28 | holds |
| Sign-in with the right password is refused, 403 `email_unproved`, and mails a new link that ends the older one; the portal says "Your email address is not proved yet. A new link has gone to …"; a wrong password says only that the email or password is wrong. | `routes/endusers.ts:1001-1017`; `kernel/endusers.ts:299-308` (`refuseUnproved`), `:118-135` (`createPasswordToken` ends older tokens); `kernel/apps/front.ts:416-433`; `packages/manifest/src/errors.ts:232` | writer, read in code, not run, 2026-11-28 | holds |
