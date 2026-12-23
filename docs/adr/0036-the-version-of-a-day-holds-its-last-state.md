# Decision 0036: with a date, the version of a day holds the day's last state

Status: **accepted**, 2026-12-23, by the owner.
Date: 2026-12-23.
Prompted by: #1143, part of 0.15.0.
Changes: decision 0020 §5 and decision 0035 §2, for a `history.at` that is a date.

## Summary

A history dated by a date column refused a second change of a key on one day, and then every run after it, until the source gave the row a later date.

1. **When `history.at` is a date, a change of the day of the current version is made in place.** One version of a key is kept for a day, with the last state of that day.
2. **When `history.at` is a timestamp, two changes at exactly the same time still stop the run.** Two times on one day are two versions, as before.
3. **A change of an earlier day is still refused.**

## What says which change is later

A date has no order inside the day, so the order is that of the runs. The SELECT gives one row for a key: its state when the run reads. The runs of a model go one after another. So what a later run gives is the later state.

- **One run that gives two rows of a key** has no such order. The run fails with `repeated_key`, as before. A SELECT over a log of changes picks the newest row itself, by the log's exact time.
- **A change that comes late.** From an earlier day, it is refused. From earlier on the same day, the date cannot show it: the run takes what the SELECT gives. A SELECT that gives the state of a table, or the newest row of a log, does not give such a row. The window of an incremental model has no upper end before now, so when it holds an older row of a key it holds the newer one too. A backfill reads whole days of `by`. If `by` and `at` come from different clocks, a backfill can read the older row alone, and then writes it.
- **A timestamp at the same time** is different. It should tell two changes apart and does not, which can mean that the wrong column was chosen. The run stops and says so.

## What follows

- **The values of earlier that day are not kept.** A person who needs them dates the history by a timestamp.
- **How often a model runs does not change the last state of a day.** It can change the number of versions: a key that changes and changes back on one day, with a run in between, keeps a version of that day with the values it had before. Without that run there is none.
- **A full refresh of a history** reads every row and writes it as history. After a change in place, the table holds what the SELECT gives, so it changes nothing.
- **The day is the one the SELECT gives.** Its version starts at 00:00 UTC of that day (#1066). A clinic's own day is made in the SELECT.
- **A version with no date in its row**, or with a later one, is dated by the day it began, in UTC.

## Rejected

| Alternative | Why not |
| --- | --- |
| Refuse the second change | One row stops the whole model, and the date is right |
| Open a version at the time of the run | The versions of one table would start by two different clocks |
| Order two changes of a day by `incremental.by` | It says when a row was read or written, not when the change was. A row that goes back would stop the model |
| Do the same for two equal timestamps | It would hide a wrong column |
