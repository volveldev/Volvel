# Fact-check record: console/how-to/data/row-rules.md

Lines are current at commit `be324f78` (branch phase-31-write-the-docs). Paths are under `apps/console/src` unless they start with `apps/control-plane` or `packages`. Written by the writer; "Checked by" is for the second agent.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Who sees rows modes: "Everyone with access sees every row", "Each person sees their own rows", "Rules decide"; list says "By N rules". | `screens/RowRules.tsx:34-42,112-118`; run | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| A first rule is "Everyone with access may read the row."; rule headings read as in `ruleText`. | `screens/RowRules.tsx:44-55,150-155`; run | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| Who options and May options (Read, Read and change); Column; Attribute; Add a rule; Remove; Save who sees rows. | `screens/RowRules.tsx:156-270` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| Column types: ID or text for a person or a group; also whole number for an attribute. | `screens/RowRules.tsx:80-82` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| Rules are saved with Save who sees rows, not as typed; one undo step once saved. | `screens/RowRules.tsx:56-61,266-270`; `screens/Data.tsx:3029-3043` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| A person sees a row when any rule lets them; change needs a rule that says all (write); every rule lets them read. | `apps/control-plane/src/kernel/data/apply.ts:681-705` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| A group is named by its ID in a uuid column or its key in a text column. | `packages/manifest/src/table.ts:66-67` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| At most 20 rules; attribute name `^[a-z][a-z0-9_]{0,62}$`. | `packages/manifest/src/table.ts:80`; `packages/manifest/src/kinds.ts:1542-1547` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| Owner: an owner column of ID or text; a row added with none goes to whoever added it; with rules, the first "is principal" rule that allows writing. | `screens/RowRules.tsx:125-140`; `apps/control-plane/src/kernel/data/rows.ts:1090-1105`; run (hint text) | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| A request from nobody matches no rule about a person. | `apps/control-plane/src/kernel/data/apply.ts:644-648,712-716` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| Enforced by the database from a signed claim; groups and attributes read at each request. | `apps/control-plane/src/kernel/data/apply.ts:625-740` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| `data_all:read` sees every row, `data_all:write` changes every row; `*:read` roles hold data_all:read. | `packages/manifest/src/permissions.ts:380-395`; `builtinRoles.ts:44-50` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| See it as: ComboboxField "See it as", searches end users by email on the server, hint lists groups; "See it as a group" lists groups of end users and of members; choosing one lets go of the other; first 20 rows; "Someone in this group would see N rows in all."; shown only when the policy is not open. | `screens/RowRules.tsx:282-438`; `screens/Data.tsx:3056-3068`; run (Jess 2 rows, George 1, riverside 2) | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| Messages: "The groups could not be read. Asking for access to read groups lets you check one here."; "This tenant has no end users yet."; "This person would see no rows." | `screens/RowRules.tsx:367,388,411` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| See it as needs `data_all:read` (the API's `as`/`asGroup`); end users need `end_user:read`, groups of end users `end_user_group:read`, groups of members `group:read`. | `apps/control-plane/src/routes/data.ts:672-679`; `apps/control-plane/src/routes/endusers.ts:212,548`; `apps/control-plane/src/routes/tenants.ts:889` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| No column masks in the console. | absence: no such control in `screens/RowRules.tsx` or `screens/Data.tsx` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| Undo takes back a saved change to who sees rows; unsaved rules are not undoable (taken from the brief) | `Data.tsx:3036-3040` (label "the change to who sees rows"), `kit/UndoRedo.tsx:26-45`; run 2026-11-23 on `chk-notes2`: Undo disabled ("Nothing to undo") while the rules were unsaved; after saving, Undo read "Undo the change to who sees rows", pressing it set the select back to "Everyone with access sees every row", Redo restored the two rules | second agent, 2026-11-23 | confirmed on the instance |
| "Save who sees rows" is the button that saves the rules; the table's list then says "By 2 rules" | `RowRules.tsx:255-270`; run 2026-11-23: list row read "chk-notes2 Console By 2 rules 3 5" | second agent, 2026-11-23 | confirmed on the instance. The line "Saved. It applies from the next request." did not stay on screen after saving in the Rules decide mode (the writer's finding stands); the page does not quote it |
| Seeded people: Jess Morgan (northside) sees the 2 northside rows; George Lewis (`client_id` C-1001) sees 1 row; the riverside group "would see 2 rows in all." | run 2026-11-23 | second agent, 2026-11-23 | holds |

Checked by: second agent, 2026-11-23. Code re-read; the steps run end to end on the instance (rules, save, undo and redo of the saved change, See it as for Jess Morgan, George Lewis and a group). Corrected: "the server" now "the instance". The two claims taken from the brief are confirmed (see below).

## Round four (2026-11-28): proof of an end user's email address (#31)

Lines are those of the working tree of branch `feat/end-user-email-proof`, before its commit. Paths are under `apps/control-plane/src`. Read in code, not run.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The built-in attribute `email` holds the address once proved and is missing before; a tenant's own attribute of that name is replaced; rules read it through the same function. | `kernel/endusers.ts:536-548` (`endUserAttributes`); `kernel/data/rows.ts:156-169` (`scopeFor`); test "a rule on the built-in email matches a proved address, and never one only typed (#31)" (`apps.test.ts` ("a rule on the built-in email matches a proved address…")) | writer, read in code, not run, 2026-11-28 | holds |
| `PATCH /tenants/{t}/end-users/{id}` with an attribute `email` answers 400. | `routes/endusers.ts:433-438`; test `apps.test.ts` ("a tenant cannot set an attribute called email…") | writer, read in code, not run, 2026-11-28 | holds |
