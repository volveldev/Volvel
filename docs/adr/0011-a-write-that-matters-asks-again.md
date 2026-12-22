# Decision 0011: a write that matters asks the caller's access again, under the tenant's access lock

Status: **accepted** by the owner, 2026-12-02. Built in #327 (#343).
Date: 2026-12-02. Amended 2026-12-22 (#346, #347): such a write also asks, last, whether its caller still stands: the key or session, and the account (section 6).
Supersedes: nothing. Generalises the re-check #324 made for the four routes behind `keepingAnAdmin`.

## Summary

A request is let in by `authorize` in the request hook (or in its handler), before its transaction starts. If someone takes the caller's access away while the request runs, the write still went through, as a person who no longer held the permission. #324 fixed this for removing a tenant's admins. This record says which writes are judged again, and how.

- A write is asked again when its caller was let in by a permission whose kind is **held again** (`HELD_AGAIN` in `apps/control-plane/src/kernel/access-lock.ts`): changes to access, credentials, what runs and where, and the settings of the instance, the tenant and its workspaces.
- Such a write takes the **access lock** of the place it acts in (a Postgres advisory lock per tenant, and one for the instance), then asks each of those permissions again, read in its own transaction. A **change to access takes the lock alone**; a write of credentials, settings or what runs takes it **shared**, and alone only when it does change access (3).
- **Every other write is not asked again**: rows, drafts, runs, flows, events, files and the like.
- The re-check is in the one write path, `mutate` (`kernel/audit.ts`), through the request's `Actor`, so a route cannot forget it. Every permission kind is in `HELD_AGAIN`, and a test fails when a kind is added without saying whether it is held again.

## Decision

1. **Which permissions are held again.**
   - **Alone (`exclusive`)**: what changes who may do what — `access`, `access_grant`, `binding`, `end_user`, `end_user_group`, `group`, `member`, `role`, `service_account`, `sso`.
   - **Shared**: credentials and settings — `approval`, `assistant_settings`, `connection`, `data_source`, `domain`, `export`, `instance`, `portal`, `secret`, `worker`, `workspace_production` — and what runs and where — `deployment`, `git`, `promotion`, `tenant`, `workspace`. These last take the lock alone only when the change does change access (3): the owner's decision of 2026-12-02, "exclusive only when needed".
   - **Not held again** (`null`): every other kind.
   - Only the `write` verb is held again. A read that let a request in is not asked again.

2. **How.** `RequestContext` keeps each permission of those kinds that `authorize` or `allowed` granted, with its place. `mutate` calls `actor.again(trx)` first: it takes the access lock of each place (tenants before the instance, so two writes never wait on each other), then runs `check()` again for each permission in the transaction. A refusal is `authorize`'s: 401, 404 when the caller has no place in the tenant, 403 otherwise. A permission granted through an operator's access grant, or one that counts an instance binding, also takes the instance's lock shared.

3. **Alone only when needed.** Where access changes, the code says so with `changingAccess(trx, place)`:
   - `putResource` and `deleteResource`, when a role or a binding defined in code is added, changed or removed: so a deploy, a promotion, a pull, a clone or an import takes the lock alone only when its resources bring that;
   - `deleteWorkspace`, when a binding is given in the workspace or on something in it, and `deleteTenant`;
   - `keepingAnAdmin` (every removal of a tenant's admin, SCIM's pushes and access changes from a release), `keepingAnOperator`, and a sign-in that takes someone out of a group the provider maps.

   Taking the lock alone part way through a transaction that shares it, or that already holds row locks, could wait on a write that waits on it. So in the write path `changingAccess` does not take it there: it stops the change (`AccessLockNeeded`), `mutate` rolls it back and runs it again, with that lock taken alone first, before anything else. A change that brings a role pays for the part it ran twice; one that does not, never does. Outside the write path (SCIM, which runs its own transaction), it is taken at once, first.

4. **Why not every write.** Measured on the dev Postgres (300 requests each, median):
   - a row insert takes 9.5 ms, a draft save 8.5 ms, a run start 7.7 ms, a secret write 6.5 ms, a deploy 14.0 ms;
   - asking one permission again in a transaction takes 0.87 ms (two statements), and with the shared lock 1.12 ms.

   For every write that would be 9–15% on the paths people use most, and two more round trips on a database across a network. It would not close the gap by itself: without a lock the access change can still commit while the write runs, and a lock every write takes makes every access change wait for every write in the tenant. And rows are not written through `mutate` at all; in a tenant whose tables are in a database of their own, the row write cannot be in the same transaction as the check. A row written, or a run started, in the same moment as the change is no different from one a moment before it. What matters is a write that keeps or widens power past the change.

5. **What it costs.** Measured the same way after the change: a secret write went from 6.5 to 8.3 ms and a deploy from 14.0 to 16.9 ms; a row insert (9.8 ms), a draft save (8.4 ms) and a run start (8.2 ms) were unchanged within noise. A change to access waits for the held writes in flight in its tenant, and they wait for it; a deploy, a clone or an import holds the lock shared for its whole transaction, and alone only when it brings roles or bindings. Writes that are not held never wait.

6. **The caller still stands** (amended 2026-12-22, #346 and #347). The permissions are the account's. The key or the session that says who is calling can end while those stay, and so can the account itself, disabled at the instance. So a write that asks its permissions again also asks this (`callerStands` in `kernel/principal.ts`).
   - **What is asked**, in one statement: the API key is not revoked and not past its end, or the console session is still there and not past its end; and the member, or the service account, behind it is not disabled. A refusal is what a new request would get: 401.
   - **Asked last, before the commit**, by `mutate`, through the actor's `ended`. The statement locks the account's row and the key's or session's (`for share`) until the commit. A revocation, a sign-out or a disabled account therefore either came first and is seen, or waits for the commit. Asked first, a sign-out would wait for a whole import, and so would the note of a key's last use, which each request with that key can write.
   - **Row locks, not the access lock.** The authentication library ends a session with a statement of its own, and a person revokes their own key with no permission at all. Neither takes the access lock, and a new one can forget to. Each has to change the row.
   - **The order of locks** is the access locks, what the change itself locks, the account's row, then the key's or session's row. What ends sign-ins locks the account's row first (`holdAccount`); a changed password did not, and now does.
   - **A change that ends its own caller** (a service account revokes the key it calls with, a person leaves their last tenant) finds at its end that its caller is gone. `mutate` rolls it back and runs it again with the caller asked first, and those rows locked `for update`. A caller that someone else ended is refused there. Otherwise the change goes through.
   - **Who it covers**: a member's key, a console session, a tenant's service account and an instance's. An end user, and a member signed in to apps only, make no such write: no kind an app gives is held again. A test holds that.
   - **Cost**: one more statement on a held write, 0.1 to 0.6 ms at the median on the dev Postgres (300 requests each with and without it, in turn, run twice): a secret written with a key went from 5.5 to 5.9 ms and from 6.2 to 6.6 ms. A write that is not held asks nothing more.

## Not covered

- **Work that already started and goes on after its request was answered.** A run, a flow run or a model run that was started goes on: starting one is not held. A clone was answered before it copies. It asks the permissions again when it starts to copy, and at its end whether the account is disabled, but not the key or session: signing out does not stop it.
