# Decision 0034: a row whose `by` is in the future waits for its time, in every read of an incremental model

Status: **accepted**, 2026-12-22.
Date: 2026-12-22.
Prompted by: #1068, part of 0.15.0.
Changes: decision 0019 §2, §3, §5, §6 and §9, as said below. Builds on: decision 0012 (a model's write), 0020 (history), 0021 (partitions).

## Summary

One appointment dated a year ahead stopped an incremental model for good. The first run read every row with no upper bound, so the appointment became the table's highest value, and every window after it began a year ahead and was empty.

1. **Every read has the same upper bound**, when `by` is a time or a day: the run's start, excluded (for a day, tomorrow in UTC). An ordinary run had it. A first run, a full refresh, a slice of a backfill and an extract now have it too.
2. **The highest value counts only rows whose time had come when they were written**: `by < updated_at`. A table that already holds rows to come goes on from the right place at its next run.
3. **The rows to come that a table already holds**: a replace, and a history dated by `by`, take them out at their next run, and each comes back when its time does. A merge keeps them until a full refresh.
4. **An integer has no now.** Nothing waits, and the highest integer is where the next run starts, as before.

## What it changes in decision 0019

| Where | It said | Now |
| --- | --- | --- |
| §2 | "The first run, and a full refresh, have no window: the statement is today's." | They have no lower bound. Their statement ends in `where (vx_q."<by>" < $1) is not false`. The words keep a row whose `by` is empty, which only a full read reads. For an integer it is as it was |
| §3 | What is kept is `select max("<by>") from <table>` | The same, of the rows with `"<by>" < now()` and `"<by>" < updated_at`. For a day: before tomorrow, and not after the day of `updated_at`, both in UTC |
| §5 | A full refresh reads with no window | It has the upper bound |
| §6 | A slice's window is `[slice start, slice end)` | It ends at the run's start when that is earlier. A slice whose days are all to come is empty and succeeds |
| §9 | An extract reads to "the `max(<by>)` the reader reads first in its snapshot, included" | It reads to the moment the platform asked for the read, excluded. That is before the snapshot, so a row between the two is read by the next run. An integer's is as it was |

`model_run.window_to` holds the upper bound of a full read too; `window_from` stays empty for one.

## Why `by < updated_at`

`max(by) where by < now()` repairs a stuck table only while its rows to come are still to come. Say that a table was written on the 1st with a row dated the 10th, and stopped there. On the 20th the row is in the past and is the highest value before now. A run would start from the 10th, and the rows of the 2nd to the 9th would never be read.

A run at time *U* reads every row from its lower bound to *U*, and writes `updated_at = U`. So a row with `by < updated_at` proves that a run read up to its `by`. A row with `by >= updated_at` was written ahead of its time, and proves nothing about the rows before it, whatever the date is now.

`updated_at` is the platform's own column, so nothing new is stored, and the rule stays "read from the table's own rows" (decision 0019, Rejected: a record beside it).

| What happened to the table | `updated_at` | What a next run starts from |
| --- | --- | --- |
| A clone with data | Copied with the row | As in the table it was copied from |
| An export and import, and a tenant moved to a database of its own by them | Carried with the row | The same |
| A restore of the database | As it was | The same |
| A full refresh | The refresh's time, on every row | The highest `by` before the refresh |
| A backfill of old days | The slice's time, on the rows it wrote | Still the table's highest value: old days are below it |
| A model made incremental | The time of its last full write | The highest `by` that had come by then |

- A backfill of days past the highest value moves it, as decision 0019 §6 says. The days between are then the person's to backfill.
- **A merge does not write a row that is unchanged**, so a row written ahead of its time keeps its old `updated_at` and never counts, also once its time has come. The window then starts at the highest row that does count. It is longer in days, but holds only the rows since that one that were written ahead: every other row past it would count. No run writes such rows any more, so their number does not grow, and the first new row moves the window past them.
- **When no row counts** (every row was written ahead of its time), the run is a first run: it reads every row up to now. A merge finds the rows by their key, and a replace writes the table again, so nothing is doubled. Nothing is lost either.

**It stays one short read of the index on `by`.** Measured on Postgres 18, on a table of 3,002,000 rows: 1,000 rows held for a time still to come, and 1,000 written ahead whose time had passed, all of them newer than the highest row that counts (the worst place for them).

| Query | Plan | Time |
| --- | --- | --- |
| `max(by)` | Index only scan backward, 4 buffers | 0.02 ms |
| A timestamp, by the new rule | Index scan backward. `by < now()` is in the index condition, so the rows to come are not read; the filter `by < updated_at` passed over the 1,000 | 0.20 ms, 18 buffers |
| A date, by the new rule | The same; the filter passed over 894 | 0.26 ms, 21 buffers |

Read as a role under a row rule on the claim, as a run reads it, the plan is the same: both comparisons are leakproof.

## Rows to come that a table already holds

They were written by a release before 0.15, or before the model read by `by`.

| Mode | At the next run | When their time comes |
| --- | --- | --- |
| replace | They are deleted, in the run's transaction, and counted in its deleted rows. The records of partitions that are still to come go with them | The window reads them from the inputs and writes them once |
| history, with `at` the same column as `by` | Their versions are deleted: they have not begun. A version that one of them closed is current again. Left in, they would fail the run of any key that changes now, as a change dated before its current version (decision 0020 §5) | The window opens the version, from its own date |
| history, otherwise | They stay. Their versions began when a run saw them | Read again by the window, and changed or left by key |
| merge | They stay: their key finds each again, and a row moved to a day that has come is updated in place. A full refresh writes as a replace, and takes them out | Read again by the window, and updated or left by key |
| append | Append is refused with `incremental`, so no window reads a row a second time. A model that is not incremental writes every row at every run, rows to come too, as it did | Nothing to do |

A replace and a history lose a row for good only if the inputs no longer give it when its time comes, and then it never became true.

**Versions to come are found by the index on `by`.** No index holds `valid_from`, and the search runs at every run, so a window looks for `valid_from >= now()` and `by >= now()`. That misses no version written while `by` dated the history: a version begins at the value of its `at` or later, and the write changes `at` in place only for a version that has begun (decision 0035). A row corrected in the input to a day that has come still has its old version, with the old date in both columns. That version goes, and the corrected row opens its own. The two columns can differ only for a version written while `at` was another column. An ordinary run keeps such a version, and a change to its key is refused as dated early. A first run and a full refresh look at `valid_from` alone, and take it out.

**A full refresh of a history** closes the keys the SELECT no longer gives. A key whose row is waiting is still given, so it is not closed. The SELECT is still read once and held once: `vx_all` holds every row, the write takes from it the rows whose time has come, and only a key in no row of `vx_all` is gone. `MODEL_ROWS_MOST` counts `vx_all`.

## An extract

- The control plane sends the upper bound with every incremental read, as `past.before`, which a slice already sent. The readers of Postgres, MySQL and SQL Server are unchanged, and so is the request.
- A first run and a full refresh send no bound, since `by < …` at the source would drop the rows whose `by` is empty. The worker lands every row, and the platform's write leaves out those that wait. The run's snapshot counts every row landed.
- The clock is the platform's database. A source whose clock runs ahead has its newest rows read that much later, and so does one whose times are given in the wrong zone.

## An integer

A number says nothing about time, so a value far too high cannot be told from a right one. It becomes the highest value, and the runs after it read nothing until the numbers pass it. The person corrects the row in the input and runs a full refresh.

## What cannot be repaired

A table that stopped, and whose far date then passed while an older release ran, went on from that date. The rows it skipped in between look like any others that were not read. A full refresh, or a backfill of those days, reads them.

## Rejected

| Alternative | Why not |
| --- | --- |
| `max(by) where by < now()` alone | Skips rows once a held date has passed (above; the tests fail with it) |
| Start from the highest `updated_at` | It passes the rows of transactions still open, as the upper bound of the last window did (decision 0019, Rejected) |
| Start from the last run's record | A clone, an import and a restore copy the rows and not the runs |
| Let a full read keep rows to come, and only mend the highest value | A replace would then hold a row twice when its input moves to a day that has come, and a history would refuse the change |
| Refuse a backfill of days to come | A range by month usually ends after today. Its last slice stops at now |
| Send the bound with an extract's full read | The rows with an empty `by` would be lost, silently, on a worker of an older release |
