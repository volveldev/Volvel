---
title: Find out why a run failed
description: Read a run of models that ended Failed, Tests failing or Blocked, see which rows broke a test, fix the model, and run it again.
subjects: [pipelines, models, runs]
since: "0.10"
---

## Find out why a run failed

By the end you will know which model of a run failed, why, and what its derived table holds now. You will have run it again.

## Before you start

- A run of models that did not succeed. A pipeline with a failing run shows **Failed** or **Tests failing** as its **Last run** on [Pipelines](../../reference/screens/build/pipelines), and the list's **Needs attention** chip counts it.
- `model_run:read` to see runs, and `model_run:write` to run again. A workspace admin has both. See the [permissions reference](../../../administer/reference/permissions).
- To know what the three endings mean, read [How pipelines work](../../explanation/pipelines/how-pipelines-work#tests).

## Read the run

:::steps
1. Open **Operate**, then **Runs**. Set **Kind** to **Models** and choose the **Failed** chip. A run of models that did not succeed is **Failed**, whichever model it was.
2. Read **Result**. When more than one model did not succeed, it says how many, and names the first that failed or failed its tests, with why. For example `"docswalk/daily_by_clinic": A test of the rows failed, so they were not kept: the table holds the rows it had. The test "no_big_days" found 133 rows that break its rule: No day bills more than 100,000 cents.`
3. Press the row. The panel on the right opens on the run: its state, the same sentence, **Asked for**, **Started**, **Finished**, **Started by**, **Version** and **Run ID**. Under **N models**, each model that ran has its own state and message.
4. Find the model that ended **Failed**, **Tests failing** or **Blocked**. Its message is below.
5. Press **Open full view**. The run's page says "Failed at *model*:" with the message, lists the models in the order they run, and opens on the model that failed. Read its run: **Why it failed** or **Why its rows were not kept**, what it read from each input under **Rows**, and each test under **Tests** with a few of the rows that failed it. **The statement that ran** is the SQL, to copy. A model that is **Blocked** says so, and the list's **Model** column names, under it, the models it reads. Press **Graph** to see the models as cards. See [The pipeline run page](../../reference/screens/operate/pipeline-run).
:::

## What each ending says

| State | What happened | What the message says |
| --- | --- | --- |
| **Failed** | The run stopped, and wrote nothing. The table holds the rows it had. | Postgres's own words, such as "Postgres refused the write: division by zero. Nothing was written.", or the limit it passed: "The run took longer than 5 minutes, the most one statement may take (MODEL_STATEMENT_TIMEOUT_MS), and was stopped." or "The SELECT gives more than 1,000,000 rows, the most one run may write (MODEL_ROWS_MOST)." A merge whose key repeats says "The key (day, clinic) is given more than once by the SELECT", with how many keys and a few of them. |
| **Tests failing** | The rows were written and then not kept, because a test failed. The table holds the rows it had. | One sentence for each test that failed: `"clinic" holds a value not in its list in 1 row.`, `"clinic" is empty in 3 rows.`, `1 value of (day, clinic) is held by more than one row.` or `"clinic" holds a value not in "clinics"'s "id" in 2 rows.` |
| **Blocked** | The model did not run, because a model it reads failed, failed its tests or was canceled. Its table keeps the rows it had. | `"revenue/daily_by_clinic", which it reads, did not succeed, so it was not run. Its table keeps the rows it had.` |

Fix the model that failed first. A model that is **Blocked** has nothing wrong of its own.

## See the rows that broke a test

:::steps
1. Open **Data**, then **Tables**, and press the derived table. It is marked **Derived**. Its **Status** says "Tests failing", and what readers see: "Its last run's tests failed, so its rows were not kept. Readers see the rows of its last good run."
2. Press the **Tests** tab. Each test is listed as a sentence, for example "clinic is northside, riverside or hilltop", with **Passed** or **Failed**, how many rows failed it, and the rows that broke it: "The first 20 of the 133 rows its SELECT gave." For a test in SQL, **The rule's SQL** shows the query.
3. Press the **History** tab. The newest run says **Tests failing**, and the message of the run.
:::

The model's own editor shows the same. Its **Tests** tab says "Failed at 11:43 · 133 rows broke it" on the test's row, with **Show the rows**, and the rail's **Tests** says "1 of 6 tests failed at 11:43: its rows were not kept". A model that merges or adds rows tests only the rows a run adds or changes, and a run that wrote no row passes: a test that failed once can pass on the next run without a fix. A model that rebuilds its whole table tests every row each run.

## Fix it, and run again

:::steps
1. Decide where the fault is. A test that fails on rows that are correct is a test that is too strict: change the test or its list in the model. A test that fails on rows that are wrong is a fault in an input or in the `SELECT`.
2. To change the model, press **Open model** on its card on the pipeline's page, or **Edit** beside it on **Pipelines**, and use **Preview** to see the rows it gives, and **Try it** on a test to see what the preview breaks. For a model kept in the repository, see [Take over a repository model](take-over-a-repository-model), or change the file and deploy.
3. A change is saved to the draft on its own. Press **Deploy draft**, then **Deploy**. Or press **Review** to see every draft first.
4. Open the run's page, press **Re-run**, and choose how to run it again. **Retry what failed (N models)…** runs the models that failed, failed their tests, were blocked or were canceled. **Again, as asked…** runs the same request again. On a model, **Retry this model** runs it alone, and **Retry from here (N models)** runs it and the models of the run that read it. Each asks first, naming the models, and says "Each model reads its inputs again, on what is deployed now." Press **Retry** or **Run again**. The new run's page opens, and says **Retry of a run**. From **Runs**, the row's menu has **Retry what failed…** and **Run again…** too.
5. Read the new run. Its **Started by** says a retry, and every model it ran is **Succeeded**.
:::

## The result

The run that failed stays in **Runs**, with its message. The new run is next to it. The derived table holds the rows of the new run, all at once, and its **Status** no longer says **Tests failing**.

## If it does not work

- **The run is not in the list.** **When** shows the last 24 hours. Choose **Everything kept**: runs are kept 30 days unless the tenant sets another number, which the line under the title gives.
- **The table is empty, and the status says Never built.** No run has kept its rows. A run that fails its tests on its first run leaves an empty table.
- **Run again is not in the row's menu, or the retry choices are grayed out.** The run is still going, or you lack `model_run:write`. A run that is still going can be canceled, not retried.
- **Retry what failed is not offered.** No model of the run failed, failed its tests, was blocked or was canceled. A paused model that was skipped is not retried by it.
- **It fails the same way.** **Run again** runs on what is deployed now. A model's change reaches it only once it is deployed.
- **The rail says "Never deployed. It runs once you deploy it."** Only a draft makes the model, and a draft is not run. Deploy it first.
- **You were told a model is stale, and no run failed.** **Stale** means an input changed after the last run read it, or the last good run is older than the model's freshness. Run the model.
