# Decision 0019: an incremental model reads a window of its own column, and a backfill is a run in slices

Status: **proposed**, 2026-12-05. For the owner to accept.
Date: 2026-12-05.
Prompted by: #511, part of 0.11.0 (#413).
Builds on: decision 0012 (a model's write), 0013 (a derived table), 0014 (model runs). Keeps 0012's rule: the platform writes, the tenant writes only the SELECT, and no text a tenant typed is spliced into the platform's part.

## Summary

In 0.10 every run of a model reads every row of its inputs. An **incremental** model reads only a window: the rows whose value in one column is past the highest value its table already holds, less a lookback for rows that arrive late. A **backfill** runs a model over a chosen range, one slice after another.

1. **The watermark is a column the SELECT gives**, so a column of the derived table: `incremental: { by: changed_at, lookback: 1 day }`. Its type is a timestamp, a date or an integer.
2. **The platform places the window**, between the tenant's SELECT and the cap on rows: `select * from (<checked select>) as vx_q where vx_q."<by>" >= $1 and vx_q."<by>" < $2 limit <most + 1>`. The bounds are bound values. The column's name comes from the catalog, quoted. The tenant writes no placeholder, and a model's SQL still takes no parameters.
3. **Postgres moves the window into the SELECT** when it can. When `by` passes an input's column through, an index on that column serves it: 4 ms against 237 ms for the same model reading all rows of 5,000,000. When `by` is worked out (`date_trunc`, a cast) the window is applied before grouping, but every row is read. The deploy review says which it is.
4. **The watermark kept is the highest value of `by` in the derived table**, read in the run's transaction. Nothing else is stored, so a clone, an import or a restore carries it with the rows.
5. **The window is `[highest − lookback, run start)`**: the lower bound included, so rows with the same value are read again rather than lost; the upper bound fixed when the run starts, so a value in the future waits for its time.
6. **Incremental works with merge and with replace**. A merge merges the window's rows by its key. A replace replaces the rows of the window: it deletes the rows whose `by` is in the window and inserts the window's rows. **Append is refused**: a lookback adds the same rows again (measured: 25 of 48 rows twice after one run).
7. **A full refresh** is a flag on a run. It reads every row and writes as a replace of the whole table.
8. **A backfill is one pipeline run with a range**, cut into day, week or month slices. Each slice is a model run with its own window, oldest first, one after another for a model. A failed slice blocks the slices after it. A retry runs the slices that did not succeed.

## Context

| Fact | Evidence |
| --- | --- |
| The tenant's SELECT is wrapped in one place, with the cap inside the wrap: `(select * from (<checked>) as vx_q limit most+1) as vx_m` | `apps/control-plane/src/kernel/data/model-run.ts:338` |
| A model's SQL may not use parameters today: "A model is given nothing when it runs" | `packages/sql/src/models.ts:207-211` |
| The walk counts `$n` parameters, and queries bind them | `packages/sql/src/parse.ts:295-298`, `kernel/data/query/parameters.ts` |
| A SELECT may not name `id`, `created_at` or `updated_at`; they are the platform's columns | `kernel/data/derived.ts:30` |
| A column's type is one of `bigint` (integer), `double precision`, `timestamptz` (timestamp), `date`, and others | `kernel/data/apply.ts:26-40` |
| A run's transaction sets `TimeZone` to UTC, a statement timeout and a lock timeout, then takes the advisory lock on the table | `model-run.ts:451-470` |
| Tests on append and merge look at the rows this run wrote: `vx_t.updated_at = now()` | `model-run.ts:660` |
| A pipeline run makes one model run per model, keyed by its path; `after` lists the model runs each waits for; retry picks models by path | `kernel/pipelines.ts:199-225`, `:480-550` |
| One run of a model at a time: a try-lock per model at queueing, and the write's advisory lock | `pipelines.ts:312-334`, `model-run.ts:461-470` |
| `pipeline_run` has no range; `model_run` has no window | `packages/db/migrations/0123_pipeline_run.sql`, `0122_model_run.sql` |
| An extract reads its source in one `repeatable read` snapshot and reads `max(<watermark>)` first, in it | decision 0018 (#510, proposed) |
| `MODEL_ROWS_MOST` is 1,000,000 by default | decision 0012 §6 |

### What was tried

On the dev Postgres (18), in a database of its own: 5,000,000 orders over two years and 2,000 customers, with the platform's layout (`ws_<ws>` tables with `c_` columns, row rules on `vx.claim()`, the inputs rewritten to subselects over the tables as decision 0012 §2 says). Each SELECT ran as a login role standing for the data role, under a claim of `{"all": true}`, as a prepared statement with the bounds bound and planned with their values (as `pg` does with an unnamed statement). The window was one day, 7,307 orders. Times are the better of two runs.

**Where the window goes.** Three places were tried: none (today), outside `vx_m` (after the cap), and on `vx_q` (before the cap).

- **Outside `vx_m`** returned **0 rows** in 277 ms: the cap took the first 1,000,001 rows of the whole read and the window found none in them. A filter after a `limit` is not moved below it, and gives a different answer. Rejected.
- **On `vx_q`**, by the shape of the SELECT:

| SELECT | All rows (today) | Window, no index | Window, index on the input's column |
| --- | --- | --- | --- |
| Rows of orders joined to customers; `by` is `o.updated_at as changed_at` | 237 ms (stops at the cap) | 286 ms, 5,000,000 read | **4 ms**, 7,307 read, index scan |
| Grouped by the raw column | 1,773 ms | 235 ms | **4 ms** |
| `union all` of two reads of orders | 217 ms | 592 ms | **5 ms**, each arm by index |
| A CTE (not materialized) | 88 ms | 212 ms | **4 ms** |
| Daily totals; `by` is `(o.ordered_at at time zone 'UTC')::date as day` | 1,941 ms | 679 ms | 629 ms, 5,000,000 read: no index serves a worked-out value |
| Daily totals; `by` is `date_trunc('day', o.ordered_at)` | 1,992 ms | 846 ms | 767 ms, 5,000,000 read |
| Daily totals over a derived table that keeps `day` as a column, indexed | 1,234 ms | | **3 ms**, 7,112 read, bitmap scan |
| `row_number() over (partition by customer …)` | 2,490 ms | 3,268 ms | 2,984 ms: the window is applied after the window function, 5,000,000 read |
| `distinct on (customer)`, or the tenant's own `order by … limit` | | | Applied after them, as it must be: 0 rows, and all read |

  The row rules did not stop the window reaching the index: `>=` and `<` on a timestamp are leakproof. With `enable_seqscan` off, `explain` shows where the window landed: in an index condition, in a scan's filter, or in a filter above the SELECT (a `Subquery Scan` over a `WindowAgg`). Those are the three things the deploy review can say.

**Aggregates and the place of the window.** Ten rows of 10 on 2026-12-04, written on the 4th; the daily total kept, 100; then one late row for the 4th, written on the 5th. A window on the input's change time (`where e.updated_at >= '2026-12-05'`, which is what a tenant's placeholder or a filter on the input's scan does) merged the day's total as **10**: a part of the day replaced the whole. A window on the SELECT's `day` merged **110**, the true total. A window on the SELECT's own column reads whole groups.

**Late rows and ties.**

- **Ties.** A row at 10:00, a run, a second row at 10:00, a run. With the lower bound excluded (`>`), the second run read nothing: 2 rows in the input, 1 in the table. With it included (`>=`), the second run wrote 1: 2 and 2. Reading the row at the bound again is harmless under merge.
- **A writer still open.** One session inserted a row (its `updated_at` is its transaction's start) and kept its transaction open 3 s. A second session inserted and committed a row 1 s later. A run then wrote the second row, so the highest value was a second past the first row's. After the first session committed, a run with no lookback wrote **0**: the first row was lost. With a 10-second lookback it wrote 1. An integer from a sequence does the same: the open transaction's ID (5) was lower than the committed one (6).
- **Append and a lookback.** 48 rows over two days; an append run; a second run with nothing new and a lookback of a day appended **25 rows again**: 73 in the table, 25 IDs twice.
- **A value in the future.** A row dated a year ahead, with no upper bound: the highest value jumped a year, and the next run's window (a year ahead, less two days) missed a row written that minute. With the upper bound at the run's start, the future row waited and the row of that minute was read.

**Writes.**

| Write | Rows | Time |
| --- | --- | --- |
| The first run of the rows model, no window | 5,000,000 | Over `MODEL_ROWS_MOST`: fails |
| A month's slice, merge (index on the input) | about 215,000 | 8.4 to 13.0 s |
| The same slice again, nothing changed | 0 written | 6.6 s |
| An ordinary run: from the highest less two days, to the run's start | 6 days' rows | 1.6 s |
| The same, nothing new | 0 | 0.42 s |
| A day's slice | 1 day | 0.35 s |
| `max(changed_at)` on the derived table, indexed | | 2.7 ms |
| Daily totals: replace the window of 8 days (delete, then insert) | 32 | 45 ms |
| Daily totals: merge the same window | 32 | 67 ms |

## Decision

### 1. What a model says

```yaml
sql: |
  select o.id as order_id, o.updated_at as changed_at, o.amount, c.region
  from orders o join customers c on c.id = o.customer
writeMode: merge
mergeKey: [order_id]
incremental:
  by: changed_at
  lookback: 1 day
```

- **`by`** is a column the SELECT gives, so a column of the derived table. Its type is `timestamp`, `date` or `integer`. A `number`, text or any other type is refused by the check, with the types it takes. Since `updated_at` is the platform's own name (`derived.ts:30`), an input's `updated_at` is given a name of the tenant's: `o.updated_at as changed_at`.
- **`lookback`** is how far below the highest value a run reads again: a duration (`6 hours`, `2 days`) for a timestamp, days for a date, a number for an integer.
- `defineModel` takes the same `incremental` object. The console's "Reads" setting (#528) writes it.

Why a column of the SELECT, and not a column of an input:

- **The platform can place it without splicing.** The derived table's columns are in the catalog, so the window is the platform's own text over a name it quotes. A window on an input's column would have to go inside the tenant's SELECT: either as a placeholder the tenant types, or by the walk rewriting the input's subselect.
- **It reads whole groups.** A window on the grouped column gives the true total of a day. A window on an input's change time merges part of a day over the whole (measured above).
- **It is where an index serves it** whenever `by` passes an input's column through, which is the common case for rows models, and for every model that reads another model's table with the column kept.

### 2. The statement

The platform builds the window between the SELECT and the cap (`model-run.ts:338`):

```sql
(select * from (<checked select>) as vx_q
 where vx_q."<by>" >= $1 and vx_q."<by>" < $2
 limit <most + 1>) as vx_m
```

- `$1` and `$2` are bound values, typed as the column. Neither bound, nor the column, is text a tenant typed.
- An integer `by` has no upper bound in an ordinary run: the statement's snapshot is the upper bound, and `and … < $2` is left out of the platform's text.
- The first run, and a full refresh, have no window: the statement is today's.
- The window goes **before** the cap, so `MODEL_ROWS_MOST` counts the window's rows. A window after the cap reads the wrong rows (measured: 0 of 7,307).
- The rebuilt SELECT is checked again on every run, as decision 0012 §1 says. A model's SQL keeps taking no parameters (`models.ts:207`).
- Rows whose `by` is null are in no window. Only a full refresh reads them. The editor's sentence and the docs say so.

### 3. The watermark and the window

- **What is kept** is the highest value of `by` in the derived table. The run reads it in its own transaction, after the advisory lock and before the write: `select max("<by>") from <table>`. The platform keeps an index on `by` (made and reconciled as the merge key's is, `apply.ts:1162`), which also serves a replace's delete and the models that read this table. The value is also recorded on the model run, for people; the record is never read back to start a run.
- **Lower bound:** that value less the lookback, **included**. Rows at the bound are read again, which merge and replace make harmless. An empty table has no lower bound: its first run reads every row.
- **Upper bound:** fixed when the run starts, **excluded**. For a timestamp, the transaction's `now()`; for a date, the day after today in UTC (runs set `TimeZone` to UTC). A row whose `by` is later waits until its time has passed: a future value never moves the watermark past rows still to come.
- **Rows that arrive late** are rows written after a run with a `by` lower than the highest value it kept: a transaction still open when the run read (its `updated_at` is when it began), a sequence number taken before a higher one was committed, an event that reached the system late. The lookback is the time they are given. It must be longer than the longest transaction that writes the input: a row request stops at 15 s, a model run at `MODEL_STATEMENT_TIMEOUT_MS` (5 minutes). A row later than the lookback is read by the next full refresh or a backfill of its range.
- **Inputs changed** (decision 0014 §5) still starts the run. The run then reads its window.

### 4. Write modes

| Mode | With `incremental` | Late rows and repeats | Rows gone from the input |
| --- | --- | --- | --- |
| merge | Merges the window's rows by its key (decision 0012 §3) | Updated in place, counted as updated | Stay |
| replace | **Replaces the window**: `delete from <table> where "<by>" >= $1 and "<by>" < $2`, then the insert, in the one transaction | Deleted and written again | Gone, within the window |
| append | **Refused** by the check | A lookback adds them again | Stay |
| history (#512) | As merge, by key; decision 0020 | | Not seen: absence in a window means nothing |

- Replace by window is right when `by` says where a row belongs and never changes for it: an order's day, an event's time. When `by` is a change time, a row whose value moves on would be left behind at its old value and added again at the new one; such a model is a merge. The editor's sentence says which to choose (#528).
- Tests look at the rows this run wrote (`vx_t.updated_at = now()`), as today: a replace by window inserts every row of the window, a merge writes the changed ones.

### 5. Full refresh

- **A flag on a run**: `full` on `POST …/models/run`, `volvel run <model> --full-refresh`, and "Run a full refresh…" in the console's Run menu. It reads with no window and writes as a replace of the whole table, whatever the mode: rows the SELECT no longer gives are gone, and every row gets a new ID (decision 0012 §3). For a history model, decision 0020 says what it does.
- **The first run** of an incremental model is a full read, written by its mode.
- **Past the cap** (the first run of a large model, or a full refresh of one), the run fails and says what to do: *"A full read gives more than 1,000,000 rows. Backfill the model in slices from its first day instead."* Measured: the first run of the 5,000,000-row model fails; a month's slice writes in 8 to 13 s.
- **The deploy review** says, per model: incremental turned on (the next run reads from the table's highest value); turned off (the next run reads every row); `by` changed or the SQL changed (the rows already there were made by the old SQL, and only the window will be made by the new one: a full refresh or a backfill is offered); the write mode changed to or from replace.

### 6. Backfill

- **A backfill is one pipeline run** with a range and a slice: `from` and `to` (dates, both included), and `slice` of `day`, `week` (Monday to Sunday) or `month`. `volvel run <model> --from 2026-03-01 --to 2026-03-31 [--slice day] [--downstream]`, and the same fields on `POST …/models/run`. Slices start at midnight UTC; the first and last slices are cut to the range.
- **Only an incremental model with a timestamp or date `by`** can be backfilled. Others are refused with words: a full model reads everything anyway, and an integer has no days.
- **Each slice is a model run** whose window is the slice: `[slice start, slice end)`, with no lookback. Its rows, tests, cap and write are those of any run: `MODEL_ROWS_MOST` holds per slice.
- **Order:** oldest first. Slice *k* of a model waits for slice *k − 1* of the same model (its `after`). So one run of a model at a time (decision 0014 §4) holds without a new rule, and the queue's lock per model is kept as it is.
- **A failed slice** (failed, tests failed, cancelled) keeps its own window's previous rows, since its transaction rolled back. The slices after it are Blocked, as a model that reads a failed one is. A history table (#512) must be written in order, and one rule is simpler to say than two.
- **Downstream** (`--downstream`): an incremental model that reads a backfilled one runs the same slices, on its own `by`; its slice *k* waits for slice *k* of each model it reads and for its own slice *k − 1*. A model that is not incremental runs once, after the last slice of everything it reads.
- **The most slices** a backfill may have is an instance setting, `BACKFILL_SLICES_MOST`, default 366: a year by day. The request is refused past it, with the number. The console says how many model runs a backfill will make before it starts (#530).
- **The watermark after a backfill** is still the table's highest value, so a backfill of old months does not move it, and a first fill by backfill leaves the next ordinary run reading from where it stopped.

### 7. Records

`pipeline_run` gains:

| Column | What it holds |
| --- | --- |
| `full_refresh boolean not null default false` | The run read everything |
| `range_from date`, `range_to date` | A backfill's range, both days included, as asked |
| `slice text` (`day`, `week`, `month`) | A backfill's slice |

`model_run` gains:

| Column | What it holds |
| --- | --- |
| `window_from text`, `window_to text` | The bounds it read, as Postgres writes the column's type; null for no bound |
| `watermark text` | The highest value of `by` after its write |
| `slice integer` | Its slice in a backfill, from 0; null otherwise |

- A pipeline run may then hold several model runs of one model, one per slice. `startPipelineRun` keys them by path and slice, not by path alone (`pipelines.ts:199`), and the run page lists a backfill's slices of a model together.
- **The run log** shows one row per pipeline run, as today, with its range: "Backfill, 1 to 31 March 2026, by day". A full refresh says "Full refresh".
- **The run page** shows, per model run: "Read `changed_at` from 3 Dec 19:00 to 5 Dec 20:00. Highest kept: 5 Dec 19:58." A backfill shows its slices as a strip with done, failed and waiting counts (#530).

### 8. Retry

- A retry of a pipeline run copies its range, slice and `full_refresh` to the new run, which says which run it retries (`retry_of`), as today.
- `only: "failed"` takes the model runs that failed, failed their tests, were blocked or were cancelled, **with their slices**: a backfill's retry runs only the slices that did not succeed, and those of the models downstream of them.
- `model` with `slice` retries one slice.
- An ordinary incremental run's retry reads its window again, from the table's highest value as it is then: a failed run wrote nothing, so it is the same lower bound, with a later upper bound.

### 9. Extracts

An extract (decision 0018) says `incremental` in the same words, with `by` a column of the source table that the extract copies. The worker's reader places the window in its own fixed SQL with bound values. The lower bound is the derived table's highest value less the lookback, given in the task. The upper bound is the `max(<by>)` the reader reads first in its snapshot, included, since nothing past it is in the snapshot. Deletes at the source are seen only by a full refresh, as decision 0018 says. Backfill and full refresh are the same flags.

## Consequences

- A large model that grows by a day reads a day: 4 ms instead of every row, when `by` is an input's column and that column is indexed. The docs say to index it, and the deploy review says when no index can serve the window.
- An aggregate by a worked-out day still reads every row of its input each run, though it groups only the window's (629 ms against 1,941 ms here). The way to make it fast is two models: one keeps the rows with `day` as a column, and the totals read that table (3 ms). The docs say so.
- No text a tenant typed joins the platform's part; the only new values in a statement are bound. A model's SQL still takes no parameters.
- The watermark needs no store of its own and survives clone, import and restore, at the price of one indexed `max` per run.
- A derived table of an incremental model gains an index on `by`.
- A pipeline run can hold hundreds of model runs. The advance step reads them all in one transaction (`pipelines.ts:277`), so #524 measures a 366-slice backfill's advance.
- One new instance setting, `BACKFILL_SLICES_MOST`. The lookback is the model's own.

## Rejected

| Alternative | Why not |
| --- | --- |
| The window outside `vx_m` | After the cap: it reads the first 1,000,001 rows of everything and filters those (0 rows of 7,307, measured), and Postgres never moves a filter below a `limit` |
| Placeholders the tenant writes (`where o.updated_at >= $1`, bound by the driver) | Allowed by decision 0012, since nothing is spliced. But a placeholder on an input's change time merges part of a group over the whole (10 for 110, measured). Each model must remember to write it, and nothing can check it is in the right place. A full refresh needs a second meaning for it. Kept for later, if a model is found that only it can make fast |
| The walk adds the window to an input's subselect | Same wrong totals for groups. And the walk would decide what a tenant's SELECT means |
| Keep the watermark in the model run's record | A clone, import or restore copies the rows but not the runs, and the next run would read from the wrong place. The table's own highest value is always true |
| Keep the upper bound of the window read as the watermark | When a run reads nothing, it moves the watermark past rows still in open transactions. The highest value written never passes a row the table has not seen |
| Lower bound excluded (`>`) | Rows with the same value written after a run are lost (measured) |
| No upper bound for times | One value in the future moves the watermark past every row still to come (measured) |
| Upper bound at the start of the oldest transaction still open | Exact for columns stamped with a transaction's time, without a lookback. But it needs `pg_read_all_stats` on the data store, and is wrong for event times from a source. The lookback covers both with one rule |
| Incremental append | A lookback adds the same rows again (25 of 48, measured). With no lookback it loses the rows of open transactions (measured) |
| Many pipeline runs for a backfill | A range would be many rows in the run log, many retries and many cancels |
| Slices of one model in parallel | Against one run of a model at a time (decision 0014 §4), and a history table must be written in order. Parallel slices are #513's question, with partitions |
| Run downstream once after all slices | A downstream model's window is its own `by` at its highest value: rows rewritten in an old month would not be in it |

## Open for the owner

1. **Incremental with append.** Recommended: refused (above). The alternative allows it with no lookback, and says that rows of open transactions can be missed.
2. **The default lookback.** Recommended: 1 day for a timestamp or a date. An integer has no default and must say one, since nothing tells how late its rows come.
3. **Slices offered, and the most.** Recommended: day, week and month; at most 366 slices, an instance setting.
4. **A failed slice.** Recommended: the slices after it are Blocked, and a retry runs them. The alternative goes on with the next slices of a merge model, and stops only a history model.
5. **Replace with incremental replaces the window.** Recommended as in section 4. The alternative refuses replace with incremental, and leaves merge (and history) as the only incremental modes.
