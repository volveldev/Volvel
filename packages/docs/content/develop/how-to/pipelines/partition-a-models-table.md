---
title: Partition a model's table by day, week or month
description: Cut an incremental model's table into partitions, so that each run rewrites whole days, weeks or months, a backfill goes a partition at a time, each partition's last run is recorded, and only recent partitions are kept if you choose.
subjects: [models, pipelines, database]
since: "0.11"
---

## Partition a model's table by day, week or month

By the end, Fernhill's `vetbase/daily_visits` is partitioned by month. Each run rewrites whole months, never half a month; a backfill rebuilds a month at a time; and Volvel records the run that last wrote each month. The table stays one table, read as before.

## Before you start

- A SQL model that reads only new rows by a date or a timestamp, with `writeMode` `replace` or `merge`. See [Make a model read only new rows](make-a-model-incremental). A history, a code model and an extract are not partitioned.
- A tenant repository you can build and deploy, and a dev workspace (`--tenant fernhill --workspace sandbox`).
- To deploy: `bundle:write` and `deployment:write`. To run and to list partitions: `model_run:write` and `model_run:read`.

## Partition it

:::steps
1. Add `partition` to the model, beside `incremental`:

   ```diff-ts title=platform/vetbase/daily_visits.model.yaml
     writeMode: replace
     incremental:
       by: day
       lookback: 2 days
   + partition: month
   ```

   The grain is `day`, `week` (Monday to Sunday) or `month`, of `incremental.by`, at midnight UTC.
2. Look at what a deploy would do:

   ```bash
   volvel deploy --preview --tenant fernhill --workspace sandbox
   ```

   ```text
   Model vetbase/daily_visits (changed: partitions)
     It carries on: the 2,304 rows it holds are kept, and its next run replaces the rows of its window by `day`.
     It is now partitioned by month: each run rewrites whole months, from the start of the month that holds its highest `day` less 2 days, and a backfill runs a month at a time. With that lookback, a run early in a month rewrites the month before it too. No row of its table changes; its partitions with rows show as built, with no record, until a run writes them.
     Nothing reads it.
   ```
3. Deploy, and run it:

   ```bash
   volvel deploy --tenant fernhill --workspace sandbox
   volvel run vetbase/daily_visits --tenant fernhill --workspace sandbox
   ```

   ```text
   vetbase/daily_visits: succeeded. 44 inserted, 0 updated, 44 deleted. Read day from 2023-06-01 to 2026-12-08. Highest kept: 2023-06-29.
   ```

   Without partitions the window started at 27 June. Now it starts on 1 June, the start of the month that holds it, and the whole of June was written again.
4. List the partitions and the last run of each:

   ```bash
   curl -H "Authorization: Bearer $VOLVEL_TOKEN" \
     "$VOLVEL_URL/api/v1/tenants/<tenant>/workspaces/<workspace>/models/vetbase/daily_visits/partitions?from=2023-03-01&to=2023-06-30"
   ```

   June is `succeeded`, with its rows and the run that wrote it. March, April and May are `built_no_record`: they have rows, written before the model was partitioned, and no run recorded for them. A backfill writes them and records it: see [Backfill a range of days](backfill-a-range).
:::

## In the console

In a dev workspace, open the model in **Build** › **Pipelines**, and press the rail's **How it updates** sentence. With **Rewrite recent days**, or **Update rows by key** reading only rows newer than a date or a time, choose **Store by**: **Day**, **Week** or **Month**, in UTC. The live line says what the next run rewrites. **Delete *months* older than**, with its number, is `keep`. Each is offered only to a SQL model that reads only new rows and replaces or merges, and says why when it is not. The draft is saved on its own; deploy it from **Changes**.

The table's page under **Data** › **Tables** then has a **Partitions** tab (`?view=partitions`): the model's partitions across, newest first, a month of days or two years of weeks or months at a time, with **Newer** and **Older**, and **Only failed**. The page shown is in the address (`&through=2023-06`), so a reload or a link keeps it.

::screenshot{name=console/derived-table-partitions alt="The Partitions tab of vetbase/daily_visits: cut by month on day, the page July 2021 to June 2023 with Newer and Older, All and Only failed, a row of month cells for the model, each Succeeded, and the legend of states under it."}

Each cell is a partition in the words of the rest of the console: Succeeded, Failed, Tests failing, Running, Queued, Canceled, Blocked, "Built, no record" or Never run. Open one to see the run that last wrote it, or, from a tablet's width up, run it again, alone or with what reads it, after a preview of what the run changes. Shift with an arrow key, or Shift and a click, chooses several of a model's partitions to run as one backfill. On a phone, each model's partitions are a list of their states. The grid is read by the keyboard: the arrow keys move, :kbd[Enter] opens a cell, and :kbd[Escape] lets it go.

## Keep only recent partitions

`keep` deletes the partitions older than a span, at each run: `keep: 24 months`, `8 weeks` or `90 days`.

```diff-ts title=platform/vetbase/daily_visits.model.yaml
  partition: month
+ keep: 24 months
```

The deploy review says what the next run will delete:

```text
Model vetbase/daily_visits (changed: partitions it keeps)
  It keeps 24 months: each run first deletes the rows whose `day` is before the oldest month kept, 1 December 2024 today.
  Warning: `vetbase/daily_visits` keeps 24 months: its next run deletes the rows before 1 December 2024, about 2,304 rows. The deploy itself deletes none.
```

Fernhill's visits are from 2019 to 2023, so `keep: 24 months` would delete them all: Fernhill does not keep. The deleted rows are counted in the run's deleted rows. A backfill before the oldest partition kept is refused. Taking `keep` out deletes nothing more.

## The result

The table is one table, read as any table. Each run rewrites the partitions its window touches, whole, in one transaction: a replace deletes the rows of those partitions and writes them again. A backfill goes one partition after another. `GET …/models/{path}/partitions` lists the partitions, newest first, with the state of each: `succeeded`, `failed`, `tests_failed`, `cancelled`, `waiting`, `running`, `built_no_record` or `never_run`, its rows, and the run that last wrote it.

No partition is marked stale when an input changes: a run reads its window, and an older partition changes only by a backfill of its range. Turning `partition` on, off or to another grain changes no row.

## If it does not work

- **`Only a SQL model is partitioned for now`.** An extract and a code model are not partitioned. Partition a SQL model that reads them.
- **`partition` without `incremental`, with a `by` that is not a date or a timestamp, or with `append` or `history`.** The deploy refuses it and says which.
- **A partition past `MODEL_ROWS_MOST`.** Its run fails, naming the partition, and nothing is written: `Partition the model by week or day, so that each run writes fewer rows.`
- **A backfill with another slice.** A partitioned model is backfilled at its own grain: leave `--slice` out, or give the grain.

What partitions do, rule by rule, is in [Models in detail](../../reference/pipelines/models-in-detail#partitions).
