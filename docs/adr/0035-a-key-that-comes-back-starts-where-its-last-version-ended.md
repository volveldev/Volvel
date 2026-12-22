# Decision 0035: a key of a history that comes back starts where its last version ended

Status: **accepted**, 2026-12-22.
Date: 2026-12-22.
Prompted by: #1069 and #1070, part of 0.15.0.
Changes: decision 0020 §3, §5 and §6, as said below.

## Summary

A history dated by a column (`history: { at: changed_at }`) opened the new version of a key that came back at the row's `at`, whatever the versions before it said. A key that left the SELECT, was closed, and came back unchanged had two versions that were both true for all of the first one. "What was true at a moment" gave two rows.

1. **The new version of a key that comes back starts at the later of its `at` and the moment its last version ended.** So one version of a key is true at every moment.
2. **A change is early only if it is not after its version's own date**: the earlier of the version's `at`, as its row holds it, and its start. A change that is not early, but would start where the current version starts, is made in place.
3. **A key given twice is found before anything is written**, also when neither row would open a version.

## What it changes in decision 0020

| Where | It said | Now |
| --- | --- | --- |
| §5 | "A new key's `valid_from` is its `at`." | A key the table holds no version of starts at its `at`. A key that has closed versions starts at the later of its `at` and its highest `valid_to` |
| §6 | "A key that comes back after it was closed opens a new version, as a new key does." | It opens a new version, from the time above |
| §5 | "A change dated at or before the version it would close (`at <= valid_from`) cannot be placed" | It is refused when its `at` is not after the earlier of the version's own `at` and its `valid_from`. For a version that starts at its `at`, that is the same rule |
| §3 | A change closes its version and opens another | It does when its `at` is after `valid_from`. Otherwise, if it is not early, `vx_placed` writes every value and `at` on the current version, and counts it as changed in place |
| §3 | `vx_open` reads the new keys with `not exists` | With `at`, `vx_new` holds the new keys, `vx_last` their highest `valid_to`, and `vx_open` joins the two |
| §3, §5 | A repeated key was found by the partial unique index, when two versions of it were opened | `vx_repeated` counts the keys given more than once, as `vx_empty` counts the empty ones. Past zero, nothing is opened, the run fails and names them |

## What follows

- **An `at` far in the past** changes nothing that is recorded. A row dated 2020, whose key was closed today, comes back from the moment it was closed today: the history then shows no gap, though the SELECT did not give the key in between. The history says what each run saw, and the row's own date says it was true all along.
- **An `at` after the key was closed** is the start, and the time between is a gap: the key was gone.
- **Without `at`**, a version starts at the run's time, which is always later. Nothing changes.
- **A change to a key that came back can be dated before its version starts.** The key was closed at 22:05 and came back with a date of 2020. A change of today, dated by a day, is dated 00:00. Nothing is wrong in the source, and to refuse it would stop the whole model for one row. It is after 2020, so it is not early. It would start at the later of 00:00 and 22:05, where the current version starts, so that version takes the new values in place. **The values it held since the key came back are then not kept as a version.** The other way would keep a version that lasted no time.
- **The same holds for every version that starts later than its own `at`**, not only for a key that came back. The rows of a merge that became a history are valid from the deploy (decision 0020 §10), and their `at` is usually older. A change dated between the two was refused. It now replaces the values, and the old ones are not kept.
- **Why the earlier of the two.** The version's own `at` can be empty: a renamed column is a new column of the table. Then only the start is known. It can also be later than the start, in a version written while `history.at` was another column. To judge by the own `at` alone would refuse changes that are accepted today. By the earlier of the two, no change is refused that `valid_from` alone would accept.
- **A renamed `at` forgets the older date of a version that a key came back with.** Until that version changes, it is judged by its start, as before this decision.
- **A change with the same `at` as its version is refused**, as before, also for a key that came back. With a date column, that is a second change on one day.
- **Two rows of one key, both as the current version is**, used to change its untracked columns in place from one of the two, and Postgres picked which. The run now fails, as a merge's does.
- Versions already in a table are not changed. A key with two versions true at one time keeps them. It can get one more: a change dated before the old version ended closes the current one at that date and opens another, which overlaps the old one too. A person who needs a history without overlaps deploys the model at a new path. The new table starts its history again.

## Cost

Measured on the parts of the statement that changed, not on a whole run, on a table of 3,000,000 versions, 1,000,000 of them current:

| The SELECT gives | Before | Now |
| --- | --- | --- |
| 1,000 rows, no new key | 10 ms | 5 ms: `vx_last` is not run |
| 1,010 rows, 10 new keys | 6 ms | 0.39 s |
| 1,010,000 rows, 10,000 of a closed key | 1.0 s | 2.0 s |

A run that opens a new key reads the whole table once to find its last version, because no index holds the closed versions. That cost grows with the table, also for a small window. An index on the key would remove it, and would be written at every change: not worth it at this size. Without `at`, only the check for repeated keys is added.

## Rejected

| Alternative | Why not |
| --- | --- |
| Judge a change by the version's start alone | A key that came back today would refuse every change dated earlier today, and stop the model |
| Refuse a key that comes back with an old `at` | A row restored in the source is common, and has nothing wrong to correct |
| Open the last version again | The time the key was gone would be lost, and a changed row needs a new version anyway |
| Look up each new key's last version on its own | No index holds the closed versions, so each key would scan the table |
| Close a key that is gone at its `at` | Its row is not given, so no `at` says when it went |
