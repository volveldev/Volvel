# Decision 0035: a key of a history that comes back starts where its last version ended

Status: **accepted**, 2026-12-22.
Date: 2026-12-22.
Prompted by: #1069 and #1070, part of 0.15.0.
Changes: decision 0020 §3, §5 and §6, as said below.

## Summary

A history dated by a column (`history: { at: changed_at }`) opened the new version of a key that came back at the row's `at`, whatever the versions before it said. A key that left the SELECT, was closed, and came back unchanged had two versions that were both true for all of the first one. "What was true at a moment" gave two rows.

1. **The new version of a key that comes back starts at the later of its `at` and the moment its last version ended.** So one version of a key is true at every moment.
2. **A key given twice is found before anything is written**, also when neither row would open a version.

## What it changes in decision 0020

| Where | It said | Now |
| --- | --- | --- |
| §5 | "A new key's `valid_from` is its `at`." | A key the table holds no version of starts at its `at`. A key that has closed versions starts at the later of its `at` and its highest `valid_to` |
| §6 | "A key that comes back after it was closed opens a new version, as a new key does." | It opens a new version, from the time above |
| §3 | `vx_open` reads the new keys with `not exists` | With `at`, `vx_new` holds the new keys, `vx_last` their highest `valid_to`, and `vx_open` joins the two |
| §3, §5 | A repeated key was found by the partial unique index, when two versions of it were opened | `vx_repeated` counts the keys given more than once, as `vx_empty` counts the empty ones. Past zero, nothing is opened, the run fails and names them |

## What follows

- **An `at` far in the past** changes nothing that is recorded. A row dated 2020, whose key was closed today, comes back from the moment it was closed today: the history then shows no gap, though the SELECT did not give the key in between. The history says what each run saw, and the row's own date says it was true all along.
- **An `at` after the key was closed** is the start, and the time between is a gap: the key was gone.
- **Without `at`**, a version starts at the run's time, which is always later. Nothing changes.
- **A change to a key that came back** is compared with the start of its current version, as every change is (§5). One dated before the key was closed is refused.
- **Two rows of one key, both as the current version is**, used to change its untracked columns in place from one of the two, and Postgres picked which. The run now fails, as a merge's does.
- Versions already in a table are not changed. A key with two versions true at one time keeps them. A person who needs the history without them deploys the model at a new path.

## Cost

Measured on the parts of the statement that changed, on a table of 597,000 versions and a SELECT of 303,000 rows, 6,000 of them new keys and 3,000 of those with a closed version: 0.80 s, from 0.35 s. Both read the table with hash joins, once for the current versions and now once more for the ended ones. Without `at`, only the check for repeated keys is added.

## Rejected

| Alternative | Why not |
| --- | --- |
| Refuse a key that comes back with an old `at` | A row restored in the source is common, and has nothing wrong to correct |
| Open the last version again | The time the key was gone would be lost, and a changed row needs a new version anyway |
| Look up each new key's last version on its own | No index holds the closed versions, so each key would scan the table |
| Close a key that is gone at its `at` | Its row is not given, so no `at` says when it went |
