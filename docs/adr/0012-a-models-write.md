# Decision 0012: a model's write is built by the platform from a checked SELECT

Status: **accepted**, 2026-12-03. The owner accepts it.
Date: 2026-12-03.
Prompted by: #395, part of 0.10.0 (#412). Decision 0013 (#396) covers the derived table the write goes to. This record covers the write.
Amends: decision 0003, "Limits" and "Views" (see section 7).

## Summary

A model is one SELECT and a write mode. Decision 0003 lets a tenant's SELECT run, read only, and keeps every write behind the row API. A model needs the result of its SELECT written into its derived table. This record lets that happen without letting a tenant write SQL that writes:

1. **The tenant writes only the SELECT.** It goes through the same parse, walk and rebuild as a query (`packages/sql/src/parse.ts`, first written at `kernel/data/query/parse.ts`), on every run, not only at deploy.
2. **The platform writes the rest**: the `INSERT`, the `DELETE` of a replace, the `ON CONFLICT` of a merge, the ID and the timestamps. No text a tenant typed is spliced into that part.
3. **It runs as the data role**, under a claim the platform signs, which says "every row" for reading and names the one table it may write. A derived table's write rules let in only that claim, so the database refuses anyone else, not only the route.
4. **It runs on a pool of its own**, with its own timeout and a cap on the rows written, so a long run never holds a connection that a row request or a query needs.
5. **It reads the input tables directly, not through the query views,** so a run never stops the views being rebuilt.
6. **A run that changed the table sends one event for the table**, never one for each row.

## Context

| Fact | Evidence |
| --- | --- |
| A tenant's SQL is parsed, walked and rebuilt; `set_config`, `pg_sleep`, a schema-qualified name and a data-changing CTE are refused | `kernel/data/query/parse.ts:299-355`, `query/allowed.ts` |
| Who is asking is a claim signed with a key the data role cannot read; policies read it through `vx.claim()` | `packages/db/src/datastore.ts:86-132`, `kernel/data/rows.ts:212-253`, `kernel/data/apply.ts:641-648` |
| A claim with `all: true` passes every table's rules, for reading and for writing | `apply.ts:875` (`everything`) |
| A script with no `.as()` acts as the workspace with `all: true` | `routes/worker.ts:1090-1093` |
| The data role may select, insert, update and delete on every table of the schema. It may not truncate | `datastore.ts:119`, `apply.ts:257` |
| A table's `id` has no default: the platform makes a UUIDv7 in Node. `created_at` and `updated_at` default to `now()` | `apply.ts:245-252`, `rows.ts:1242`, `packages/db/src/id.ts` |
| Postgres 16 is the oldest supported. `uuidv7()` came in 18 | `docs/self-hosting.md:12` |
| Queries and rows share one pool per database (`DATA_POOL_SIZE`, 10) and one tenant gate (a third of it, at least 2) | `kernel/data/rows.ts:251`, `kernel/data/stores.ts:100-110`, `config-vars.ts:70-89` |
| Rows and queries each stop a statement after 15 s | `config.ts:369-370` |
| The query views are rebuilt when a query finds the catalog changed, by dropping the schema with `CASCADE` | `query/run.ts:156`, `query/views.ts:59-79` |
| A row change is announced once for each row ID, and anything that is not an insert, update or delete of a row is dropped | `routes/data.ts:211-237` |

### What was tried

On the dev Postgres (18), in a database of its own, with the platform's layout copied: the `vx` schema and `vx.claim()` exactly as `datastore.ts` makes them, a login role standing for the data role, two input tables (400,000 orders with an owner rule, 200 customers) and two derived tables, `security_invoker` views in `q_<ws>`, and a model's SELECT checked and rebuilt by `parse.ts` itself. Each write ran as `withData` does: one transaction on the data role, `app.claim` signed, `statement_timeout` and `TimeZone` set.

- **The rebuilt SELECT.** Parse, walk and rebuild took 14 ms for the first model, under 1 ms after. `set_config(...)`, `pg_sleep(...)`, `ws_w.t_orders` and `with x as (delete …) select …` were each refused with the query's own words.
- **Replace** (delete, then insert, one transaction): 400,000 rows deleted and 400,000 inserted in 1.65 to 1.74 s. A reader polling `count(*)` through the view every 100 ms, as a person, saw 400,000 in every one of its 20 reads during each of three runs: never 0, never 800,000. Its read time did not change (median 17 to 23 ms, worst 34 ms).
- **Replace by truncate** (as the owner role, since the data role is refused `TRUNCATE`): the reader that arrived during the write waited 1,333 ms, the whole write.
- **What a replace leaves behind.** After three replaces of 400,000 rows the table held 1,200,000 dead rows and had grown from 56 MB to 221 MB, until vacuum. A truncate left none.
- **Merge** (`INSERT … SELECT … ON CONFLICT (key) DO UPDATE … WHERE … IS DISTINCT FROM …`): after one day of inputs changed, 1 row was written; run again with nothing changed, 0. The row kept its `id`, and its `updated_at` moved. `RETURNING (xmax = 0)` told inserted from updated (1 and 3 in a run that did both).
- **A key the SELECT repeats** failed the merge with `21000` ("cannot affect row a second time"), which names no key. `SELECT key, count(*) … HAVING count(*) > 1` over the same rebuilt SELECT, in the same transaction, named them.
- **A column the table lacks** failed with `42703` ("column vx_m.total does not exist"); **a value that will not fit** with `22P02`. A null in a not-null key column with `23502`.
- **IDs.** An expression of built-in functions (`gen_random_uuid`, `overlay`, `int8send`, `clock_timestamp`, `set_bit`) made UUIDv7s (version digit `7`) on Postgres 16 terms.
- **Who may write.** With the derived table's write rules set to "the claim's `build` is this table": a claim of `{all: true}` (a script), of a person with `all`, and of another model's run were each refused an insert (`42501`), and their deletes touched 0 rows. A claim with `build` set, but not signed, was refused by `vx.claim()` (`28000`). The run's claim read all 400,000 orders where a person's read 200,000.
- **A timeout.** A replace stopped by its statement timeout (`57014`) left the 3,499 rows it started with.
- **The views.** A run that read an input through its view held that view until it committed. A rebuild of the view as `views.ts` does it waited for the whole run (3.2 s), and a person's query that came after the rebuild waited 3.1 s behind it. The same run reading the table through an inline subselect let the view be dropped and made again in 8 ms, and the table's row rules still applied (a person's claim saw 200,000 of 400,000). A deploy altering an input table still waited for the run (stopped by a 1 s `lock_timeout`).

## Decision

### 1. The tenant writes the SELECT, and it is checked every time

A model's `sql:` is one SELECT, checked by `checkQuery` with the same list of functions and types as a query (`packages/sql/src/allowed.ts`, first written at `query/allowed.ts`). It is checked when the model is deployed (#398) and again at the start of every run, because the list belongs to the platform release and a run must never run what the release in place would refuse. Parsing is a millisecond.

The list is the same list, not a second one for models. It already has `date_trunc`, `date_bin`, `generate_series` and the aggregates a model needs. A function is added by a change to the platform, for queries and models at once. A name is never taken off the list without a note in the release, since a model that calls it then fails its next run with the refusal.

### 2. How the SELECT reads its inputs

For a model, the walk rewrites each input table to a subselect over the table itself, in place of its view: `orders o` becomes `(select id, created_at, updated_at, c_amount as amount, … from ws_<ws>.t_orders) as o`, with the live columns under the names they have now, as the view has them. This is a second mode of `parse.ts`'s `relation()`, given the catalog the views are made from. The row rules apply as they do through a `security_invoker` view, because the data role reads the table.

A run then holds no lock on the query views, and a rebuild of them never waits for a model. A deploy that changes an input table still waits for a run that reads it; that is the table's own lock, and the deploy says so (section 6).

### 3. The statement, by write mode

The platform builds the statement from the derived table's catalog row. The checked SELECT is the only part that came from the tenant, and it is wrapped as a subselect `vx_m`. Each column is taken from it by name and cast to the column's type, so a missing column or a value that will not fit is Postgres's error, named.

```sql
-- append
insert into ws_<ws>.<table> (id, <c1>, <c2>, …)
select vx.uuid7(), vx_m."<name1>"::<type1>, vx_m."<name2>"::<type2>, …
from (<checked select>) as vx_m;

-- replace: the same insert, after
delete from ws_<ws>.<table>;

-- merge
insert … (as append)
on conflict (<key columns>) do update
  set <c> = excluded.<c>, …, updated_at = now()
  where (<table>.<c>, …) is distinct from (excluded.<c>, …)
returning (xmax = 0) as vx_new;
```

- **`id`** is made by `vx.uuid7()`, a function the platform creates beside `vx.claim()` (built-in functions only, so Postgres 16 has it) and grants to the data role. A merge keeps the `id` of a row whose key it finds. A replace gives every row a new one, which is why nothing may reference a derived table (decision 0013, section 5).
- **`created_at`** and **`updated_at`** take their defaults, `now()`: the transaction's time, so one run writes one time. A merge sets `updated_at = now()` only on a row whose values changed, so an unchanged row is not written and the count of changed rows is true.
- **Replace is delete and insert, in the run's one transaction.** Readers see the old rows until commit, measured above, and are not slowed. Truncate is not used: it makes every reader wait for the whole write, and the data role may not do it. Building a new table and swapping it in is not used either (see Rejected).
- **A merge's key repeated in one run** fails as `21000`. The run then reads the repeated keys from the same SELECT, in the same transaction, and fails with them named: *"The key (day, region) is given twice by the SELECT: (2020-07-31, north), …"*. The check runs only after the failure, so a run that is right reads its inputs once.
- **Tests run in the same transaction after the write** (#400), and a failure rolls back to the previous rows.
- **Two runs of one model never write at once.** The run takes `pg_advisory_xact_lock` on the derived table before its first statement.
- **Counts.** A replace reports what it deleted and inserted, an append what it inserted, a merge what it inserted and updated (`xmax = 0`). They go in the run log and in the event (section 5).

### 4. The role and the claim

- The run's statements go on the **data role**, never the owner role. The owner role passes every row rule and can reach `vx.claim_key`; the data role can reach neither, so a fault in the walk still could not read past a rule or sign a claim.
- The run is told who it is by a claim the platform signs, as `withData` signs one: `{"principal": "", "all": true, "build": "<table path>", "exp": …}`. `all` reads every row of the inputs, as the owner decided ("like a script without `.as()`"). `build` names the one table the run may write.
- **A derived table's write rules let in only its own run.** Where `set_policy` compiles a derived table's policy (`apply.ts:860-925`), the read clause is the table's own rules as decision 0013 says, and the insert, update and delete clauses are `(select vx.claim()) ->> 'build' = '<table path>'` and nothing else: not `all`, not a person. So a script, a page action or a person that reached a derived table past the route's refusal (decision 0013, section 2) is refused by the database too. The path is renamed in the policy when the model is renamed.
- `build` is set only by the runner's own code. `DataScope` does not gain it, so no row request, script or page action can ask for it.
- A run may be longer than a claim lasts (`rows.ts:209`, the timeout plus five minutes). The runner signs the claim again before each statement, as `actAs` does (`rows.ts:239`).
- Nothing in the statement reaches `set_config`, `current_setting`, another role or another schema: the platform's part is fixed text with quoted names from the catalog, and the tenant's part has passed the walk.

### 5. One event for the table

A run that changed its derived table publishes one `platform/table-changed` event after commit: `{ table, model, run, mode, inserted, updated, deleted }`. It publishes no `platform/row-changed`. A run that changed nothing publishes nothing. `announceRows` is not used: it sends one event per row and drops anything that is not a row (`routes/data.ts:222`).

### 6. A pool, a timeout and a cap of its own

Each data store opens a third pool on the data role, for model runs:

| Setting | Default | What it bounds |
| --- | --- | --- |
| `MODEL_POOL_SIZE` | 2 | Connections for model runs, per data store and per replica |
| `MODEL_STATEMENT_TIMEOUT_MS` | 300,000 (5 minutes), at most 3,600,000 | One statement of a run |
| `MODEL_ROWS_MOST` | 1,000,000 | Rows one run may write. Past it the run fails and rolls back |

- Model runs do not pass the row requests' tenant gate. One run per tenant at a time is the runner's to keep (#397); the pool keeps runs from taking more than two connections of a database, whatever the runner does.
- Each statement of a run sets `lock_timeout` to 15 s, as a flow's run does (`kernel/execution/runs.ts:621`), so a run that meets a deploy changing its input fails and is tried again, instead of holding everything behind it.
- After a run commits, the runner runs `analyze` on the derived table, on the owner's connection. A replace leaves one dead row for each row it replaced (above); autovacuum takes them, and a table rewritten often is left to it in 0.10. Keeping fewer dead rows is upkeep for 0.13.

### 7. Changes to decision 0003

Decision 0003 promised queries a pool of their own (2 connections for each database) and views rebuilt at the end of a deploy and on import. The code shares the rows pool and its tenant gate, and rebuilds the views when a query finds the catalog changed (#411). This record amends 0003 to the code, with two fixes:

- **Pool.** Queries and row requests stay on one pool and one gate: both stop a statement at 15 s, and the gate already keeps one tenant to its share. What needs a pool of its own is a statement that runs for minutes, which is a model's (section 6).
- **Views.** They stay rebuilt when a query finds the catalog changed, because that covers every path that changes a table (deploy, import, clone, promotion, restore, teardown) where a rebuild at deploy covers one. Two changes make it safe: only the views whose table changed are dropped and made again, not the whole schema with `CASCADE`; and the rebuild sets a `lock_timeout` of 5 s, past which the query is told to try again (503), so a rebuild never queues every query of a workspace behind one long reader. Models no longer read the views (section 2).

## Consequences

- A model can do nothing a query cannot, apart from the write the platform builds. The tenant gains no way to write SQL that writes.
- The derived table's write rules are a second wall behind decision 0013's refusal in the four row functions.
- A tenant's own runs cannot starve its apps: they use connections the apps never use. An instance has up to two more connections per data store and replica; `self-hosting.md` says so.
- A replace writes every row each run. A large replace table grows to about twice its size between vacuums. A model that changes a few rows of a large table is better as a merge.
- `parse.ts` gains a second rewrite, for models. The walk and the lists are shared, so a fix to either applies to both.

## Rejected

| Alternative | Why not |
| --- | --- |
| Run the write as the owner role | It passes every row rule and can read the claim key. A fault in the walk would read every table of every workspace |
| Let a claim of `all: true` write derived tables (as for other tables) | Every script without `.as()` holds that claim. The table would be read-only only as long as every route remembered |
| Replace by `TRUNCATE` | Readers wait for the whole write (1.3 s for 400,000 rows here, minutes for a large model), and the data role may not do it |
| Replace by building a second table and renaming it in | DDL on the owner role in every run; the table's physical name, policies, indexes, grants and view would all be made again each time, and readers still wait for the rename's lock |
| Read the inputs through the query views | A run holds the views for its whole length, and the views' rebuild, with every query behind it, waits for the run (measured above) |
| A second list of allowed functions for models | Two lists drift. Nothing a model needs is missing from the one there is |
| Check the SELECT only at deploy and keep the rebuilt text | A release that takes a function off the list would still run it |
| Find repeated merge keys before every write | It reads the inputs twice in every run to give a better message in the rare run that fails |
| Row-changed events for a run's rows | A replace of 400,000 rows would publish 800,000 events |
| Models on the rows pool and its gate | A five-minute statement would hold one of a tenant's two or three row connections for five minutes |

## Open for the owner

1. **The defaults of section 6.** Recommended as written: 2 connections, 5 minutes a statement, 1,000,000 rows a run. Each is an instance setting.
2. **Queries' own pool.** Recommended: amend decision 0003 to the shared pool (section 7). The alternative builds the 2-connection query pool 0003 promised, which would keep a tenant's own analysts from slowing its own apps, at two more connections per database and replica.
3. **What "looser" means for the deploy review's warning.** Recommended: warn when the derived table's rules are `open` and any input's are not, or when the derived table's rules are `rules` and an input's are `owner`; and say "check the rules" when both are `rules` and they differ, since rules cannot be compared in general. The owner decided there is a warning (#407); this is what triggers it.
