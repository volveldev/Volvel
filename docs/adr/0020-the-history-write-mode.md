# Decision 0020: a history model keeps every version of a row, closed and opened by the platform in one statement

Status: **proposed**, 2026-12-05. For the owner to accept.
Date: 2026-12-05.
Prompted by: #512, part of 0.11.0 (#413). Built by #523, in the console by #528.
Builds on: decision 0012 (a model's write), 0013 (a derived table), 0019 (incremental runs and backfill). Keeps 0012's rule: the platform writes, the tenant writes only the SELECT, and no text a tenant typed is spliced into the platform's part.

## Summary

A merge model keeps the latest values of each key: when a customer moves region, the old region is gone. A **history** model (a type 2 slowly changing dimension) keeps each version. When a key's values change, its current row is closed with the time it stopped being true, and a new row is opened. A report can then say what was true on any day.

1. **`writeMode: history`, with a key** (`historyKey`, or `mergeKey` read as the key, see section 1). The platform adds three columns to the derived table: `valid_from` and `valid_to` (timestamps) and `is_current` (true or false). The current row's `valid_to` is empty. A SELECT may not give columns of those names.
2. **The three columns are ordinary columns of the table's catalog**, written by the platform, so the query views, apps, dashboards, exports and clones carry them with nothing new.
3. **The key's unique index is partial**: `unique (<key>) nulls not distinct where is_current`. One key holds many rows, and only one of them current.
4. **The write is one statement.** The SELECT is read once, as a materialized CTE; one CTE closes the current rows whose tracked values changed, one closes the keys a full read no longer gives, and the insert opens the new keys and the keys just closed. Measured on 1,000,000 keys with 1% changed: 4.3 s, against 29 s for the same table as a merge.
5. **Every non-key column is tracked**, except the incremental `by` and the `at` column. A declared list (`history: { track: [...] }`) narrows it. A change only to untracked columns changes the current row in place.
6. **A key a full read no longer gives is closed**: its version stops being true, and no new one opens. An incremental read (decision 0019) never closes for absence, since absence in a window means nothing.
7. **Time is the run's time** (the transaction's `now()`), or a column of the SELECT (`history: { at: changed_at }`). A key is given once per run.
8. **Tests look at the current rows this run wrote**, and `unique` looks at current rows. **Counts** are opened, closed, gone, changed in place and unchanged.
9. **A full refresh of a history model reads every row and writes as history**: it keeps every version. Nothing in 0.11 drops a history.

## Context

| Fact | Evidence |
| --- | --- |
| The merge statement: `insert … on conflict (<key>) do update … where … is distinct from …`, counts from the plan | `apps/control-plane/src/kernel/data/model-run.ts:338-345`, `:480-486` |
| The merge key's index is a full unique index, `nulls not distinct`, made by `reconcileKey` | `kernel/data/apply.ts:1162`, `:1223` |
| Tests on append and merge look at the rows this run wrote (`vx_t.updated_at = now()`); `unique` looks at the whole table | `model-run.ts:647-660`, `:676-695` |
| `model_run.write_mode` is checked to `replace`, `append`, `merge`; counts are `rows_given`, `rows_inserted`, `rows_updated`, `rows_deleted` | `packages/db/migrations/0122_model_run.sql` |
| `MODEL_WRITE_MODES` | `packages/manifest/src/kinds.ts:1674` |
| `id`, `created_at`, `updated_at` are the platform's names, refused in a SELECT | `kernel/data/derived.ts:30`, `:203` |
| A derived table's columns are built from the SELECT's description into a `TableBody` | `derived.ts:190-243` (`derivedBody`) |
| A clone copies each table's catalog columns, by name, and makes the models' tables by deploying them | `kernel/tenancy/clone.ts:228-300`, `:404-408` |
| Import puts the key index back from the merge models only | `kernel/tenancy/import.ts:876`, `apply.ts:1386-1443` (`restoreRules`) |
| `pg` reads a timestamp of `infinity` as the number `Infinity`, which JSON writes as `null` | `postgres-date` 1.0.7, tried |
| A pipeline's write from a staging table reads it as `vx_m` | decision 0016 §5 |

### What was tried

On the dev Postgres (18), in a database of its own: 1,000,000 customers (key, name, region, segment, score), a derived table in the platform's layout (`id`, `created_at`, `updated_at`, the `c_` columns, and `c_valid_from`, `c_valid_to`, `c_is_current`), the partial unique index, and the same table as a merge for comparison. Every write ran as a login role standing for the data role, in one transaction, the SELECT wrapped as `vx_q` and capped as today. The machine was shared and busy (load 4 to 8), so times vary up to twofold between runs; the better of the runs is given.

**The first run** (an empty table): 1,000,000 versions opened in 51 s, against 60 s for the merge's first run on the same machine.

**A run with 1% changed.** 10,000 customers moved region, 1,000 were deleted and 1,000 were new.

| Write | What it did | Time |
| --- | --- | --- |
| **One statement** (chosen): the SELECT as a materialized CTE, two closing `update` CTEs, the `insert` | 10,000 closed for a change, 1,000 closed as gone, 11,000 opened | **4.3 s** (4.3 to 10.2) |
| Three statements, each reading the SELECT again | the same | 3.7 s (3.7 to 4.9) |
| The SELECT into a temporary table, then three statements over it | the same | 2.8 s (2.8 to 3.5) |
| The same table as a merge (`on conflict`) | 1,000 inserted, 10,000 updated; the 1,000 gone stay | 29 s (29 to 61) |
| One statement again, nothing changed | 0 | 3.5 s |

- After it: 1,000,000 current rows and 11,000 closed, each key current once. A moved customer had two rows, the closed one's `valid_to` equal to the open one's `valid_from` to the microsecond: no gap and no overlap.
- **The insert's shape matters.** Written as `where not exists (<current row>) or key in (<closed>)`, the planner could not turn the `not exists` into an anti-join. On the empty table it scanned the table once for every row it inserted, and was stopped after six minutes. Written as a `union all` of an anti-join (new keys) and a join to the closed keys, it ran as above.
- **A key that may be empty** cannot be joined fast: `is not distinct from` gave a nested loop with a planned cost of 7.9 billion.

**Incremental, with `at`.** The SELECT gave `changed_at` (an input's `updated_at`), the window was decision 0019's (`[highest − 1 day, run start)`, served by the input's index), `at: changed_at`, and `changed_at` untracked. 10,010 customers changed region and 2,002 were touched with no change. The window read 23,012 rows, including the earlier changes read again by the lookback.

- 10,010 closed (their `valid_to` the new row's `changed_at`), 10,010 opened, 2,002 changed in place (only `changed_at`), and the 11,000 read again unchanged: 1.7 s (1.7 to 4.4).
- A change dated two hours before its key's current version began was found by a CTE in the same statement, and the insert opened nothing. The platform then fails the run (section 5).

**Changing a merge table to history.**

| Way | 1,000,000 rows | Readers |
| --- | --- | --- |
| Add the columns, then `update … set valid_from = updated_at, is_current = true` | 23.2 s | Blocked for all of it: `alter table` holds the table |
| Add the columns with constant defaults (`valid_from` the deploy's time, `is_current` true): no rewrite | 4 ms, and 0.3 s to make the partial index | Blocked 0.3 s |

**Back from history to merge**, with a key that had a closed version: the full unique index was refused, "Key (c_code)=(5) is duplicated". The same refusal would meet an import that put a history table's key back as a merge key.

## Decision

### 1. What a model says

```yaml
sql: |
  select c.code, c.name, c.region, c.segment, c.updated_at as changed_at
  from customers c
writeMode: history
mergeKey: [code]
history:
  at: changed_at       # optional; by default, the run's time
  track: [region, segment]   # optional; by default, every column but the key, `at` and the incremental `by`
  gone: close          # optional; `close` (default) or `keep`
incremental:           # optional, decision 0019
  by: changed_at
  lookback: 1 day
```

- **The key is `mergeKey`**, the field the console's key picker already writes. One field, one picker (#528). It is required, as for merge.
- **`history`** holds the three settings, each optional. `defineModel` takes the same object.
- `writeMode` gains `history` in `MODEL_WRITE_MODES` and in `model_run.write_mode`'s check, by migration.

### 2. The table

- **Three columns**, added by the platform to the derived table's definition in `derivedBody` when the mode is history:

  | Column | Type | Holds |
  | --- | --- | --- |
  | `valid_from` | timestamp | When this version began to be true |
  | `valid_to` | timestamp | When it stopped. **Empty** while it is current |
  | `is_current` | boolean, required | True for the one current version of a key |

- **They are catalog columns**, with `c_` physical names, not system columns like `id`. So everything that reads a table's columns from the catalog has them with no change: the query views (`views.ts`), the rows API, the visual query builder, the export, the clone's copy, `indexes:` and `tests:` of the model itself. Their descriptions say "Set by Volvel".
- **A SELECT of a history model may not give** `valid_from`, `valid_to` or `is_current`: refused by the model check, with the reason. The names stay free in other modes, so no model deployed today breaks.
- **`valid_to` is empty, not `infinity`**, for the current row. `pg` reads `infinity` as the number `Infinity`, which a JSON answer writes as `null` and a date picker cannot show; empty is what an app, a filter and the console already handle. "What was true on a day" is `valid_from <= t and (valid_to > t or valid_to is null)`, or `is_current` for now. A version is `[valid_from, valid_to)`.
- **The key's index** is `ux_<hash>`, as `reconcileKey` makes it, with `where <is_current>`: `create unique index … (<key>) nulls not distinct where "c_is_current"`. `reconcileKey` takes the predicate; a change between partial and full drops one index and makes the other.
- **The key may not be empty.** A join on keys that may be empty cannot be fast (above). A run whose SELECT gives an empty key fails and names how many rows, as a repeated key does. (A merge's key may still be empty.)

### 3. The statement

The platform builds it from the catalog, as it builds a merge (decision 0012 §3). `<tracked>` and `<untracked>` are lists of the table's quoted columns; `vx_m` is the checked SELECT with the window and the cap, as today; `<at>` is `vx_m."<at>"::timestamptz` or `now()`.

```sql
with vx_m as materialized (
  select * from (<checked select>) as vx_q [where <window>] limit <most + 1>
),
vx_closed as (            -- tracked values changed
  update <table> as vx_t
  set "valid_to" = <at>, "is_current" = false, updated_at = now()
  from vx_m
  where vx_t."is_current" and vx_t.<key> = vx_m.<key>
    and (vx_t.<tracked>) is distinct from (vx_m.<tracked>::<types>)
  returning vx_t.<key>
),
vx_touched as (           -- only untracked values changed
  update <table> as vx_t set <untracked> = vx_m.<untracked>, updated_at = now()
  from vx_m
  where vx_t."is_current" and vx_t.<key> = vx_m.<key>
    and (vx_t.<tracked>) is not distinct from (vx_m.<tracked>)
    and (vx_t.<untracked>) is distinct from (vx_m.<untracked>)
  returning 1
),
vx_gone as (              -- a full read, with gone: close
  update <table> as vx_t set "valid_to" = now(), "is_current" = false, updated_at = now()
  where vx_t."is_current" and not exists (select 1 from vx_m where vx_m.<key> = vx_t.<key>)
  returning 1
),
vx_early as (             -- with `at`: a change dated before the version it would close
  select vx_m.<key> from vx_m join <table> as vx_t on vx_t."is_current" and vx_t.<key> = vx_m.<key>
  where <at> <= vx_t."valid_from" and (vx_t.<tracked>) is distinct from (vx_m.<tracked>)
),
vx_open as (
  select vx_m.* from vx_m
  where not exists (select 1 from <table> as vx_c where vx_c."is_current" and vx_c.<key> = vx_m.<key>)
  union all
  select vx_m.* from vx_m join vx_closed on vx_closed.<key> = vx_m.<key>
)
insert into <table> (id, <columns>, "valid_from", "valid_to", "is_current")
select vx.uuid7(), <columns cast>, <at>, null, true from vx_open as vx_m;
```

- **One statement, one snapshot.** The CTEs see the table as it was when the statement began, so the `not exists` finds new keys only, and a changed key is opened only after `vx_closed` has returned it, which is after its old row is closed. The partial unique index is never met twice for one key.
- **The SELECT is read once.** Three statements read the inputs three times, each with a new snapshot of them (a run is `read committed`): a key could be closed by one and missing from the next. A temporary table was faster by a second here, but needs the `TEMP` right on the database, which an operator may take from the data role, and makes catalog rows every run. Both are rejected.
- **Counts come from the plan**, as the merge's do (`model-run.ts:480-486`): the rows of each `Update` node and of the `Insert`. `vx_early` and the empty-key count are read from the same plan; past zero, the run fails and rolls back.
- A pipeline's write from a staging table (decision 0016) is the same statement with `vx_m` over the staging table.
- The `vx_touched` and `vx_early` parts are left out when there is nothing untracked, or no `at`. `vx_gone` is left out for an incremental read and for `gone: keep`.

### 4. Which columns are tracked

- **Every column but the key**, by default, **less the incremental `by` and the `at` column**: those say when a row changed, and tracking them would open a version every time a row is touched with nothing changed (measured: 2,002 of the 12,012 rows a window read).
- **`history: { track: [...] }`** names the columns whose change opens a version. The others are **changed in place** on the current version, and closed versions keep the values they had. A tracked list must name at least one column; the check refuses the key, `by`, `at` and the three history names.
- Ignoring a change to an untracked column was rejected: the current row would then show a value the input no longer has.

### 5. Time

- **By default, the run's time**: the transaction's `now()`, the same time as `created_at` and `updated_at` of the rows it writes. A version closed and the one opened for it share it exactly.
- **`history: { at: <column> }`** takes a timestamp or date column the SELECT gives (a date is midnight UTC). The closed version's `valid_to` and the new version's `valid_from` are the row's `at`. A new key's `valid_from` is its `at`. A key closed as gone is closed at the run's time.
- **A change dated at or before the version it would close** (`at <= valid_from`) cannot be placed: versions are written in time order. The run fails and names the keys: *"The change of (code 11) is dated 5 Dec 18:16, before its current version began (5 Dec 20:16). Nothing was written."* A change dated in the future is held back by decision 0019's upper bound when `at` is the incremental `by`; otherwise it is written as dated.
- **A key is given once per run.** Two rows of one key are refused, as for a merge. The intermediate states between two runs are not seen: a history model records what each run saw. (Postgres reports a repeated key here as `23505` on the partial index, not `21000`; the run reads the repeated keys and names them, as `repeatedKeys` does.) Several versions of one key in one run, ordered by `at`, are left for later.
- **The first run** opens every key, from the run's time or each row's `at`. A history that begins at the first run is said in the editor's sentence: "Keeps each version from its first run".

### 6. Keys no longer given

| Read | A key the SELECT no longer gives | Words |
| --- | --- | --- |
| Full (not incremental; the first run; a full refresh) | With `gone: close` (default): its current version is closed at the run's time, and no new one opens. With `gone: keep`: stays current | "Gone from the SELECT: closed" |
| Incremental (decision 0019) | Nothing: absence in a window means nothing | "Rows deleted from the inputs are not seen by an incremental read. A full refresh closes them." |

- A key that comes back after it was closed opens a new version, as a new key does.
- "Deleted" is not the word: no row of a history table is ever deleted by a run.

### 7. Tests

- A history run's tests look at **the current rows this run wrote**: opened, or changed in place (`vx_t.updated_at = now() and vx_t."is_current"`). A closed row's values were tested when it was opened; testing them again would fail every later run, which cannot change them, when a test's list is narrowed.
- **`unique`** looks at the current rows (`where "is_current"`). A unique test on the key alone always holds, since the index holds it.
- **`references` from another model to a history table** looks at its current rows: a key that is gone is a broken reference.
- Tests that name `valid_from`, `valid_to` or `is_current` are allowed.

### 8. Counts, records and the event

`model_run` gains two columns (migration): `rows_closed` and `rows_gone`. A history run writes:

| Column | Holds |
| --- | --- |
| `rows_inserted` | Versions opened: new keys and changed keys |
| `rows_closed` | Versions closed because their tracked values changed |
| `rows_gone` | Versions closed because their key was no longer given |
| `rows_updated` | Current versions changed in place (untracked columns) |
| `rows_deleted` | 0 |
| unchanged | Not stored: `rows_given − rows_inserted − rows_updated` |

- New keys are `rows_inserted − rows_closed`. The run page says: *"Opened 11,000 versions (1,000 new keys). Closed 10,000 that changed and 1,000 no longer given. 989,000 unchanged."*
- `platform/table-changed` gains `closed` and `gone` beside `inserted`, `updated`, `deleted`, with `mode: "history"`. A run that changed nothing publishes nothing, as today.

### 9. Readers

- **Every reader sees every version**: apps, dashboards, queries and the models that read the table. That is the table's meaning, and "a model reads all rows" (owner, 0.10).
- **No second table or view of current rows** is made. A reader that wants now writes `where is_current`; the docs, the editor's sentence and the derived table's page say so. A merge model that reads a history table without it fails with its repeated keys named, which says what to add.
- **The console's page of a history table** opens with a "Current versions only" filter on, which a person can take off, and counts current and closed rows (#528).
- The docs show "what was true on a day" with `valid_from <= … and (valid_to > … or valid_to is null)`, and say to add an index on `(key, valid_from)` with `indexes:` for a large table read that way.

### 10. Changing the mode

The deploy review says each, before deploy (#528):

| Change | What the deploy does | What the review says |
| --- | --- | --- |
| merge → history | Adds the three columns with constant defaults (the deploy's time, true), in 4 ms for 1,000,000 rows, and makes the key's index partial | "The rows already there become current versions, valid from this deploy. Their history before it is not known." |
| append or replace → history | The same; if the rows already there repeat a key, the deploy is refused with the keys, as a merge key is today | The same, or the refusal |
| history → merge | Refused while the table holds closed versions (a full unique index cannot be made over them) | "The table keeps N closed versions. Give the model a new path to start a merge table." |
| history → replace or append | The three columns are retired, their values kept (decision 0013); the next replace deletes every version | "The next run of a replace drops every closed version." |
| The key, `track` or `at` changed | The key's index is rebuilt (as for merge); versions already there stay as they were made | "Versions already there were made with the old setting." |

Filling `valid_from` from `updated_at` was rejected: it rewrites every row while the deploy holds the table (23 s for 1,000,000 rows, measured), and readers wait for all of it.

### 11. Full refresh and backfill (decision 0019)

- **A full refresh** of a history model reads every row and writes as history: changed keys close and open, gone keys close (with `gone: close`), and every version already there is kept. It is not a replace. Starting a history over is done by deploying the model at a new path; nothing in 0.11 drops versions.
- **Backfill** of a history model runs its slices oldest first, each as an incremental read of its slice (decision 0019 §6). A slice whose changes are dated before the current versions fails by section 5's rule. So a backfill fills a history model in time order from its start: from an empty table, or from a source that keeps every change (one row per key per slice).
- **A failed slice blocks the slices after it** (decision 0019 §6), which keeps the versions in order.
- **Retry** of a failed history run reads again from the table as it is: the failed run wrote nothing.

### 12. Clone, export, import

- **Clone** copies every version, since the three columns are catalog columns (`clone.ts:257-268`), and deploys the model, which makes the partial index.
- **Export** writes every version, as it writes every table.
- **Import** must give `restoreRules` the history models' keys **with the partial predicate**. Today it gives merge models' keys only (`import.ts:876`), and a full index over versions is refused (measured above). The key map carries `{ key, current: "<physical name of is_current>" }`.
- A dedicated database is the same: the table is a table.

### 13. With partitions (#513)

A history table holds one current version per key across all time. Postgres requires a partitioned table's unique index to include the partition key, so a partial unique index on the key alone cannot be made on a table partitioned by time. A history table is not physically partitioned in 0.11; decision 0021 says whether that ever changes.

## Consequences

- A fourth write mode, built by the platform from the catalog; the tenant still writes only the SELECT.
- A large dimension that changes a little is cheaper as history than as merge (4 s against 29 s here), since its closes and opens are joins, not one `on conflict` probe per row. A full read still reads every key each run (3.5 s with nothing changed); incremental (decision 0019) reads a window (1.7 s for 23,000 rows here).
- A history table grows with every change. Retention of old versions is upkeep for 0.13 (#415).
- `valid_from`, `valid_to` and `is_current` become names a history model cannot give.
- Two columns on `model_run`, two fields on the event, one setting object on the model.
- The key of a history model may not be empty, unlike a merge's.

## Rejected

| Alternative | Why not |
| --- | --- |
| Three statements, each reading the SELECT | Reads the inputs three times, each with a new snapshot: a key could be closed by one and missing from the next |
| The SELECT into a temporary table, then three statements | Needs the `TEMP` right, which an operator may take away; catalog rows every run; a second each faster here, within the noise of a shared machine |
| `insert … where not exists (…) or key in (closed)` | No anti-join: on an empty table it scanned the table once per row, stopped after six minutes |
| `MERGE … when not matched by source` | `not matched by source` and `MERGE … RETURNING` came in Postgres 17, and 16 is supported. It also cannot close and open for one source row |
| History columns as system columns, like `id` | Every place that lists a table's columns (views, rows API, visual queries, export, clone) would learn them. As catalog columns they come everywhere at once |
| `valid_to` of `infinity` for the current row | `pg` reads it as the number `Infinity`, written as `null` in JSON anyway, and dates cannot show it |
| No `is_current`, only `valid_to is null` | Works, but a person filters on a yes or no more easily than on "empty", and the index's predicate reads plainly. The two are written together, by the platform only |
| Track every column, `by` and `at` too | Every touch with no change would open a version |
| Ignore a change to an untracked column | The current row would keep a value the input no longer has |
| A key that may be empty (`is not distinct from`) | A nested loop: 7.9 billion in planned cost on 1,000,000 keys |
| A view or second table of current rows | A second object to name, rename, clone and keep rules on, for what `where is_current` says |
| Fill `valid_from` from `updated_at` when merge becomes history | 23 s with the table held, against 4 ms |
| A full refresh of a history model as a replace | It would drop every closed version |
| Several versions of one key in one run | Needs an order between them and a gap rule; left for later, if a model needs it |

## Open for the owner

1. **Keys gone on a full read.** Recommended: closed, with `gone: keep` to keep them current. The alternative keeps them by default.
2. **Tracked columns by default.** Recommended: every column but the key, the incremental `by` and `at`; untracked changes are made in place. The alternative tracks every column, with no list.
3. **A current-rows view.** Recommended: none; `where is_current`, and the console's table page filtered to current versions by default. The alternative makes a second view per history table.
4. **A full refresh of a history model.** Recommended: a full read written as history, keeping every version (decision 0019 left it to this record).
5. **A change dated before the current version.** Recommended: the run fails and names the keys. The alternative writes it at the run's time and says so in the run's log.
