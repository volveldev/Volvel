# Decision 0032: rows are kept to their workspace in the database

Status: **accepted**, 2026-12-17. For 0.14.0 (#899).
Date: 2026-12-17.
Prompted by: the hardening milestone for 0.14.0 ("v0.14.0: hardening").
Amends: decision 0003, section 5 (a signed claim): the claim also names a workspace and a tenant, and the guards gain a sixth.
Builds on: decisions 0003 (read-only SQL and the signed claim), 0012 §4 (a model's write), 0016 §2 (landed rows wait in a staging table).

## Summary

Rows are read and written as one data role for each database. The role owns nothing, so every table's row policy applies to it, and the policy reads who is asking from a signed claim (decision 0003, section 5). The routes and the query path decide which workspace a request is for.

The database keeps each workspace's rows to that workspace's requests too. The claim names the workspace and the tenant a request is for, and every policy the platform makes on a workspace table lets a request through only when the claim names the table's own workspace and tenant, beside what the table's own rules say. A claim that names another workspace, or none, reads no row and writes none.

## Context

| Fact | Where |
| --- | --- |
| One data role serves every workspace of a database | `packages/db/src/datastore.ts`, `setUp` |
| The claim holds `principal`, `all`, `groups`, `attrs`, `exp`, and for a model's write `build` | `kernel/data/rows.ts`, `signedClaim`; `kernel/data/model-run.ts`, `write` |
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

The claim itself is read and its signature checked once for a statement, as before (`(select vx.claim())` is an InitPlan). The comparison is part of the policy, and Postgres applies a policy to each row: it costs two comparisons of text for each row read, which is small. Its larger cost is on indexes. A row policy is a security barrier: a filter of the query runs before it only when its operator is marked leakproof. Equality and ranges on a column of the same type are, and keep their index. A `LIKE` on a `text_pattern_ops` index, an expression index (`lower(x)`, `date_trunc(…)`), a JSON containment on a GIN index, and a comparison between two types (a `date` column with a `timestamptz`, a `numeric` with a `bigint`) are not, and read every row instead. On 1,000,000 rows they went from under 5 ms to 186–391 ms. Tables with row rules or an owner already carried a policy that read the row, so this is new only for open tables and open derived tables. On Fernhill's data (the largest table about 2,800 rows) no screen, filter or model was measurably slower. Section 6 lists what would avoid the cost; none is built.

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

When an instance opens a database, `upgradePolicies` finds every table whose policies do not name the workspace (by the text Postgres keeps for `inWorkspace`), and makes them again with `setPolicy`. Changing a policy locks its table for a moment, and reads of the table wait for that, so each table is done in a transaction of its own, waiting at most 2 seconds for the lock (`lock_timeout`) and trying five times.

- **A time budget.** Opening the platform database waits at most 15 seconds for the upgrade before the instance answers requests; a dedicated database, opened for the request that first needs it, at most 3 seconds. A table still held after its tries, and every table not reached in the budget, is left for the next try.
- **The rest in the background.** While anything is left, the instance tries again each minute until nothing is. A deploy of a workspace also brings that workspace's tables up to date, in its own transaction.
- **One replica at a time.** The upgrade holds an advisory lock for the database. A replica that finds it held leaves the work to the one under way, and tries again in a minute.
- **Old functions of rules.** A rule's function (`rr_…`) made before the check is made again with its table's policy. One that no rule calls any more is dropped. One a table not yet upgraded still calls is kept from the data role until that table is done. When a database is opened, the data role is granted only the rule functions that check the workspace.
- **Tables the catalog does not know.** A `ws_` table with an old policy and no row in `data_table` is left with row-level security on and no policy, so it admits no rows.

The log says how many tables were done and how long it took. On Fernhill's data (44 tables) the upgrade took between 250 and 560 ms.

Policies are compiled by the control plane from each table's rules, so the change is made there and not by a SQL migration. A dedicated database, which takes no migrations, is upgraded the same way when it is opened.

### 5. The guards of decision 0003 (kept as numbered)

Decision 0003 named five guards that each hold without the others. This is a sixth: **each table's rows are its workspace's.** It holds for the row API, the query path and every other path on the data role, whatever a statement names.

### 6. Open: the cost to indexes

Not decided here, for the owner. Ways to keep an open table's indexes as they were:

1. **A data role for each workspace.** Each is granted only its own schema, so an open table's policy for it can be `using (true)` again, which Postgres removes from the plan. The platform switches to it for each request. A switch made with `SET ROLE` is a statement any SQL on the connection could also run, so the role for each workspace would sign in on its own, with a pool of its own: many pools, or connections opened for each request.
2. **Accept the cost, and say it.** Filters that keep their index are listed in the docs, and a table that needs another is given row rules or a column of the right type.
3. **Leakproof functions for the common filters.** A function marked `LEAKPROOF` needs a superuser to make, and is only as safe as its code: not a choice for a managed database the operator does not own.

## Consequences

- A request that does not say which workspace it is for reads nothing. A new path on the data role must call `withData` with its workspace; `claims.test.ts` holds the places that set the claim to the known few.
- A policy now names its workspace and tenant by ID. An import makes its tables' policies again, so they name the workspace imported into.
- A table that was in use at the first start keeps its earlier policy until the background retry or the workspace's next deploy reaches it, at most about a minute after it is let go.
- A filter that Postgres cannot run before a policy does not use its index on an open table (section 2). This is new for open tables.

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| A data role for each workspace, granted only its own schema | Thousands of roles, a pool of connections for each, and a grant to change for each workspace made or deleted. Open again in section 6, for the cost to indexes |
| Check the claim's tenant only | Two workspaces of one tenant (dev and production) would still share their rows in the database |
| Check the workspace only | A workspace's ID is unique, so this is enough today. The tenant costs one more comparison and keeps the rule plain if an ID is ever reused by a restore |
| Rewrite the policies in a SQL migration | Policies are compiled from each table's rules by the control plane, and a dedicated database takes no migrations |
| Upgrade every table in one transaction | It would hold a lock on every table until the last is done, and every read would wait |
