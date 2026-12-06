# Decision 0021: a model's partitions are slices of one table, and the platform records each one

Status: **proposed**, 2026-12-06. For the owner to accept.
Date: 2026-12-06.
Prompted by: #513, part of 0.11.0 (#413).
Builds on: decision 0013 (a derived table is a custom table), 0014 (model runs), 0019 (incremental runs and backfill). Keeps 0014 §4: one run of a model at a time.

## Summary

A large derived table built by day is easier to keep when it is cut into **partitions**: a backfill rewrites one month and nothing else, a person sees which days are done and which failed, and old days can be let go. Postgres can cut a table physically (`partition by range`), as the audit log is cut. This record decides that a model's table **stays one Postgres table**, and that a partition is a **slice of it that the platform records**.

1. **A model says its partition grain**: `partition: day` (or `week`, `month`), on the column its `incremental.by` already names (decision 0019), which must be a date or a timestamp.
2. **The derived table is not partitioned in Postgres.** Measured on 50,000,000 rows, a table whose rows lie in the order runs write them rewrites a day in 0.4 s and a month in 14 to 22 s, as fast as or faster than a partitioned one; reads by day are as fast; reads by ID are 14 times slower partitioned. The one clear gain of physical partitions, dropping a month in 18 ms instead of deleting it in 2.8 s, does not pay for what they would change: the primary key, every unique key, the change mark, partitions made ahead, and every path that makes a table.
3. **A partition is rewritten by delete and insert**, in the run's one transaction, as decision 0019's "replace the window" does: readers see the old rows until it commits.
4. **A run's window covers whole partitions**, so every partition it touches is written whole, and **a backfill's slices are the model's partitions**.
5. **Partitions of one model run one after another**: one run of a model at a time holds, and the queue's lock stays per model. Two at once were 1.3 times faster, measured.
6. **The platform records each partition's last run** in a table of its own, `model_partition`, written when a run ends. The grid (#529) reads it.
7. **No partition is marked stale by its inputs.** An input's change cannot be traced to a partition of the output: a join or a change of a customer touches any day. A run reads its window from the watermark (decision 0019); older partitions change only by a backfill. The model's row in the grid says when its inputs changed after its last run, as the table-level mark already allows.
8. **A model may keep only recent partitions**: `keep: 24 months`. Each run then deletes the rows before the oldest kept partition, as the model's own setting, said in the deploy review.

## Context

| Fact | Evidence |
| --- | --- |
| The only table Postgres partitions is the audit log, by month, with a default partition and `audit_partition()` making a month ahead | `packages/db/migrations/0047_retention.sql:45`, `:62`; called ahead by `kernel/retention.ts:99` and on import, `kernel/tenancy/import.ts:746` |
| Old audit months are exported, then detached and dropped, under an `access exclusive` lock | `kernel/retention.ts:531` |
| Every workspace table is made with `id uuid primary key` | `kernel/data/apply.ts:312` (deploy), `:1368` (`restoreStructure`, import) |
| A merge key is a unique index on its columns, `nulls not distinct`; a unique column is a unique constraint | `apply.ts:1162-1223` (`reconcileKey`), `apply.ts:693` (`setUnique`) |
| Postgres requires every unique index and primary key of a partitioned table to include the partition column | Measured, below |
| The change mark is one statement trigger per table, appending to `data_change`; the repair that puts it back finds tables by `relkind = 'r'` | `packages/db/src/datastore.ts:46-122`, `:97`; `packages/db/migrations/0120_table_change_marks.sql:44` |
| A replace is delete and insert in one transaction; truncate and swapping a table in were rejected because readers wait for them | decision 0012 §3 and Rejected |
| One run of a model at a time: a try-lock per model when queueing, and the write's advisory lock per table | `kernel/pipelines.ts:315`, `kernel/data/model-run.ts:461-470` |
| Clone copies rows page by page in ID order; export writes them in ID order; import loads them through the table | `kernel/tenancy/clone.ts:279`, `tenancy/export.ts:343`, `tenancy/import.ts:627` |
| Pipeline runs and model runs are pruned by retention | `kernel/retention.ts:253` |
| "Stale" is already a word of the console: a model whose table went past its freshness target | `model_freshness` in `0123_pipeline_run.sql:53` |
| `MODEL_ROWS_MOST` is 1,000,000 a run by default; decision 0019 counts it per slice | `config.ts:387`, decision 0019 §6 |

### What was tried

On the dev Postgres (18.6, 128 MB of shared buffers, on a shared machine), in a database of its own, three copies of one derived table of **50,000,000 rows over two years** (68,500 a day; `id`, `created_at`, `updated_at`, a `c_day` date, a `c_line` key, two text columns and an amount), each with a unique index on the key and an index on `c_day`, as the platform would make them:

- **plain, in day order**: rows written oldest first, keys rising with time, as runs and backfills write them (7.9 GB);
- **plain, scattered**: every day's rows spread over the whole table (the worst case for a plain table);
- **partitioned by month** (24 partitions and a default), primary key `(id, c_day)`, key index `(c_line, c_day)` (10 GB). Its rows are scattered within each month.

Times are the better of two or three runs; the machine was shared, so differences under about 30% are noise.

**Rewriting a slice.** The rows come from a table holding the new values, so that only the write is timed.

| Write | Plain, day order | Plain, scattered | Partitioned by month |
| --- | --- | --- | --- |
| A day (68,500 rows): delete, then insert | **0.39 to 0.46 s** | 6.3 to 8.0 s | 1.5 to 2.8 s |
| A day: merge, every row changed | 0.71 s | | |
| A month (2,123,000 rows): delete, then insert | 14.1 to 21.7 s | 29 to 50 s | 14.8 to 27.4 s |
| A month: truncate the partition, then insert | | | 21.2 s |
| A month: build a new table, index it, detach and drop the old partition, attach the new | | | 13.4 s |
| A month: merge, every row changed | 26.2 s | 83.7 s | 28.9 s |
| A month: merge, nothing changed | | 16.1 s | 10.5 s |
| Retention: the oldest month gone | delete, **2.8 s** | delete, 11.1 s | detach and drop, **18 ms** |

**Locks.** With a reader holding a query on the partitioned table, and a `lock_timeout` of 1.5 s:

| Statement | Waits for the reader? |
| --- | --- |
| Delete and insert one month | No (0.35 s) |
| `truncate` one partition | **Yes**, until the timeout |
| `detach partition` | **Yes** |
| `create table … partition of` (a new partition) | **Yes** |
| `attach partition` | No |

And the other way: a person's `count(*)` arriving while a run held a truncated partition waited **3.0 s**, the rest of the run; while a run held a deleted month it took 1.4 ms. A run is one transaction with its tests inside (decision 0012), so a truncate or a swap would make every reader of the table wait for the whole run, tests included. `detach … concurrently` cannot run inside a transaction.

**Reads**, as the data role through a row rule, with `explain analyze`:

| Read | Plain, day order | Plain, scattered | Partitioned |
| --- | --- | --- | --- |
| One day, totals by service | 40 to 76 ms | 978 ms | 127 ms |
| A year, totals by month | 16.0 s | 16.4 s | 18.0 s |
| All time, totals by clinic | | 27.2 s | 29.7 s |
| One clinic's quarter by day (a row rule that filters) | 4.3 s | 6.9 s | 3.9 s |
| One row by ID (the row API, clone, export) | | **1.4 ms** | **19.5 ms**: every partition's index is probed |
| The first page in ID order | | 0.5 ms | 5.3 ms |

Planning across 24 partitions took 0.5 ms warm and 23 ms the first time in a session.

**Rows per partition, for the grid.** On the plain table in day order: rows per day over all 730 days, 3.9 s; over the last four months (122 days), **0.2 s**. On the partitioned table, `reltuples` of each partition, 4 ms, but only per month.

**What a partitioned table refuses**, tried on Postgres 18:

- `id uuid primary key` on a partitioned table: *"unique constraint on partitioned table must include all partitioning columns"*. So would a merge key without the partition column, and a unique column.
- A row whose partition column has no partition, or is null: *"no partition of relation … found for row"*, which fails the whole write.
- A reference to a partitioned table by `id` alone: *"there is no unique constraint matching given keys"*.

**What works on a partitioned parent**: adding a column, adding one with a default, dropping a default and `not null`, widening a column, a reference `on delete set null`, a row rule and a grant on the parent (the data role reads through the parent; a partition read directly is *"permission denied"*; a partition made later is read under the parent's rule).

**The change mark on a partitioned parent.** A statement trigger on the parent fired for insert, update, delete and a truncate of the parent. It did **not** fire for a truncate of one partition, a detach or a drop. The repair at `datastore.ts:97` looks for `relkind = 'r'`, and the parent's is `p`.

**Marking which days of an input changed.** Each way of marking, on an input of 1,000,000 rows with a row rule, written as the data role:

| Mark | 3,000 single-row inserts | 3,000 single-row updates | One insert of 50,000 rows | One update of 50,000 rows | Log rows for 50,000 |
| --- | --- | --- | --- | --- | --- |
| None | 0.70 to 1.51 ms | 0.71 to 0.85 ms | 166 to 205 ms | 263 to 315 ms | |
| Today's statement trigger | 0.95 to 1.40 ms | 0.71 to 0.82 ms | 166 to 218 ms | 262 to 286 ms | 1 |
| A statement trigger with transition tables, logging the distinct days | 0.65 to 0.80 ms | 0.77 to 0.93 ms | 193 to 228 ms | 339 to 396 ms | one per day |
| A row trigger logging each row's day | 0.58 to 0.60 ms | 0.77 to 0.86 ms | 376 to 413 ms | 512 to 535 ms | 50,000 |

Single-row writes are within the noise for all four, as decision 0014 §5 found. A bulk write costs 15 to 30% more with transition tables, and twice as much with a row trigger, which also logs one row per row. Transition tables need a trigger per event (insert, update, delete) and the name of the column, per table.

**Partitions at once.** Four day slices of the plain table, one after another: 1.65 to 1.90 s; as two pairs at once: 1.13 to 1.49 s.

## Decision

### 1. What a model says

```yaml
sql: |
  select (l.billed_at at time zone 'UTC')::date as day, l.clinic, sum(l.amount) as amount
  from invoice_lines l group by 1, 2
writeMode: replace
incremental:
  by: day
  lookback: 2 days
partition: day
keep: 24 months
```

- **`partition`** is the grain: `day`, `week` (Monday to Sunday) or `month`, cut at midnight UTC, as decision 0019 cuts slices. It needs `incremental.by` to be a `date` or `timestamp` column: a partition is a range of that column. The check refuses it otherwise, with words.
- There is no second column. A partition is where a row belongs, so `by` is a column that says it (a day, an event's time), and the write mode is **replace** (decision 0019 §4: replace the window) or **merge**. Append is already refused with `incremental`.
- **`keep`** (section 7) is optional, and only for a model with `partition`.
- `defineModel` takes the same fields, and the console's settings write them (#528).
- **Keys are unchanged.** Since the table is one Postgres table, a merge key need not name the partition column, and decision 0020's partial index for history (#512) is unaffected.

### 2. The table stays one table

- The derived table is made, evolved, read and carried exactly as decision 0013 says: `id` is its primary key, its unique indexes are what they are, its change trigger is the one every table has. Decision 0019 already gives it an index on `by`.
- Rows whose `by` is null belong to no partition. Only a full refresh writes them (decision 0019 §2), and the grid has no cell for them.
- Turning `partition` on, off, or to another grain changes no rows. The deploy review says what it does to the record (section 5): a new grain starts its records again, from the rows there are.

### 3. Runs by partition

- **An ordinary run** reads decision 0019's window, with its lower bound moved down to the start of the partition that holds it: `[start of the partition of (highest − lookback), run start)`. With replace, the run deletes the rows of those whole partitions and inserts the window's rows, so a partition is never left half written. The deploy review and the docs say that a lookback of 2 days with `partition: month` rewrites the whole month on the 1st and 2nd.
- **A backfill** of a partitioned model is cut into its partitions: the slice is the grain, and asking for another slice is refused, with the grain named. Everything else is decision 0019 §6: oldest first, a failed slice blocks the ones after it, `BACKFILL_SLICES_MOST` holds.
- **Running some partitions** is a backfill of their range: `volvel run <model> --from 2026-03-01 --to 2026-03-03`, and "Run" on a cell or a range of cells in the grid (#529, #530).
- `MODEL_ROWS_MOST` holds per partition. A partition larger than it fails with words that say so and suggest a smaller grain (here a month was 2,123,000 rows, a day 68,500).

### 4. One partition at a time

- Partitions of one model run **one after another**, as decision 0019 runs slices: slice *k* has slice *k − 1* in its `after`. One run of a model at a time (decision 0014 §4) holds, and the queue's lock (`pipelines.ts:315`) and the write's lock (`model-run.ts:463`) stay per model.
- Not in parallel, because:
  - two at once were 1.3 times faster, not 2, and each would take one of the workspace's model runs at once (2 by default, decision 0014 §4), stopping every other model of the workspace for the length of a backfill;
  - a history model (#512) must be written in order;
  - a merge key whose row moves from one partition to another would be written by two runs at once;
  - "inputs changed", schedules and overlap all reason about "the run of this model", and a lock per partition would make each of them ask which.

### 5. The record of each partition

A platform table, beside `model_run`:

| Column | What it holds |
| --- | --- |
| `workspace_id`, `resource_id` | The model, by its resource, so a rename keeps its record |
| `grain` | `day`, `week` or `month` |
| `starts` (date) | The partition's first day. With the above, the primary key |
| `status` | The last run that wrote it: `succeeded`, `failed`, `tests_failed`, `cancelled`; or `waiting`, `queued`, `running` while one is going |
| `model_run_id`, `pipeline_run_id` | That run (`on delete set null`: runs are pruned, the record stays) |
| `rows` | Its rows after the last successful write |
| `succeeded_at`, `finished_at` | When it last succeeded, and when its last run ended |

- **Written by the runner**, in the platform database, in the transaction that records a model run's end: one row for each partition the run's window covered. The rows are counted in the run's own transaction after the write, through the index on `by` (`select <partition of by>, count(*) … where by in the window group by 1`): 0.2 s for 122 days of the 50,000,000-row table. A model run that starts sets its partitions `queued` and then `running`, so the grid shows what is going.
- **A cell's state** is its record: succeeded, failed, tests failed, cancelled, waiting, running. A partition with rows and no record (rows from before `partition` was set, from a full refresh, or copied by a clone or an import) is **"Built, no record"**, counted from the table when the grid asks for it. A partition with neither is **never run**.
- **Not stale** (section 6). The model's row in the grid carries "Inputs changed since its last run" from the change marks (decision 0014 §5), and its freshness, as today.
- **Read** by `GET …/models/<path>/partitions?from=&to=`, at most 366 partitions a request, newest first. The grid (#529) pages a day grain by month; a week or month grain shows two years.
- **Kept** while the model is deployed with the same grain. Removed with the model, when the grain changes, and below `keep`. Not pruned with runs: it is one row per partition, 730 rows for two years by day.
- **Clone, export and import** carry it as they carry run history (`export: "history"`, `tenancy/tables.ts`), so a copy without history shows "Built, no record" for every partition with rows.

### 6. Which partitions are stale: only the watermark

- The platform does **not** work out which partitions of a model an input's change touched. An input's rows map to the output's partitions through the tenant's SELECT: a late invoice line touches its own day, a customer's new region touches every day the customer bought. No mark on the input can tell which, short of running the SELECT.
- Measured anyway: a mark of the days an input's statement changed costs 15 to 30% on a bulk write with transition tables, and double with a row trigger, and would need the input's column named per table.
- So a run reads its window (decision 0019) and rewrites the partitions it covers. Late rows within the lookback are read again. A change older than that (a correction to last March) is made by a **backfill of its range**, which a person asks for from the grid or the CLI.

### 7. Keeping only recent partitions

- `keep: <n> days | weeks | months`. Each run of the model, in its transaction and under its lock, first deletes the rows whose `by` is before the first day of the oldest partition kept, then writes its window. Measured: a day's rows go in 26 ms, a month's in 2.8 s. The rows deleted are counted in the run's `deleted`, and the records of those partitions are removed.
- A backfill of a range before what is kept is refused, with the first day kept.
- **The deploy review says it** whenever `keep` is added or shortened: *"The next run deletes the rows before 1 December 2024: about 4,200,000 rows."*, from the count by partition. This is the model's own setting, as a table's retention would be: a deploy itself still never drops data (decision 0013), and removing `keep` deletes nothing further.

### 8. What does not change

- The derived table, its rules, query views, clone, export, import, promotion and dedicated databases: decision 0013, unchanged.
- The change mark: one statement trigger per table, unchanged.
- The queue, its locks and the per-workspace limit: decision 0014, unchanged.

### 9. When to look at Postgres partitions again

When a single model's table is past a few hundred million rows, or `keep` deletes become the long part of runs, or the lake (#514, decision 0022) is decided. Physical partitions would then need, from what was measured here: a primary key of `(id, <by>)` and every unique key widened by `<by>`; the `relkind = 'p'` parent in the change-mark repair, and a mark written by hand for a detach or drop; partitions made ahead and a default partition for rows outside them; `restoreStructure` and the deploy making the parent; and `delete … where by in partition` kept as the write, since a truncate or a swap makes readers wait for the run.

## Consequences

- No new Postgres object per partition, no change to the primary key, keys, change marks, clone, export or import.
- One new platform table, `model_partition`, written by the runner, read by the grid.
- A partitioned model rewrites whole partitions, so its lookback in practice rounds up to the grain. The docs say so.
- Letting old partitions go costs a delete (2.8 s a month at 2,000,000 rows a month) where a drop would cost milliseconds. Done a day at a time by each run, it is 26 ms.
- The grid cannot say "stale" per cell. It says when a partition was last built, by which run, and whether the model's inputs have changed since its last run.
- A table whose rows are written out of day order (one full read of a large SELECT) is slower to rewrite by day: 6 to 8 s a day scattered, against 0.4 s in day order. A first fill by backfill, oldest first, writes in day order.

## Rejected

| Alternative | Why not |
| --- | --- |
| Postgres partitions for derived tables | Writes and reads by day no faster than a table in day order (above); reads by ID 14 times slower; the primary key, merge keys and unique columns must all include the partition column; a row with no partition fails the write; a detach, drop or partition truncate sets no change mark; partitions must be made ahead, by deploy, run, import and clone. The one gain is retention (18 ms against 2.8 s a month) |
| Rewriting a partition by truncate, or by building a new one and swapping it in | Faster (21 s and 13 s against 15 to 27 s a month), but a reader waits for the whole run, tests included (3.0 s measured), and creating, detaching and truncating a partition all wait for every reader. Decision 0012 rejected both for the same reason |
| Physical partitions only for models that ask | Two kinds of derived table, each path that makes or copies a table learning both, for a gain only retention measured |
| Partitions of one model in parallel, with a lock per partition | 1.3 times faster for two; takes the workspace's model slots; history order; keys moving between partitions; every trigger and overlap rule would have to say which partition (section 4) |
| Stale partitions from a row trigger on inputs | Twice the cost of a bulk write, a log row per row, and the input's rows still do not say which output partitions they touch |
| Stale partitions from transition tables | 15 to 30% on bulk writes, a trigger per event and a named column per input, and the same mapping problem |
| A partition column apart from `incremental.by` | A run's window and its partitions would be on two columns, and a cell would be partly written by a run |
| The grid read from `model_run` alone | Runs are pruned (`retention.ts:253`), and the grid would forget what was built |

## Open for the owner

1. **Physical partitions or slices.** Recommended: slices only, as above. The alternative is Postgres partitions for models with `partition`, about a week more of work (#525), for faster retention.
2. **Parallel partition runs.** Recommended: no, one after another.
3. **"Stale" in the grid.** Recommended: no per-partition stale state. Cells show succeeded, failed, tests failed, cancelled, waiting, running, "Built, no record" and never run; the model's row shows "Inputs changed since its last run". The alternative is a per-input column named by the tenant and transition-table triggers, which can only ever hint.
4. **`keep` on a model.** Recommended: allowed with `partition`, deleting at each run, said in the deploy review. The alternative leaves retention to 0.13 (#415).
5. **Grains offered.** Recommended: day, week and month, as decision 0019's slices.
