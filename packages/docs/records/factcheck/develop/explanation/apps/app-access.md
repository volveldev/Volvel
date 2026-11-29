# Fact-check record: develop/explanation/apps/app-access.md

Lines are current at commit `14f7d5b9` (branch phase-31-write-the-docs). Paths are under `apps/console/src` or `apps/control-plane/src` or `packages` as written. Written by the writer; "Checked by" is for the second agent.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Open needs app:read at the app; signed-out redirected to sign-in; signed-in without gets "Not for this account" with the quoted text. | `front.ts:957-975` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| portal_reader, portal_user permissions. | migrations 0027, 0018 | writer, read in code, not run; second agent, 2026-11-23 | holds |
| App-facing kinds list and ceiling; anonymous gives nothing outside; operator grants not counted. | `packages/manifest/src/permissions.ts` (appFacing); `kernel/authorize.ts:134-138,172,192` | writer, read in code, not run; second agent, 2026-11-23 | holds |
| Bindings per resource; Share sheet binds tables only. | `Apps.tsx:310-326` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds as run |
| Session cookie name, HttpOnly, Lax, Secure over HTTPS, 30 days end user, 12 hours member. | `kernel/apps/sessions.ts:8-45` | writer, read in code, not run; second agent, 2026-11-23 | holds |
| Hand-off: one use, 60 s, host-bound, member's own sign-in, API key refused. | `sessions.ts:163-179`; `routes/apps.ts:1084-1140` | writer, read in code, not run; second agent, 2026-11-23 | holds |
| A console session is 7 days. | D51 | writer, read in code, not run; second agent, 2026-11-23 | not re-read; second agent to check |
| A run's starter may read it. | inventory APP-01 | writer, read in code, not run; second agent, 2026-11-23 | not re-read; second agent to check |
| ctx.run.startedBy and .as(id). | `packages/sdk/src/context.ts:19-25` | writer, read in code, not run; second agent, 2026-11-23 | holds |
| Guest 403 on start; guest 401 on the stream; guest limits. | `kernel/errors.ts:43`; `routes/stream.ts:53`; `front.ts:179-181`; `http.ts:83-90` | writer, read in code, not run; second agent, 2026-11-23 | holds |
| Policy kinds open, owner, rules. | `Apps.tsx:50-54` | writer, run on the instance 2026-11-23; second agent, 2026-11-23 | holds |

## Second check, 2026-11-23 (Checked by: second agent, 2026-11-23)

All claims read against code and, where a screen or call shows them, run.
- Three questions, "Not for this account" text: `kernel/apps/front.ts:1593`; run.
- Hand-off 60 s, once, bound to the address, member only, API key refused: `kernel/apps/sessions.ts:163-200`, `routes/apps.ts:1120`. Member app session 12 h, end user 30 days: `sessions.ts:8-12`. Console session 7 days: `config.ts:125`.
- Cookie `vx_app_<tenant id>`, HttpOnly, SameSite=Lax, Secure over HTTPS: `sessions.ts:16,35-47`. `cross_site` 403: `kernel/principal.ts:92`.
- portal_reader and portal_user permissions: migrations (record of the Apps page).
- App-only ceiling kinds script, run, flow_run, table, data, data_all, file, app, theme: `packages/manifest/src/permissions.ts` (the entries marked `appFacing`) and `kernel/authorize.ts:134-138`. An operator's grant is not membership: `authorize.ts:140-190`.
- Guests: 403 "Sign in to start ..." run (anonymous binding at flow and script); limits 600, 1,200, 120: `kernel/apps/front.ts:179-181`, `kernel/http.ts:86-91`.
- `decide_in_console`: `kernel/pages/approvals.ts:531`.
- Run stream limits and `startedBy`/`.as()`: read in code, not run.
- Round three (2026-11-26), "An end user's email address is not proved by signing up": sign-up signs in at once with no check of the address, mail or not (`routes/endusers.ts:1013-1055`, `kernel/apps/front.ts:379-411`, `kernel/endusers.ts:40-75`); the principal's `email` is the stored address (`kernel/apps/sessions.ts:122-134`); an invited account has no password until its link is used (`routes/endusers.ts:264-310`); a reset or invitation link deletes the account's app sessions (`kernel/endusers.ts:205-262`); a provider of end users refuses an email it says is not verified (`kernel/sso/people.ts:89`). Read in code, not run.
- Members' workspace bindings absent from Open to: `routes/apps.ts:371-390` (only anonymous, end_users, end_user and end_user_group).

## Decision 0008 (apps isolation), 2026-11-28

The page was changed for decision 0008 (`docs/adr/0008-apps-written-as-code-are-sandboxed.md`). Lines are those of the working tree of branch `feat/apps-isolation`, before its commit. Read in code, not run.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A code app's page gets a `vxa_` token, 10 minutes, in its context; null when nobody is signed in; renewed at `GET /api/v1/app-token`. | `kernel/apps/tokens.ts:18-20,57-72,179`; `routes/apps.ts:1216`; `kernel/apps/front.ts:1160`; `packages/app/src/client.ts:29-33,102-128` | writer, read in code, not run, 2026-11-28 | holds |
| The token is worth nothing once its sign-in ends or the person is disabled; a member's token is app-only at every address. | `kernel/apps/tokens.ts:128-178`; `routes/apps.ts:1197` (`appTenantId`) | writer, read in code, not run, 2026-11-28 | holds |
| `signOut()` ends the sign-in the token stands on. | `packages/app/src/client.ts:614-616` | writer, read in code, not run, 2026-11-28 | holds |
| No `decide_in_console` 403; approvals are decided in an App Builder app at every address; a code app cannot decide one. | `kernel/pages/approvals.ts` (`approvalStanding`, line 157); `kernel/principal.ts` | writer, read in code, not run, 2026-11-28 | holds |
| A code app keeps nothing in the browser and cannot sign in by calling the API. | `packages/manifest/src/app-policy.ts`; `packages/app/src/client.ts` | writer, read in code, not run, 2026-11-28 | holds |

## Round four (2026-11-28): proof of an end user's email address (#31)

Lines are those of the working tree of branch `feat/end-user-email-proof`, before its commit. Paths are under `apps/control-plane/src`. Read in code, not run.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Where mail is sent, sign-up makes the account with `awaiting_proof`, mails a link and signs nobody in; the API answers 202 with `awaitingProof`, `email`, `sent`. | `routes/endusers.ts:1066-1130` (`proving = kernel.mail.configured`, 202 at `:1128`); `kernel/apps/front.ts:452-480`; `kernel/endusers.ts:276-297` (`sendProofLink`) | writer, read in code, not run, 2026-11-28 | holds |
| The sign-up link is good for 48 hours and works once; its subject and mail are sent only where mail is set up. | `kernel/endusers.ts:13` (`PROVE_HOURS`), `:232-250` (`proveWithToken`, `used_at` set), `:276-297` | writer, read in code, not run, 2026-11-28 | holds |
| The link opens a page with **Finish and sign in**; only its POST uses the token. | `kernel/apps/front.ts:504-529` (GET shows `provePage`, POST calls `proveWithToken`); `kernel/apps/pages.ts:228-244` | writer, read in code, not run, 2026-11-28 | holds |
| Sign-in with the right password is refused, 403 `email_unproved`, and mails a new link that ends the older one; the portal says "Your email address is not proved yet. A new link has gone to …"; a wrong password says only that the email or password is wrong. | `routes/endusers.ts:1001-1017`; `kernel/endusers.ts:299-308` (`refuseUnproved`), `:118-135` (`createPasswordToken` ends older tokens); `kernel/apps/front.ts:416-433`; `packages/manifest/src/errors.ts:232` | writer, read in code, not run, 2026-11-28 | holds |
| Where the instance sends no mail, sign-up signs the person in at once and the address stays unproved. | `routes/endusers.ts:1096-1141`; test "where the instance sends no mail, sign-up signs the person in, and the address is unproved" (`apps.test.ts` ("where the instance sends no mail, sign-up signs the person in…")) | writer, read in code, not run, 2026-11-28 | holds |
| A mailed invitation or reset link proves the address; a link a member of staff copied out of the console does not (`mailed` is set only when the link was emailed). Once proved, an address stays proved. | `routes/endusers.ts:201` (`noteMailed` after a send); `kernel/endusers.ts:198-201`, `:208-215`, `:217-229` (`coalesce`, first proof kept), `:396` | writer, read in code, not run, 2026-11-28 | holds |
| An identity provider proves the address when its domain is proved for the provider, the provider says the email is verified, or, for SAML, the tenant has `trustEmail`. | `kernel/sso/people.ts:250-258`; test with `trustEmail` in `sso.test.ts` ("a signed assertion makes the person…") | writer, read in code, not run, 2026-11-28 | holds |
| A SCIM push proves the address on the same terms (proved domain, or `trustEmail`). | `kernel/sso/scim.ts:771-772` | writer, read in code, not run, 2026-11-28 | holds |
| The built-in attribute `email` holds the address once proved and is missing before; a tenant's own attribute of that name is replaced; rules read it through the same function. | `kernel/endusers.ts:536-548` (`endUserAttributes`); `kernel/data/rows.ts:156-169` (`scopeFor`); test "a rule on the built-in email matches a proved address, and never one only typed (#31)" (`apps.test.ts` ("a rule on the built-in email matches a proved address…")) | writer, read in code, not run, 2026-11-28 | holds |
| `PATCH /tenants/{t}/end-users/{id}` with an attribute `email` answers 400. | `routes/endusers.ts:433-438`; test `apps.test.ts` ("a tenant cannot set an attribute called email…") | writer, read in code, not run, 2026-11-28 | holds |
| An end user's session and an app's `user` carry `emailProved`; `attributes.email` follows the proof. | `kernel/endusers.ts:504-536` (`endUserIdentity`); `routes/endusers.ts` (`Session`, `emailProved`); `packages/app/src/client.ts` (`Principal.emailProved`) | writer, read in code, not run, 2026-11-28 | holds |
| Accounts made before are unproved until one of the above happens. | `end_user.email_proved_at` is null by default (`kernel/endusers.ts:74-77`, migration `0109_end_user_email_proof.sql`) | writer, read in code, not run, 2026-11-28 | holds |

The flow with mail is run by `apps.test.ts` ("sign-up is off until the tenant turns it on").
