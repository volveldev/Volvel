---
title: Hold a model's rows to a rule
description: Write a SQL test, a SELECT of the rows that break a rule, so that a run whose rows break it keeps nothing, and read the rows that broke it on the run's page and in `volvel run`.
subjects: [models, pipelines, sql]
since: "0.12"
---

## Hold a model's rows to a rule

By the end, Fernhill's `vetbase/daily_visits` holds every run to a rule its numbers must keep: a day's completed visits are never more than its visits. A run whose rows break it keeps none of them, and says which rows broke it.

## Before you start

- A deployed model whose rows have a rule to keep. This page uses `vetbase/daily_visits` in the dev workspace `sandbox`. See [Write a model in the repository](write-a-model-in-the-repository).
- A tenant repository you can build and deploy (`--tenant fernhill --workspace sandbox`).
- To deploy: `bundle:write` and `deployment:write`. To run: `model_run:write`.

## Add a SQL test

:::steps
1. Add a test of `type: sql` to the model's `tests`:

   ```diff-ts title=platform/vetbase/daily_visits.model.yaml
     tests:
       - type: not_null
         column: day
   +   - type: sql
   +     name: completed_not_over_visits
   +     description: A day's completed visits are never more than its visits.
   +     sql: |
   +       select day, clinic, visits, completed
   +         from this
   +         where completed > visits
   ```

   The SELECT gives the rows that break the rule, so the test passes when it gives none. `this` is the rows the run is writing, by the table's column names. `name` is required and no other test of the model may have it. `description` is said on the run's page when the rule is broken.
2. Check it:

   ```bash
   volvel build
   ```

   The build lists `model      vetbase/daily_visits` among the resources and writes the bundle. The test's SQL is checked as the model's SQL is: one SELECT, reading `this` and the tables the model may read, by path. A problem is said on its line and column of the file, as here for a test that joins a table named `visitz`, which is not there:

   ```text
   The build failed:
     - platform/vetbase/daily_visits.model.yaml:55:26: There is no table "visitz" in this repository, and no model builds one. A table made in the console is in the repository once `volvel pull` has written it. A table is named by its path, in double quotes when it has a "/" or a "-".
   ```
3. Deploy:

   ```bash
   volvel deploy --tenant fernhill --workspace sandbox
   ```

   ```text
   Model vetbase/daily_visits (changed: tests)
     It carries on: the 2,304 rows it holds are kept, and its next run replaces the rows of its window by `day`.
     Nothing reads it.
   ```

   The deploy also asks Postgres to describe the test against the table, so a column the table does not have refuses the deploy.
4. Run the model:

   ```bash
   volvel run vetbase/daily_visits --tenant fernhill --workspace sandbox
   ```

   ```text
   Pipeline run 01a253d1-a72a-76bb-b523-6c18c9d67dd4: 1 model: vetbase/daily_visits.
   vetbase/daily_visits: succeeded. 44 inserted, 0 updated, 44 deleted. Read day from 2023-06-01 to 2026-12-09. Highest kept: 2023-06-29.
   Succeeded.
   ```

   The rows kept the rule, so the run kept them.
:::

## In the console

In a dev workspace, open the model in **Build** › **Pipelines**. In the panel, under **Tests**, press **Add a test**, and in **Test**, choose **A rule in SQL**. Give it a **Name**, and, if you like, **What it means**. Write the SELECT in **SQL**, the editor the model's own SQL is written in: a problem the check finds is marked on its line while you type. In the editor, Tab indents; press :kbd[Ctrl+M] and then Tab to move on. Save, and deploy from **Changes**. A model kept in the repository is changed there: its panel is read-only.

## The result

Each run of the model runs the test after it writes its rows and before it keeps them, in the same transaction. When the SELECT gives a row, the run ends `tests failed`, nothing it wrote is kept, and readers keep the rows of the last good run. `volvel run` prints the test's name, what it means, how many rows broke it, and the first of them, 20 at most. Here the rule was turned round on purpose, to `where completed < visits`, for one run:

```text
vetbase/daily_visits: tests failed. A test of the rows failed, so they were not kept: the table holds the rows it had. The test "completed_not_over_visits" found 6 rows that break its rule: A day's completed visits are never more than its visits. Read day from 2023-06-01 to 2026-12-09.
  completed_not_over_visits: 6 rows break it. A day's completed visits are never more than its visits.
    day=2023-06-11  clinic=northside  visits=2  completed=1
    day=2023-06-16  clinic=northside  visits=1  completed=0
    day=2023-06-19  clinic=northside  visits=1  completed=0
    day=2023-06-25  clinic=riverside  visits=1  completed=0
    day=2023-06-28  clinic=riverside  visits=3  completed=2
    day=2023-06-29  clinic=northside  visits=2  completed=1
Failed. "vetbase/daily_visits": A test of the rows failed, so they were not kept: the table holds the rows it had. The test "completed_not_over_visits" found 6 rows that break its rule: A day's completed visits are never more than its visits.
```

The command exits 1.

The run's page under **Operate** › **Runs** shows the same: under **Tests**, the test's name and what it means, **Failed** with the count, **The rule's SQL**, and a table of the first 20 rows its SELECT gave, in its columns' order. The derived table's page under **Data** › **Tables** lists the test with how it went in the last run that ran it.

On an incremental or partitioned model, `this` is only the rows of the run's window, so the test sees what this run wrote and not the rest of the table: above, the 6 rows of June 2023, the one month the run rewrote. On an append or a merge it is the rows the run added or changed. To hold the whole of an incremental model's table to the rule once, run it with `--full-refresh`, which reads and writes every row.

## If it does not work

- **`Only SELECT is allowed. A test's SQL reads, and changes nothing.`** The test writes, or holds more than one statement. Give one SELECT.
- **`The function … is not one a query may call.`** The test calls a function a query may not call, such as `pg_sleep` or `set_config`. A test calls the functions a query may.
- **`There is no table "…" in this repository, and no model builds one.`** The test names a table that is not there. A table is named by its path, in double quotes when it has a `/` or a `-`.
- **"A SQL test reads `this`, the rows the run is writing …"** The test reads no `this`, so it tests nothing of the run's rows. Read `this`.
- **"A test reads the rows the run is writing as `this`, not by the model's path …"** The test names the model's own table by its path. Name it `this`.
- **"Postgres cannot run the test …"**, at deploy. The test names a column the table does not have, or Postgres refuses it for another reason, which it says after the test's name.
- **"Two tests are called …"** Give each SQL test a name of its own.

What each test does is in [Models in detail](../../reference/pipelines/models-in-detail#sql-tests).
