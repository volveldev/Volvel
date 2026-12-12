# Decision 0030: an app's people keep their own settings

Status: **accepted**, 2026-12-12, by the owner. For 0.12.3 (#737), from #731.
Date: 2026-12-12.
Builds on: the preference routes of phase 15 (`member_preference`, `PREFERENCE_ROUTES`).

## Summary

Until 0.12.3 only a member kept settings: `member_preference`, behind `/me/preferences`, which a sign-in to an app may not call. An app's end user (`principal.type === "end_user"`) kept nothing. A table's reader now puts its columns in another order, and the owner decided that the order is kept per person (#731). This needs a store for everyone who reads an app.

1. **One person, one store.** An end user keeps their settings in `end_user_preference` (migration 0142): `(end_user_id, key)`, a JSON value, with the same limits as a member's: a key of at most 120 characters, a value of at most 4 KB, at most 200 settings. A member keeps theirs in `member_preference`, also when they read an app. So a member's order of a table is the same in the console's preview of an app and in the published app.
2. **The app's own routes.** `GET`, `PUT` and `DELETE /tenants/:t/session/preferences[/:key]` answer for whoever the app sees: an end user of the tenant, or a member. They sit beside `/tenants/:t/session`, which an app already calls. An end user of another tenant is told the tenant is not there. Someone who is not signed in keeps nothing on the instance; the page keeps their order in the browser.
3. **Only an app's keys.** These routes take the keys an app writes, `columns:<where>` (`APP_PREFERENCE_KEY`), and refuse the console's (`theme`, `panel`, …). `/me/preferences` takes `columns:` keys too, for the console's tables (#735).
4. **Not audited, as a member's are not.** The two write routes join `PREFERENCE_ROUTES`: a setting changes nothing anyone else can see or do.
5. **The instance's to keep.** A tenant export leaves `end_user_preference` out, as it leaves members' saved views out. Deleting an end user deletes their settings.

## Context

| Fact | Evidence |
| --- | --- |
| A member's store refuses an app's sign-in | `access.signedIn` refuses `end_user` and `appTenantId` (`kernel/http.ts`) |
| An end user is one tenant's | `end_user.tenant_id`; an app session's principal carries `tenantId` (`kernel/apps/sessions.ts`) |
| The order of a table is per person and survives a reload and another browser | the owner's decisions on #731, 2026-12-11 |

## Options considered

- **A column on `end_user`** (a JSON of every setting): one row to read, but a write of one table's order rewrites them all, and the limits per key are lost.
- **One table for both kinds of people**, keyed by the principal's type and id: no foreign key to cascade a deleted person, and a member's settings would split in two places.
- **Only this browser** (`localStorage`): it does not follow a person to another browser, which the owner asked for. It is kept for someone not signed in.

## Consequences

- Any later setting an app keeps for a person adds its key shape to `APP_PREFERENCE_KEY`, and nothing else.
- The routes are rate-limited as the other routes an app calls without a member's sign-in are (`guestLimit`).
