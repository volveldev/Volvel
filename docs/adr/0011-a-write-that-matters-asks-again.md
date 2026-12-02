# Decision 0011: a write that matters asks the caller's access again, under the tenant's access lock

Status: **proposed**, for the owner to accept. Built in #327.
Date: 2026-12-02.
Supersedes: nothing. Generalises the re-check #324 made for the four routes behind `keepingAnAdmin`.

## Summary

A request is let in by `authorize` in the request hook (or in its handler), before its transaction starts. If someone takes the caller's access away while the request runs, the write still went through, as a person who no longer held the permission. #324 fixed this for removing a tenant's admins. This record says which writes are judged again, and how.

- A write is asked again when its caller was let in by a permission whose kind is **held again** (`HELD_AGAIN` in `apps/control-plane/src/kernel/access-lock.ts`): changes to access, credentials, what runs and where, and the settings of the instance, the tenant and its workspaces.
- Such a write takes the **access lock** of the place it acts in (a Postgres advisory lock per tenant, and one for the instance), then asks each of those permissions again, read in its own transaction. A **change to access takes the lock alone**; a write of credentials or settings takes it **shared**.
- **Every other write is not asked again**: rows, drafts, runs, flows, events, files and the like.
- The re-check is in the one write path, `mutate` (`kernel/audit.ts`), through the request's `Actor`, so a route cannot forget it. Every permission kind is in `HELD_AGAIN`, and a test fails when a kind is added without saying whether it is held again.

## Decision

1. **Which permissions are held again.**
   - **Alone (`exclusive`)**: what changes who may do what — `access`, `access_grant`, `binding`, `end_user`, `end_user_group`, `group`, `member`, `role`, `service_account`, `sso` — and what can bring roles and bindings defined in code with it — `deployment`, `git`, `promotion`, `tenant` (import), `workspace` (clone).
   - **Shared**: credentials and settings that change no one's access — `approval`, `assistant_settings`, `connection`, `data_source`, `domain`, `export`, `instance`, `portal`, `secret`, `worker`, `workspace_production`.
   - **Not held again** (`null`): every other kind.
   - Only the `write` verb is held again. A read that let a request in is not asked again.

2. **How.** `RequestContext` keeps each permission of those kinds that `authorize` or `allowed` granted, with its place. `mutate` calls `actor.again(trx)` first: it takes the access lock of each place (tenants before the instance, so two writes never wait on each other), then runs `check()` again for each permission in the transaction. A refusal is `authorize`'s: 401, 404 when the caller has no place in the tenant, 403 otherwise. A permission granted through an operator's access grant, or one that counts an instance binding, also takes the instance's lock shared.

3. **Who takes the lock alone without a request.** `keepingAnAdmin` (every removal of a tenant's admin, SCIM's pushes and access changes from a release), `keepingAnOperator`, and a sign-in that takes someone out of a group the provider maps.

4. **Why not every write.** Measured on the dev Postgres (300 requests each, median):
   - a row insert takes 9.5 ms, a draft save 8.5 ms, a run start 7.7 ms, a secret write 6.5 ms, a deploy 14.0 ms;
   - asking one permission again in a transaction takes 0.87 ms (two statements), and with the shared lock 1.12 ms.

   For every write that would be 9–15% on the paths people use most, and two more round trips on a database across a network. It would not close the gap by itself: without a lock the access change can still commit while the write runs, and a lock every write takes makes every access change wait for every write in the tenant. And rows are not written through `mutate` at all; in a tenant whose tables are in a database of their own, the row write cannot be in the same transaction as the check. A row written, or a run started, in the same moment as the change is no different from one a moment before it. What matters is a write that keeps or widens power past the change.

5. **What it costs.** Measured the same way after the change: a secret write went from 6.5 to 8.3 ms and a deploy from 14.0 to 16.9 ms; a row insert (9.8 ms), a draft save (8.4 ms) and a run start (8.2 ms) were unchanged within noise. A change to access waits for the held writes in flight in its tenant, and they wait for it; a deploy, a clone or an import holds the lock for its whole transaction. Writes that are not held never wait.

## Not covered

- An API key or a session ended while a request runs is not looked at again: the re-check is of bindings, membership, suspension and grants (`check()`), not of the credential that resolved the caller.
- A member disabled at the instance is not looked at again by `check()` for a tenant's bindings; their sessions end at once.
