# Fact-check: administer/how-to/access/rule-rows-by-group-or-attribute

Commit: 5ebf1c80 plus the working tree, 2026-11-23. Written by the access writer.

Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Group values: id, key, name | `apps/control-plane/src/kernel/data/rows.ts:176-182` | writer, 2026-11-23; second agent, 2026-11-23 | holds as read |
| Rule options | `packages/docs/content/console/reference/screens/data/tables.md:185-195` | writer, 2026-11-23; second agent, 2026-11-23 | holds as read |
| Who sees rows: Rules decide, A group named in a column, People with a matching attribute, May, Save who sees rows, See it as | `apps/console/src/screens/` (table Definition); run | second agent, 2026-11-23 | holds; run with a table acc2_notes, a group and an end-user attribute |
| Fernhill example wording | table rule headings on screen | second agent, 2026-11-23 | corrected to the screen's rule headings |
| A group change takes effect at once | See it as after Take out, run | second agent, 2026-11-23 | confirmed on the instance |

## Round four (2026-11-28): proof of an end user's email address (#31)

Lines are those of the working tree of branch `feat/end-user-email-proof`, before its commit. Paths are under `apps/control-plane/src`. Read in code, not run.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The built-in attribute `email` holds the address once proved and is missing before; a tenant's own attribute of that name is replaced; rules read it through the same function. | `kernel/endusers.ts:536-548` (`endUserAttributes`); `kernel/data/rows.ts:156-169` (`scopeFor`); test "a rule on the built-in email matches a proved address, and never one only typed (#31)" (`apps.test.ts` ("a rule on the built-in email matches a proved address…")) | writer, read in code, not run, 2026-11-28 | holds |
| An end user's session and an app's `user` carry `emailProved`; `attributes.email` follows the proof. | `kernel/endusers.ts:504-536` (`endUserIdentity`); `routes/endusers.ts` (`Session`, `emailProved`); `packages/app/src/client.ts` (`Principal.emailProved`) | writer, read in code, not run, 2026-11-28 | holds |
| The API shows `emailProvedAt` (null while unproved) and `awaitingProof`; the console shows Proved, Not proved and Waiting for the link. | `routes/endusers.ts:69-110`; `apps/console/src/screens/EndUsers.tsx` (`StatePill` `email_proved`, `email_unproved`, `awaiting_proof`); `apps/console/src/kit/status.tsx` | writer, read in code, not run, 2026-11-28 | holds |
