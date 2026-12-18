# Decision 0032: rows are kept to their workspace in the database

Status: **accepted**, 2026-12-17. For 0.14.0 (#899).
Date: 2026-12-17.
Prompted by: the hardening milestone for 0.14.0 ("v0.14.0: hardening").
Amends: decision 0003, section 5 (a signed claim): the claim also names a workspace and a tenant, and the guards gain a sixth.
Builds on: decisions 0003 (read-only SQL and the signed claim), 0012 §4 (a model's write), 0016 §2 (landed rows wait in a staging table).

## Summary

Rows are read and written as one data role for each database. The role owns nothing, so every table's row policy applies to it, and the policy reads who is asking from a signed claim (decision 0003, section 5). Until now the claim said who is asking and not where. The data role may use every workspace's schema in its database, and a table with no row rules had a policy that let every row through. Which workspace a request reached was decided above the database, by the routes and the query path.

Now the database keeps each workspace's rows to that workspace's requests too. The claim names the workspace and the tenant a request is for, and every policy the platform makes on a workspace table lets a request through only when the claim names the table's own workspace and tenant, beside what the table's own rules say. A claim that names another workspace, or none, reads no row and writes none.

## Context

| Fact | Where |
| --- | --- |
| The data role may select, insert, update and delete on every table of every `ws_<workspace>` schema of its database | `packages/db/src/datastore.ts`, `setUp` |
| A table with no row rules ("open") had the policy `using (true) with check (true)` | `apps/control-plane/src/kernel/data/apply.ts`, `setPolicy` |
| The claim held `principal`, `all`, `groups`, `attrs`, `exp`, and for a model's write `build` | `kernel/data/rows.ts`, `signedClaim`; `kernel/data/model-run.ts`, `write` |
| A schema's name is its workspace's ID: `ws_` and the ID without its dashes | `kernel/data/apply.ts`, `workspaceSchema` |
| A workspace's ID is a UUID, and a workspace stays in the tenant that created it | `workspace` table |
| Several tenants may share one database: the platform's, or a dedicated one named by more than one tenant | `kernel/data/stores.ts` |

## Decision

### 1. The claim names its workspace and tenant

`withData` takes the workspace and the tenant a request is for (`DataPlace`), as an argument the type checker makes every caller give, and signs both into the claim as `workspace` and `tenant`. A page's action may act as another person in the same transaction (`actAs`); it keeps the workspace. The check of a model's rules as a person (`check-as.ts`) signs the same, and a model's write signs its run's workspace and tenant beside `build`.

### 2. Every policy checks them

Each policy `setPolicy` makes is the table's own clause and, in front of it, `inWorkspace`:

```sql
((select vx.claim()) ->> 'workspace') = '<the table's workspace>'
  and ((select vx.claim()) ->> 'tenant') = '<its tenant>'
```

The IDs are written into the policy as text, checked to be UUIDs first, from the table's row in the catalog (`data_table`). This holds for each shape a table has:

- an open table: `using (inWorkspace) with check (inWorkspace)`;
- a table whose rows have an owner, and one with row rules: `inWorkspace and (what the rules say)`, for each of the policies;
- a derived table: its read is `inWorkspace and (its rules)`, its write `inWorkspace and build = <the table>`;
- a rule that follows a reference calls a function that reads the other table (`rr_…`): the function returns no row for a claim of another workspace either;
- a staging table of landed rows (`vx_landing`): read only under a claim for its run's workspace and its table's build;
- `data_model_write`, which a model's write adds a line to: the data role may add a line only for the table its claim was signed to build. It has no workspace of its own; the build names one table.

The claim is read once for a statement, as before: the check costs two comparisons of text for each statement, not for each row.

### 3. What spans workspaces runs as the platform

Some work reads or writes more than one workspace: a clone with its data, a tenant's export and import, a promotion, retention, a teardown, and the upgrade in section 4. Each runs on the owner connection, as the role that owns the tables, which no row policy filters. None of it runs on the data role, so none of it is changed by this decision:

| Work | How it reaches the rows |
| --- | --- |
| Clone with data (`kernel/tenancy/clone.ts`, `copyRows`) | `kernel.data.within`, the owner connection, in the clone's transaction |
| Export (`kernel/tenancy/export.ts`) | a snapshot on the store's owner connection |
| Import (`kernel/tenancy/import.ts`) | the owner connection; it makes each table's policies with `setPolicy`, so they name the workspace imported into |
| Promotion | copies resources, not rows; the tables it changes are deployed as any deploy is |
| Retention (`kernel/retention.ts`) | the platform's own tables, on the platform connection |
| Upgrade (`upgradePolicies`) | the owner connection |

### 4. Upgrade: one table at a time

When an instance opens a database, `upgradePolicies` finds every table whose policies do not name the workspace (by the text Postgres keeps for `inWorkspace`), and makes them again with `setPolicy`. Changing a policy locks its table for a moment, and reads of the table wait for that, so each table is done in a transaction of its own, waiting at most 2 seconds for the lock (`lock_timeout`). A table still held after five tries, about 30 seconds in all, is left as it was, a warning names it in the log, and it is done the next time the database is opened. The log says how many tables were done and how long it took.

Policies are compiled by the control plane from each table's rules, so the change is made there and not by a SQL migration. A dedicated database, which takes no migrations, is upgraded the same way when it is opened.

### 5. The guards of decision 0003

Decision 0003 named five guards that each hold without the others. This is a sixth: **each table's rows are its workspace's.** It holds for the row API, the query path and every other path on the data role, whatever a statement names.

## Consequences

- A request that does not say which workspace it is for reads nothing. A new path on the data role must call `withData` with its workspace; `claims.test.ts` holds the places that set the claim to the known few.
- A policy now names its workspace and tenant by ID. An import makes its tables' policies again, so they name the workspace imported into.
- A table that was busy at the first start keeps its earlier policy until the next start. The log names it.

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| A data role for each workspace, granted only its own schema | Thousands of roles, a pool of connections for each, and a grant to change for each workspace made or deleted |
| Check the claim's tenant only | Two workspaces of one tenant (dev and production) would still share their rows in the database |
| Check the workspace only | A workspace's ID is unique, so this is enough today. The tenant costs one more comparison and keeps the rule plain if an ID is ever reused by a restore |
| Rewrite the policies in a SQL migration | Policies are compiled from each table's rules by the control plane, and a dedicated database takes no migrations |
| Upgrade every table in one transaction | It would hold a lock on every table until the last is done, and every read would wait |
