---
title: Backfill months
description: Run a model again over the months, weeks or days you pick from a grid, in UTC, read the numbered plan before anything starts, and follow it.
subjects: [pipelines, models, runs]
since: "0.12"
---

## Backfill months

By the end you will have run Fernhill's `vetbase/daily_visits` again over May 2023, and you will have read the plan the console showed first. A backfill is for filling the history of a new model, rebuilding a month after a fix, or loading a table in slices. It changes only the parts you pick.

## Before you start

- A deployed model that reads only new rows: **Rewrite recent days**, or **Update rows by key** that reads only rows newer than a date. `vetbase/daily_visits` does. A model that does not says "Only a model that reads by a date can be backfilled." See [Choose how a model updates](choose-how-a-model-updates).
- `model_run:write`. A workspace admin has it. See the [permissions reference](../../../administer/reference/permissions). Without it, **Backfill…** is disabled and says "Starting a backfill takes model_run:write in this workspace. Ask whoever manages roles in this tenant."
- To do the same from a terminal, see [Backfill a range of days](../../../develop/how-to/pipelines/backfill-a-range).

## Open the grid

:::steps
1. Open the model: **Build**, then **Pipelines**, then the arrow at the start of the `vetbase` row, **Show the models of vetbase**, then **Edit** beside `vetbase/daily_visits`. Press **Backfill…** in the header. (It is not on a phone. From a pipeline's page, the model's panel has **Run ▾**, then **Backfill…**, and the heading's **Run ▾** has it too: that one backfills the whole pipeline. See [Backfill a whole pipeline](#backfill-a-whole-pipeline).)
2. The sheet **Backfill vetbase/daily_visits** opens. It says "Runs the model again over months you pick, oldest first."
:::

::screenshot{name=console/backfill-months alt="The backfill sheet for vetbase/daily_visits: a grid of months by year with May 2023 picked, and the numbered plan under it."}

## Pick the months

How the grid looks follows how the model stores its rows:

- Stored by month, it is a row of months for each year. The sheet says "It's stored by month, so you pick whole months; click or drag. Months are in UTC."
- Stored by week, it is a year of weeks, Monday to Sunday. "Weeks are in UTC."
- Stored by day, or not stored by a grain, it is a calendar month with **Previous** and **Next**. "Days are in UTC." A model not stored by a grain is cut by **Each run reads**: **A day**, **A week** or **A month**.

:::steps
1. Click a month to pick it, and click it again to let it go. Drag to pick a run of months, and Shift-click to pick a range. By keyboard, the arrow keys move, :kbd[Space] picks or lets go, and Shift with an arrow picks every cell on the way.
2. Or press a quick pick: **This month**, **Last 3 months** or **Every month with rows**. For weeks and days the quick picks are of weeks and days.
3. Pick May 2023. The strip says "1 picked", with **Clear**. A cell shows whether it has rows or none, and the last backfill is ringed. A month older than the model keeps is grayed with the reason, and a month to come says "Not yet".
:::

Each pick of months, weeks or days that does not follow another is its own backfill. Pick March 2023 and May 2023, and the plan says "Backfill 1 of 2" and "Backfill 2 of 2": they are started in order, and each waits for the one before.

## Read the plan

Under the grid, **What it will do** is a numbered list, one line per run, oldest first. Pick May 2023 and it says:

```text
1
May 2023
≈ 53 rows
```

Each line says about how many rows the run will write, from the partitions, or "no rows yet". The current period says ", so far". The note under it reads "Each month is rewritten whole; other months aren't touched. If one fails, the next waits, and Retry starts from it." The foot says "Last backfill: May 2023, 53 rows".

To rebuild what reads the model too, tick **Rebuild what reads it, after**. Each model that reads it gets a line of its own. `vetbase/daily_visits` is read by none, and it says "· nothing reads it".

## Start it

:::steps
1. Press **Backfill 1 month**. With more picks it says **Backfill 2 months**, and so on.
2. The console says "Started a backfill of vetbase/daily_visits, 1 month." with **Open the last**. With separate picks it says "Started 2 backfills of vetbase/daily_visits, 2 months. Each waits for the one before."
3. Open **Operate**, then **Runs**, and set **Kind** to **Models**. The run says "Backfill, 1 to 31 May 2023, by month" and **Succeeded**.
:::

## Backfill a whole pipeline

A sub-pipeline is a folder of models inside the pipeline's folder. On a pipeline's page, **Run ▾** in the heading has **Backfill…**. It is there when each model of the pipeline and of its sub-pipelines reads only new rows, and all are stored the same way.

The sheet is **Backfill the pipeline *path***. You pick from the grid of its first model. The backfill runs each model of the pipeline and of its sub-pipelines over the days you pick, in one run.

**What it will do** lists the slices, then the models. The models are in groups by pipeline and sub-pipeline. Each group counts its own models and its sub-pipelines apart, for example "3 models and 1 sub-pipeline". Each model says how often it runs. A model that a pause holds says "Paused with *folder*, so the backfill skips it". The models run in the order they read each other. The row limit of one run holds for each model in each slice. **Rebuild what reads them, after** adds the models outside the pipeline that read its models.

The run's page says "Asked for a backfill of the pipeline revenue and its sub-pipelines", with the range. Its **List** and **Graph** group the model runs by pipeline.

## The result

The partitions you picked hold the rows the model's SELECT gives now. Other partitions are untouched. The run is in **Runs**, and the partitions are on the derived table's page under **Partitions**, where a cell or a range of cells has **Backfill it…** or **Backfill these *N*…**, which open this same sheet with those cells picked.

## In the console and in the repository

The grid starts runs: it writes no file. What it needs is in the model's file, from [Choose how a model updates](choose-how-a-model-updates): `incremental` says what the model reads by, and `partition` says how its rows are stored, in UTC. This is Fernhill's `vetbase/daily_visits`:

```yaml title=platform/vetbase/daily_visits.model.yaml
  writeMode: replace
  incremental:
    by: day
    lookback: 2 days
  partition: month
```

From a terminal, `volvel run` takes the range as `--from` and `--until` days; see [Backfill a range of days](../../../develop/how-to/pipelines/backfill-a-range). Every key is in [Models in detail](../../../develop/reference/pipelines/models-in-detail). The sheet's every control is in [The model editor](../../reference/screens/build/model-editor) and [A pipeline's page](../../reference/screens/build/pipeline-page).

## If it does not work

- **"Only a model that reads by a date can be backfilled."** The model rebuilds its whole table, adds rows, or reads every row. Choose **Rewrite recent days** or read only newer rows, deploy, and open the sheet again. The sheet links to the editor.
- **"No rows yet: run it first, or pick what to fill."** The model has never run. A backfill still works: it is how a new model's history is filled.
- **The button holds, with Open the run.** A run of the model is going now. Wait for it, or open it.
- **A cell is grayed.** It is older than the model keeps, or it is to come ("Not yet").
- **A run in the plan fails.** The next ones wait. Fix the cause and retry: the retry starts from the failed one. See [Find out why a run failed](find-out-why-a-run-failed).
- **Backfill… is not in the editor on a phone.** Use a wider window, the pipeline's page, or the derived table's page.
