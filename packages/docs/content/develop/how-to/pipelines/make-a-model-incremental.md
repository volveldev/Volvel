---
title: Make a model read only new rows
description: Make a SQL model incremental, so that each run reads only the rows past the highest value its table holds, less a lookback for late rows, and run a full refresh when every row must be read again.
subjects: [models, pipelines, sql]
since: "0.11"
---

## Make a model read only new rows

By the end, Fernhill's `vetbase/daily_visits` counts each clinic's visits a day and reads only the last few days at each run, instead of every visit since 2019. A visit that arrives a day late is still counted, and a full refresh reads everything again when you need it.

## Before you start

- A model that a run should not read whole each time, and a column of its SELECT that says how new a row is: a timestamp, a date or an integer. This page uses Fernhill's `vetbase/visits`, an extract of the old practice system's visits (see [Copy a data source's table with an extract](copy-a-data-source-table)), and counts them by `day`.
- A tenant repository you can build and deploy, and a dev workspace (`--tenant fernhill --workspace sandbox`).
- To deploy: `bundle:write` and `deployment:write`. To run: `model_run:write`.

## Add `incremental`

:::steps
1. Make or open `platform/vetbase/daily_visits.model.yaml`, and give it `incremental`:

   ```yaml title=platform/vetbase/daily_visits.model.yaml
   schemaVersion: 1
   body:
     description: "Each clinic's VetBase visits for each day, in Pacific time: how many, how many were completed, and what they were billed, in cents."
     sql: |
       select (v.seen_at at time zone 'America/Los_Angeles')::date as day,
           case v.branch
             when 'NTH' then 'northside'
             when 'RIV' then 'riverside'
             when 'HIL' then 'hilltop'
           end as clinic,
           count(*)::integer as visits,
           (count(*) filter (where v.status = 'C'))::integer as completed,
           coalesce(sum(round(v.fee_amt * 100)) filter (where v.status = 'C'), 0)::bigint as billed_cents
         from "vetbase/visits" v
         group by 1, 2
     writeMode: replace
     incremental:
       by: day
       lookback: 2 days
   ```

   - `by` is a column the SELECT gives. A run reads the rows whose `by` is from the highest value the table holds, less `lookback`, up to when the run starts.
   - `lookback` is how far back a run reads again, for rows that arrive late. For a date it is days (`2 days`) or weeks; for a timestamp also `minutes` and `hours`; for an integer a number, which it must say. Left out, it is `1 day`.
   - With `replace`, a run deletes the rows of its window and writes them again. With `merge`, it merges them, so a late row is added or updated, never repeated. An incremental `append` is refused.
   - Each column is cast to the type it should keep: `count(*)` gives a `bigint` and a `sum` a `numeric`, which a table keeps as a number.
2. Look at what a deploy would do:

   ```bash
   volvel deploy --preview --tenant fernhill --workspace sandbox
   ```

   ```text
   Model vetbase/daily_visits (new)
     A new derived table: it replaces the rows of its window at each run, and is empty until its first run.
     Its first run reads every row; each run after it reads only new rows, from the highest `day` kept, less 2 days.
     No index serves its window, so each run reads every row of what it reads to find it. When `day` passes an input's column through, an index on that column (`indexes:` of its table) serves it; a value worked out from a column, by `date_trunc` or a cast, is served by none.
     Nothing reads it.
   ```

   The review says whether an index serves the window. Here `day` is worked out from `seen_at`, so each run still reads every visit to find the window, and writes only the window. A `by` that passes an input's column through, such as `v.changed_at as changed_at`, is served by an index on that column.
3. Deploy and run it twice:

   ```bash
   volvel deploy --tenant fernhill --workspace sandbox
   volvel run vetbase/daily_visits --tenant fernhill --workspace sandbox
   volvel run vetbase/daily_visits --tenant fernhill --workspace sandbox
   ```

   ```text
   vetbase/daily_visits: succeeded. 2304 inserted, 0 updated, 0 deleted. Read every row: its table held no day to start from. Highest kept: 2023-06-29.
   vetbase/daily_visits: succeeded. 6 inserted, 0 updated, 6 deleted. Read day from 2023-06-27 to 2026-12-08. Highest kept: 2023-06-29.
   ```

   The first run read every row. The second read from the highest day, less 2 days, and replaced those days' 6 rows. For a date, the window ends at tomorrow (UTC).
:::

## The result

Each run reads and writes only its window. Its page under **Operate** › **Runs**, `volvel run` and `GET …/pipeline-runs/{id}` show the window it read and the highest value kept. The derived table's page shows the window of its last run.

A row whose `by` is before the window is not read again by a run. To read every row, for example after a fix to the SQL, run a full refresh. It reads every row and replaces the whole table, whatever the write mode:

```bash
volvel run vetbase/daily_visits --full-refresh --tenant fernhill --workspace sandbox
```

```text
vetbase/daily_visits: succeeded. 2304 inserted, 0 updated, 2304 deleted. Read every row: a full refresh. Highest kept: 2023-06-29.
```

To read again only some days, backfill them: see [Backfill a range of days](backfill-a-range). In the console, **Run ▾** on the model's panel on [its pipeline's page](../../../console/reference/screens/build/pipeline-page#run) also has **Run a full refresh…**, which says what it will do first.

## If it does not work

- **`` `day` is text. A model reads past the highest value of a timestamp, a date or an integer column``.** Cast it in the SELECT, as `x::date`.
- **A lookback that does not fit the column.** A date has no hours (`lookback: 2 days`, not `6 hours`), and an integer's lookback is a number. The deploy says which.
- **An incremental `append`.** It is refused: use `merge` or `replace`.
- **A full read past `MODEL_ROWS_MOST`.** A full refresh that gives more rows than one run may write fails and says so: backfill the model in slices from its first day instead.

Each rule of the window is in [Models in detail](../../reference/pipelines/models-in-detail#incremental-models).
