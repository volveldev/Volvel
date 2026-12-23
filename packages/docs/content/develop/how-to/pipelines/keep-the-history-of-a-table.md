---
title: Keep each version of a row
description: Write a model whose write mode keeps history, so that a change to a row closes its current version and opens a new one, and look up what was true on any day.
subjects: [models, pipelines, tables]
since: "0.11"
---

## Keep each version of a row

By the end you have a model, `practice/clinic_hours`, that keeps every version of each Fernhill clinic's opening hours. When a clinic changes its hours, the next run closes the version that held and opens a new one, so you can look up the hours on any day.

## Before you start

- A tenant repository you can build and deploy, and a dev workspace. This page uses Fernhill (`--tenant fernhill --workspace sandbox`) and its table `clinics`, with the text columns `code`, `opens`, `closes` and `saturday_closes`.
- To deploy: `bundle:write` and `deployment:write`. To run: `model_run:write`.

## Write the model

:::steps
1. Make `platform/practice/clinic_hours.model.yaml`:

   ```yaml title=platform/practice/clinic_hours.model.yaml
   schemaVersion: 1
   body:
     description: "Each clinic's opening hours, every version kept."
     sql: |
       select code as clinic,
           opens,
           closes,
           saturday_closes
         from clinics
     writeMode: history
     mergeKey:
       - clinic
     history:
       track:
         - opens
         - closes
         - saturday_closes
     triggers:
       - type: schedule
         cron: 0 * * * *
         timezone: America/Los_Angeles
     tests:
       - type: not_null
         column: clinic
       - type: unique
         columns:
           - clinic
   ```

   - `writeMode: history` keeps each version of a key's row. Volvel adds three columns to the table: `valid_from`, `valid_to` (empty while the version is current) and `is_current`.
   - `mergeKey` says which row a row of the SELECT is: here, the clinic. It may not be empty, and a run that gives a key twice fails and names it.
   - `history.track` lists the columns whose change opens a version. A change to another column is made in place on the current version. Left out, every column but the key opens one.
   - `history.at` (not used here) dates each change by a timestamp or date column of the SELECT instead of the run's time.
   - `history.gone` says what a run that reads every row does with a key the SELECT no longer gives: `close` its current version (the default), or `keep` it current.
   - The tests look at the current rows the run wrote; `unique` looks at the current rows.
2. Look at what a deploy would do, then deploy:

   ```bash
   volvel deploy --preview --tenant fernhill --workspace sandbox
   ```

   ```text
   Model practice/clinic_hours (new)
     A new derived table: it keeps each version of its rows on `clinic`, and is empty until its first run.
     Nothing reads it.
   ```

   ```bash
   volvel deploy --tenant fernhill --workspace sandbox
   ```
3. Run it. The first run opens a version for each clinic:

   ```bash
   volvel run practice/clinic_hours --tenant fernhill --workspace sandbox
   ```

   ```text
   practice/clinic_hours: succeeded. 3 inserted, 0 updated, 0 deleted.
   ```
4. Change a clinic's hours: in the sandbox, set Hilltop's `saturday_closes` to `13:00` under **Data** › **Tables** › **clinics**. Run the model again:

   ```text
   practice/clinic_hours: succeeded. 1 inserted, 0 updated, 0 deleted.
   ```

   One version was opened, and Hilltop's old one closed. `volvel run --json` counts it, as `"closed": 1` beside the inserted rows.
:::

## The result

The table holds Hilltop twice:

| clinic | saturday_closes | valid_from | valid_to | is_current |
| --- | --- | --- | --- | --- |
| hilltop | | 2026-12-07 01:47:29 | 2026-12-07 01:47:33 | false |
| hilltop | 13:00 | 2026-12-07 01:47:33 | | true |

What is true now is `where is_current`. What was true on a day is:

```sql
select clinic, opens, closes, saturday_closes
  from "practice/clinic_hours"
  where valid_from <= '2026-12-07' and (valid_to > '2026-12-07' or valid_to is null)
```

A derived table that keeps history opens on **Current versions only** in the console, which can be taken off to show the closed versions too. Its page says how many versions are current and closed.

A history can also read only new rows, with `incremental`: then a run never closes a key for being outside its window, and a full refresh writes every row as history. See [Make a model read only new rows](make-a-model-incremental).

## If it does not work

- **A key given twice.** The run fails and names the key, as a merge does. Make the key unique in the SELECT.
- **A change dated before its key's current version, or at exactly the same time.** With `history.at`, the run fails and names the key: a version cannot start before the one it would close.
- **Two changes on one day give one version.** This is how a date column works in `history.at`: the version of a day holds the last state of that day. To keep each change, use a timestamp column.
- **A log gives more than one change of a key.** Give only the newest row of each key, as `select distinct on (clinic) … order by clinic, changed_at desc`. Order by the exact time, not by the day.
- **A merge model that should keep history.** Change `writeMode` from `merge` to `history`: its rows become current versions, valid from the deploy, and no row is written again. A history with closed versions cannot become a merge: give the model a new path instead.
- **`history` beside `partition`.** A history is never partitioned.

The write mode is described in full in [Models in detail](../../reference/pipelines/models-in-detail#history).
