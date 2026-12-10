---
title: Test a model
description: Add the tests a model's rows must pass, write one in SQL, try it on the preview before you add it, and read what a failing test did.
subjects: [pipelines, models]
since: "0.12"
---

## Test a model

By the end you will have added a test written in SQL, "A day's paid cents are never more than its billed cents.", tried it on the preview, deployed it and seen it pass. A test runs after a run writes and before its rows are kept: a run whose rows break a test keeps the rows the table had.

## Before you start

- A model of your own that gives `day`, `clinic`, `billed_cents` and `paid_cents`, open in its editor in a dev workspace. Fernhill's `revenue/daily_by_clinic` already has this test and is read only here; to write it yourself, make a model with the same SQL under another name, as in [Write a model in the console](write-a-model-in-the-console). Its SQL is in `platform/revenue/daily_by_clinic.model.yaml`. Set **Update rows by key** with the key `day` and `clinic`; see [Choose how a model updates](choose-how-a-model-updates).
- `resource:write` to change it, `sql:read` to try a test, and `deployment:write` to deploy it. A workspace admin has them all. See the [permissions reference](../../../administer/reference/permissions).
- Press **Preview** once. **Try it** runs a test on the rows of the preview.

## Add the SQL test

:::steps
1. Under the SQL, press the **Tests** tab. It says "Checked after a run writes and before its rows are kept. A failing test keeps the rows from before."
2. Press **+ Test**. It offers **Not empty** (a column), **Unique** (columns), **One of** (a list), **Points to** (a table) and **SQL** (a query). Choose **SQL**.
3. The test opens in place: "New test: rows the query returns break it". Under **Name**, type `paid_not_over_billed`. Under **Says**, type "A day's paid cents are never more than its billed cents."
4. In the SQL, write the rows that break the rule. `this` is the rows the run just wrote; another table is named by its path:

   ```sql
   select day, clinic, billed_cents, paid_cents
     from this
     where paid_cents > billed_cents
   ```

5. Press **Try it**. It runs this one test on the preview and says "On the preview: 0 rows break it". A test that has rows says "133 rows break it" with **Show them**, which lists them. If Postgres refuses the SQL, its error is on the test's line.
6. Press **Add test**. The test is in the list, marked **Draft**, with its name and "Not run yet". A try is not needed to add it.
:::

::screenshot{name=console/model-tests alt="The Tests tab of revenue/daily_by_clinic: four tests as sentences, each with its kind and its last result."}

## Add the other kinds

:::steps
1. Press **+ Test**, then **Not empty**. Choose the column, `day`, and press **Add test**. It reads "`day` is never empty".
2. Press **+ Test**, then **Unique**. Choose the columns taken together, `day` and `clinic`, and press **Add test**. It reads "Each `day` + `clinic` appears once", and says "the key already makes this true": the key does.
3. Press **+ Test**, then **One of**. Choose `clinic`. The preview's values are listed, with how many rows hold each: press `northside`, `riverside` and `hilltop`, or type others under **Add values**. Press **Add test**. It reads "`clinic` is northside, riverside or hilltop".
4. Press **+ Test**, then **Points to**. Choose `clinic`, then the table, `clinics`, and type `code` under **By its column**. **Try it** says "On the preview: 0 rows break it". Press **Add test**. It reads "`clinic` is the code of a row of clinics". (Left empty, **By its column** is `id`, which `clinic` does not hold, and every row would break it.)
5. Press **Run tests on the preview**. Every test is tried, and each says its result under its last run's.
:::

A test on one column is also on the **Columns** tab, as a chip on its row. Each test's **⋯** has **Edit**, **Duplicate** and **Remove**; a message after **Remove** has **Undo**. A model has at most 50 tests.

## Deploy and run it

:::steps
1. Press **Deploy draft**, then **Deploy**. The dialog says "It changes its tests."
2. Press **Run**, and choose **Run this model**, then **Run**.
3. Open the **Tests** tab. Each test says when it passed, for example "Passed at 11:39". The rail's **Tests** says "5 tests passed at 11:39".
:::

## The result

The model's tests run after each run writes its rows. A test that passes says when. A test that fails says "Failed at 11:14 · 133 rows broke it" with **Show the rows**, and the run keeps the rows the table had; see [Find out why a run failed](find-out-why-a-run-failed). The rail's **Tests** says how many failed and "its rows were not kept".

## In the console and in the repository

The Tests tab writes `tests` in the model's file. Its foot says "Writes tests". The Columns tab writes the tests of one column into the same key. In the repository you write the same list in `<path>.model.yaml`. This is Fernhill's `revenue/daily_by_clinic`:

```yaml title=platform/revenue/daily_by_clinic.model.yaml
  tests:
    - type: not_null
      column: day
    - type: unique
      columns:
        - day
        - clinic
    - type: accepted_values
      column: clinic
      values:
        - northside
        - riverside
        - hilltop
    - type: sql
      name: paid_not_over_billed
      description: A day's paid cents are never more than its billed cents.
      sql: |
        select day, clinic, billed_cents, paid_cents
          from this
          where paid_cents > billed_cents
```

**Not empty** is `not_null`, **Unique** is `unique`, **One of** is `accepted_values`, **Points to** is `references`, with `column`, `table` and `to`, and **SQL** is `sql`. See [Test a model's rows](../../../develop/how-to/pipelines/test-a-models-rows) and [Models in detail](../../../develop/reference/pipelines/models-in-detail#tests). The tab's every control is in [The model editor](../../reference/screens/build/model-editor).

## If it does not work

- **Try it is grayed out, or there is no Try it.** There is no preview yet, or you lack `sql:read`. Press **Preview**. A code model or an extract has no preview of its rows to try on.
- **Try it says Postgres's error.** The test's SQL does not run: a column or a table is misnamed. `this` is the model's own table.
- **A test says "Not run yet".** It was added after the last run. Deploy and run the model.
- **A test says "the key already makes this true".** It repeats what the key guarantees. It is kept, and costs nothing, but you can remove it.
- **There is no + Test.** The model is read only: the repository owns it, the workspace is a production workspace, or you lack `resource:write`. For a model the repository owns, see [Take over a repository model](take-over-a-repository-model).
