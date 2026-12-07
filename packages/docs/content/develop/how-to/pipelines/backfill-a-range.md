---
title: Backfill a range of days
description: Fill or rebuild an incremental model's table over a range of days, a slice at a time, with the models that read it, and retry only the slices that failed.
subjects: [models, pipelines, runs, cli]
since: "0.11"
---

## Backfill a range of days

By the end you have rebuilt three months of Fernhill's `vetbase/daily_visits`, March to May 2023, without reading the rest of its rows. Use a backfill to fill the history of a new model, to rebuild a month after a fix, or to load a table too big for one run a slice at a time.

## Before you start

- An incremental model whose `by` is a timestamp or a date (see [Make a model read only new rows](make-a-model-incremental)), deployed to the workspace. This page uses Fernhill's `vetbase/daily_visits`, partitioned by month, and `vetbase/visits`, the extract it reads.
- `model_run:write` in the workspace.

## Run the backfill

:::steps
1. Name the model and the range, both days included:

   ```bash
   volvel run vetbase/daily_visits --from 2023-03-01 --until 2023-05-31 --tenant fernhill --workspace sandbox
   ```

   ```text
   Pipeline run 01a24e2f-bd82-76f8-906c-226c0b0bbcb8: a backfill, 1 March to 31 May 2023, by month: 1 model: vetbase/daily_visits, 3 runs.
   vetbase/daily_visits 2023-03-01 to 2023-03-31: succeeded. 42 inserted, 0 updated, 42 deleted.
   vetbase/daily_visits 2023-04-01 to 2023-04-30: succeeded. 41 inserted, 0 updated, 41 deleted.
   vetbase/daily_visits 2023-05-01 to 2023-05-31: succeeded. 53 inserted, 0 updated, 53 deleted.
   Succeeded.
   ```

   The range is cut into slices at midnight UTC, each a run of its own that reads and writes only its days, with no lookback, oldest first. A model that is not partitioned is cut a day a slice unless `--slice week` (Monday to Sunday) or `--slice month` says otherwise. A partitioned model goes a partition at a time, here a month, and the range is widened to whole partitions.
2. To backfill a model and what reads it, add `--downstream`. Here the extract is read again for March by `changed_at`, and the daily counts rebuilt for the same days by `day`:

   ```bash
   volvel run vetbase/visits --from 2023-03-01 --until 2023-03-31 --slice month --downstream --tenant fernhill --workspace sandbox
   ```

   ```text
   Pipeline run 01a24e2b-e73f-7407-a780-9d4e55fbfa01: a backfill, 1 to 31 March 2023, by month: 2 models: vetbase/visits, vetbase/daily_visits, 2 runs.
   vetbase/visits 2023-03-01 to 2023-03-31: succeeded. 0 inserted, 0 updated, 0 deleted. Read 67 rows of old-records.visit as it was at 2026-12-07 01:43:51.527791+00.
   vetbase/daily_visits 2023-03-01 to 2023-03-31: succeeded. 42 inserted, 0 updated, 42 deleted.
   Succeeded.
   ```

   An incremental model that reads the one backfilled runs the same slices, on its own column. Any other model that reads it runs once, after the last slice.
:::

:::tabs
::::tab{label=Console}
**Backfill…**, beside the model's other actions, opens the backfill sheet: on the pipeline graph's **Run** section, in the model editor, and on the derived table's page. A range of cells chosen in a table's **Partitions** tab opens it too. See [In the console](#in-the-console).
::::
::::tab{label=CLI}
`volvel run <model> --from <day> --until <day> [--slice day|week|month] [--downstream]`. `--until`, not `--to`: `--to` names the models to run to.
::::
::::tab{label=API}
`POST …/models/run` with `{ "model": "vetbase/daily_visits", "range": { "from": "2023-03-01", "to": "2023-05-31" } }`; with `"check": true` it answers what it would run and starts nothing. Add `"slice": "week"` (or `day`, `month`) beside `range`, not inside it, for another slice. Needs `model_run:write`.
::::
:::

## Check it first

Add `--check` to see what a backfill would run, and start nothing:

```bash
volvel run vetbase/daily_visits --from 2023-03-01 --until 2023-05-31 --check --tenant fernhill --workspace sandbox
```

```text
Would backfill 1 March to 31 May 2023, by month: 3 slices (at most 366), 3 model runs. Nothing was started.
  vetbase/daily_visits: 3 slices. Its last slice, 2023-04-01 to 2023-04-30, wrote 82 rows.
```

A range the instance would refuse is refused here, in the same words.

## In the console

From a tablet's width up, in a dev or production workspace, by someone with `model_run:write`:

:::steps
1. Open the model's table under **Data** › **Tables**, here `vetbase/daily_visits`, and press **Backfill…** beside its tabs. (The pipeline graph's **Run** section and the model editor have it too. It is offered only for a model that reads only new rows.)
2. Choose **From** and **To, included**, or press **Last 7 days** or **Last month**. Days start at midnight UTC. Choose the **Slice**: a partitioned model offers only its own, and says the range is widened to whole partitions. Tick **With what reads it** to backfill the models that read it too.
3. Read what it would run: the number of slices and model runs, which models run in slices and which once after the last, the limit, and what each slice does to the rows of its days, with what the model's last comparable run wrote. It is the instance's answer, as `--check` gives it.

   ::screenshot{name=console/backfill-sheet alt="The sheet Backfill vetbase/daily_visits: From Feb 1, 2026 and To, included Feb 28, 2026, the note that it is partitioned by month, With what reads it unticked, what it would run (1 slice, 1 model run), the limit of 366 slices, and the button Backfill 1 slice."}
4. Press **Backfill *N* slices**. The run opens. Above its models, a panel named for its range counts the slices as they end, with **Show the slices**, which opens the **Slices** view: each model's slices as a grid, newest first, each cell a slice's run.
:::

On a phone, a backfill's progress is followed at every width, and one is started from a wider screen.

## The result

The days of the range are rebuilt from what the inputs hold now, and the other days are as they were. The backfill is one row under **Operate** › **Runs**, with its range: "Backfill, 1 March to 31 May 2023, by month". Its page names each model's run by its slice's days. For a partitioned model, each partition records the run that wrote it.

## If it does not work

- **A slice fails.** It stops the slices after it, and its days keep the rows they had. Retry what failed from the run's page, or with `POST …/pipeline-runs/<id>/retry` and `{ "only": "failed" }`: only the slices that did not succeed run again, over the same range.
- **`"practice/clinic_hours" is not incremental: each run reads every row, so it has no range to backfill.`** Only an incremental model that reads by a timestamp or a date is backfilled.
- **`"vetbase/daily_visits" is partitioned by month, so it is backfilled a month at a time: ask for slice month, or leave the slice out.`** A partitioned model, or one that reads the model backfilled with `--downstream`, takes only its own grain.
- **`A backfill needs its last day too: --until <day>, written YYYY-MM-DD. Both days are included.`** Give both days.
- **`--full-refresh and --from cannot be used together.`** A backfill reads each slice of its range; a full refresh reads every row. Run one or the other.
- **Too many slices.** A backfill may have at most `BACKFILL_SLICES_MOST` slices, 366 unless the operator set another number: a year by day. Ask for weeks or months, or a shorter range.
- **A range before what a partitioned model keeps.** With `keep`, a backfill before the oldest partition kept is refused.
