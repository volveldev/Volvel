---
title: How pipelines work
description: What a model, a derived table, a pipeline and an input are, the three places a model's rows come from, where a model is kept, how a run writes and is tested, what starts a run and what it starts after it, who a model runs as, and the limits.
subjects: [pipelines, models]
since: "0.10"
---

A pipeline keeps figures current. You write a **model**, most often one `SELECT` over the workspace's tables, and Volvel keeps its result in a table of its own. At a time you set, or when what the model reads changes, the model runs again, and the models that read its table run after it. This page explains how that works. To write one, follow [Write a model in the console](../../how-to/pipelines/write-a-model-in-the-console).

## What pipelines are for

Use a pipeline for data that is worked out from other data and read in many places: a day's takings for each clinic, a stock count, a table that an app or a dashboard shows. The numbers are made once, in one place, and everything reads the same table.

A flow is for a process: steps, a person who approves, a webhook that is answered. A flow moves from step to step and ends. A model has no steps. It says what a table should hold, and a run makes the table hold it.

## The idea

Four words carry the rest of this page.

- **A model** is where a table's rows come from, and how they are written. In a repository it is the file `<path>.model.yaml`. Its other settings are its write mode, notes on its columns, who may read its rows, what starts it, how fresh it must be and its tests.
- **A derived table** is the table a model builds. It is at the model's path: the model `revenue/daily_by_clinic` builds the table `revenue/daily_by_clinic`. Its columns are the ones the `SELECT` gives, named as the `SELECT` names them, and Postgres describes their types when the model is deployed. Apps, dashboards, queries and scripts read it as they read any table. Nobody edits its rows: a write from a person, the API, a script, a page action or an app is refused with `409 derived_table`, "Built by `<model>`. Change the model, not the rows."
- **A pipeline** is a folder that holds models, such as `revenue`, kept in the repository as `platform/revenue/`. Its optional `folder.yaml` gives it a title, and says in a sentence what the models do together. The screens list each pipeline by its folder's path. Models at the top of the workspace, in no pipeline, are one group the screens call **Not in a pipeline**, which has no page. See [Folders](../../../start/explanation/folders) and [Describe a folder in folder.yaml](../../../develop/how-to/folders/describe-a-folder).
- **An input** is a table a model reads. It can be a table you made, or the derived table of another model. A model that reads another model's table runs after it, and that order is the pipeline. A data source, an external database, is read only by an extract, which copies one of its tables into a derived table that other models then read.

Fernhill's `revenue` pipeline has three models of its own and one sub-pipeline. `revenue/daily_by_clinic` reads `invoices` and `clinics`, and builds a row for each clinic and day. `revenue/clinic_summary` reads `revenue/daily_by_clinic`, and builds one row for each clinic. The second runs after the first. The sub-pipeline and the third model are in the next section. The [Pipelines screen](../../reference/screens/build/pipelines) lists the pipelines of a workspace, and [a pipeline's page](../../reference/screens/build/pipeline-page) shows one, its models in the order they run.

## Sub-pipelines

A folder of models inside a pipeline's folder is a **sub-pipeline**. For example, Fernhill's `revenue/forecast` is a sub-pipeline of `revenue`. Its model `revenue/forecast/next_month` reads `revenue/daily_by_clinic`, and says what each clinic will bill next month. The parent's `revenue/outlook` reads `revenue/forecast/next_month`. The models directly in a pipeline's folder are its own models. A folder whose models are all in folders under it is a pipeline too. Sub-pipelines can be as deep as the folders are.

A run of a pipeline runs its own models and the models of every sub-pipeline under it, in one run. The models run in the order they read each other, across all of them. In a run of Fernhill's `revenue`, `revenue/daily_by_clinic` runs first. Then `revenue/clinic_summary` and `revenue/forecast/next_month` run, side by side. `revenue/outlook` runs last, because it reads the forecast. A model that fails blocks only the models that read it. A retry of a pipeline's run runs what the pipeline holds at the time of the retry, with its sub-pipelines.

A backfill of a pipeline covers its sub-pipelines in the same way, in one run sliced by the range. A model of a paused sub-pipeline is skipped.

A pause of a pipeline holds its sub-pipelines too. A sub-pipeline can have a pause of its own. When you resume the parent, that pause stays.

The run's plan lists the models by pipeline and sub-pipeline, and says which models a pause skips. Each group counts its own models and its sub-pipelines apart, for example "3 models and 1 sub-pipeline". The sub-pipeline's group counts its models, so the groups add up to the run. The run's page groups the model runs in the same way. On the parent's page, each sub-pipeline is a group in the models' column, which opens in place.

## Where a model's rows come from

A model's rows come from one of three places.

- **A `SELECT`**, the SQL model: one `SELECT` over the workspace's tables, run by Volvel in the workspace's database. Most models are this.
- **Code**, the code model: TypeScript that yields rows, run on the tenant's worker, as a script is. Use it for what a `SELECT` cannot reach, such as an API's answers, through a connection. Its rows can be the API's items kept whole, as JSON, for a SQL model to flatten, so that a change in the API's shape is an edit to the SQL.
- **A data source's table**, the extract: a worker reads the table and Volvel copies it into the derived table, so that SQL models can join it with the workspace's own tables. A worker reads it, not Volvel, so a database that only a worker in a particular place can reach is copied too.

Whatever the rows come from, Volvel writes them into the derived table itself, with the model's write mode and tests, in one transaction. A worker hands over rows, and never writes a table. Fernhill's `supplies/vetsupply_orders` is a code model that keeps its supplier's orders as they come, `supplies/order_lines` flattens them in SQL, and `vetbase/visits` is an extract of the visits of its old practice system.

## Where a model is kept

A model is kept where it was last deployed from, and every screen says so with one of two phrases.

- **In the repository.** The model came from the tenant's repository with `volvel deploy`, from CI, or from a git sync pull that changed it. Its editor is read only, and you change it in the repository.
- **In the console.** The model was made in the console, or it was taken over and its draft deployed. You change it in its editor, and a change is a draft until it is deployed.

**Take over…** moves a model from the first place to the second. Once its draft is deployed it is kept in the console, and a deploy of the repository is refused until `volvel pull` brings the console's change into the repository, or `--force` takes the model back. See [Take over a repository model](../../how-to/pipelines/take-over-a-repository-model).

A model is written in a dev workspace and promoted to a production workspace. A production workspace shows its models as they were deployed and does not change them.

## How a run writes

A run reads every row its inputs hold, runs the `SELECT`, and writes the result into the derived table in one transaction. A model set to read only new rows reads a window instead: the rows past the highest value its table holds, less a lookback for rows that arrive late. A backfill reads a range of days, a slice at a time, and a partitioned model rewrites whole days, weeks or months. The model's write mode says how.

| Write mode | What the run does with the rows |
| --- | --- |
| `replace` (the default) | Puts the `SELECT`'s rows in place of all the rows there were. |
| `append` | Adds the `SELECT`'s rows to the rows there are. |
| `merge` | Adds a row whose `mergeKey` is new, and changes the row that has it, only where a value changed. The row keeps its ID. The key is one to five columns. |
| `history` | Keeps each version of a row: when the values of a key change, its current row is closed and a new one opened. Volvel adds `valid_from`, `valid_to` and `is_current`. The key is `mergeKey`. |

In the console a model's **How it updates** is one of five: **Rebuild the whole table** (`replace`), **Add new rows** (`append`), **Rewrite recent days** (`replace` reading only recent rows), **Update rows by key** (`merge`) and **Keep every version** (`history`). `daily_by_clinic` merges on `day` and `clinic`: each run adds the days that are new and changes a day whose figures moved. `clinic_summary` replaces: it is small, and every run counts it again. Fernhill's `practice/clinic_hours` keeps each version of a clinic's opening hours, so the hours on any past day can be looked up.

A merge needs a key that the `SELECT` gives once for each row. A `SELECT` that repeats a key writes nothing: the run fails, and says which key repeats and in how many rows.

Because the write is one transaction, a person or an app that reads the table sees the rows there were until the run is done, and then the new ones all at once. It does not see an empty table in between. A run that changed the table sends one `platform/table-changed` event, which a flow or a script can start on.

## Tests

A model can list tests its rows must pass: `not_null`, `unique`, `accepted_values`, `references` and `sql`. The console words them **Not empty**, **Unique**, **One of** and **Points to**. A model can also carry a test of its own, a `SELECT` of the rows that break it, which the console calls **SQL**.

The tests run in the run's own transaction, after the rows are written and before they are kept. A test looks at the rows the run wrote. The exception is `unique`, which looks at the whole table, because a row written now may repeat a row written before.

When a test fails, nothing the run wrote is kept. The derived table holds the rows it had, and the run ends as **Tests failing**, which is a different ending from **Failed**. The run keeps a few of the rows that broke each test, and they are on the table's **Tests** tab, so you can see what to fix. See [Find out why a run failed](../../how-to/pipelines/find-out-why-a-run-failed).

## Freshness

A model can say how old its table may be. With `freshness` set to `withinSeconds: 7200`, a table whose last successful run ended more than two hours ago is **Stale**, and the workspace's failure alert is sent once, until a run succeeds again. The least value is 60 seconds. Freshness says so and sends the alert. It does not start a run.

A model is also **Stale** when an input changed after its last run read it.

## What starts a run

A run is started by one of three things.

- **A schedule.** A cron expression and a time zone, as any schedule has. `daily_by_clinic` runs at the top of every hour, and again at 06:30 on weekdays, both in `America/Los_Angeles`. A model may have more than one.
- **Its inputs changed.** The model runs once a table it reads has changed and then been quiet for `quietSeconds` (60 by default), or has kept changing for `longestWaitSeconds` (600 by default). A burst of writes starts one run, not one for each write. Every way of writing a table counts: the row API, a script, a page action, an app and an import of rows. One change starts a model once, also when that run fails. A new change, a new version of the model or a person starts it again. A run that stopped before it could try the change is different: for example, the database restarted, or its disk was full. Volvel starts the model again after 30 seconds, and waits longer after each such run, up to 30 minutes. If the connection is lost while the rows are being saved, Volvel first asks the database if they were saved. The model does not run again until the database answers, so no row is added twice. If there is no answer after 5 minutes, Volvel sends the workspace's failure alert. If the database will not come back, cancel the run. Then look at the table, because Volvel does not know if the rows were saved. A schedule or a new change in its inputs can start the model again, and so can a person. In a copy of a workspace, made by a clone with data or by an import, a model does not run again for what it had read in the original. Sometimes Volvel does not know whether an append model had already added the newest rows: for example, the model was running, or its inputs were written, while the copy was made. Then the model shows **Stale**, says why, and does not start by itself for those rows. Look at its table. If rows are missing, use **Run a full refresh…** in the model's **Run** menu, which makes the table again from the rows that the inputs hold now. Do not use **Run this model** for this: it adds all the rows that the SELECT gives, also those that the table has already. A later change of an input starts the model as usual, when its triggers are not paused.
- **A person.** From a pipeline's page or the model editor, with `volvel run`, with the API, or by asking [the assistant](../../reference/assistant). All of them need `model_run:write` in the workspace. The assistant shows what it will run on a card first, and in Auto runs without one only the models and pipelines that a tenant admin listed. A run that has ended can be run again from [its page](../../reference/screens/operate/pipeline-run): as it was asked, only the models that did not succeed, or from one model.

A model with no schedule and no inputs trigger runs only when someone asks.

### A run starts what reads the model

A run that a schedule or an inputs change starts also runs the models that read the model's table, directly or not, in order. A run by a person runs one model unless the person asks for more. **Run** on a model runs it alone, with what it reads first, or with every model that reads it, and **Run the pipeline** runs every model of its pipeline. Each choice says what it will do before it is pressed.

Each model of the run waits for the models it reads. When one of them fails, or fails its tests, the models that read it are **Blocked**: they do not run, and their tables keep the rows they had. The other models of the run go on. The run ends as failed when any model of it did not succeed.

A model with a pause on it, or in a paused pipeline or sub-pipeline, is skipped in a run that a schedule or an inputs change starts, and in a run by a person that did not name it. The models after it run on the rows it had. A person's run that names the model still runs it. A dev workspace starts with its triggers paused, so a schedule there does not fire until the triggers are resumed, and its models show **Paused**.

A model runs once at a time. A second run of it waits behind the first. A schedule or an inputs change that finds a run of the same model already waiting to start does not make another, because the run that waits will read the newest rows. The slices of a backfill do not count here, because each reads only its own days. The new run waits behind them.

## Who a model runs as

A model reads every row of the tables it reads. Your own access to rows, and the row rules of an input, do not narrow what a run reads. The derived table has its own `rules` and its own `data:read`, and they decide who reads its rows.

So a derived table can show rows that some people cannot see in an input. The deploy review warns under **Check before deploying** when a model's table may show someone rows an input hides: its table shows every row and an input's rules decide, or it has rules and an input keeps each person to their own rows. Give the model rules as strict as those of its inputs. An input that lets everyone read hides nothing, and a model whose rules are each one of an input's is as strict, so neither is warned of. When both have rules that differ, the review cannot tell from the rules alone which is stricter, because the model's columns are not the input's. It notes them under **Rules to check** instead: read both, and check that the model's show no one what the input's would hide. Fernhill's two models carry `rules` that keep a person to the clinics of their groups. `revenue/daily_by_clinic` reads `invoices`, whose rules say the same through `clinic.code` and also let a client read their own invoices, so the review notes it, and its file says why its rules differ.

The editor's **Preview** is different: it reads as you do, so rows your access hides are left out of it.

## Limits

| Limit | Value | Set by |
| --- | --- | --- |
| One statement of a run | 5 minutes | `MODEL_STATEMENT_TIMEOUT_MS`, up to 1 hour |
| Rows one run writes | 1,000,000 | `MODEL_ROWS_MOST` |
| Model runs at once in a workspace | 2 | A tenant admin sets it for a workspace, from 1 to 10, in its settings; until then the instance's `MODEL_RUNS_AT_ONCE` |
| SQL in one model | 20,000 characters | The model's definition |
| Tests in one model | 50 | The model's definition |

The first two are an operator's settings, and so is the default of the third: see [sizing and scaling](../../../self-host/explanation/running/sizing-and-scaling). A run that passes the time or the rows fails, says which limit it passed, and leaves the table as it was.

## Where the rows are kept

Every derived table is a table of the workspace's Postgres database, as the tables people fill are. Apps, dashboards, queries, scripts and row rules read it with no second path, and an instance needs no store besides Postgres and its object store. A separate analytical store for large tables was measured and not chosen for now: see [Where a pipeline's rows are kept](where-pipeline-rows-are-kept).

## What is not there

A SQL model reads the tables of its own workspace, and only an extract reads a data source. Custom SQL tests are not there: the four tests above are the ones a model has. A table that is stale is not rebuilt on its own: freshness sends the alert, and a schedule or an inputs change starts the run.
