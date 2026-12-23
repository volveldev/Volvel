---
title: The pipeline run page
description: "Every control, state and permission of the page of one run of models: the models of the run as a list and as a graph, each model's run with its rows, tests and statement, Cancel run, and the retry choices."
subjects: [pipelines, runs]
since: "0.10"
---

A run of models, a request to run one model or several, has a page of its own at `pipeline-runs/<id>` in its workspace. It lists the models of the run in the order they run, draws them as a graph, and shows the run of the model chosen: what it read and wrote, how its tests went, and the statement that ran. A script run or a flow run has [a page of its own](run-page).

The page is reached from the [Runs](runs) list (a model run's row, its **Open** item, or **Open full view** in the inspector), from **Open the run** in the message after **Run** on [a pipeline's page](../build/pipeline-page), from its **Runs** tab, from the time of a run in the **History** of a [derived table](../data/derived-table), from a pinned or recent entry, from an audit entry, from the assistant's card for a run, or by its address. A model's run has an address too, `pipeline-runs/<id>/models/<model run id>`, which opens the page on that model and can be shared. If the run has no such ID, the page says it is not found and links to **Go to the runs of models**.

## What the page shows

### Header

| Item | Shows or does |
| --- | --- |
| Run ID | The ID, with a copy button. |
| Name | The model the run was asked for, a link to its page. A run of a whole pipeline shows the pipeline's title from its `folder.yaml`, with its path beside it in code type, as a link to the pipeline's page. A pipeline with no title shows its path. The run keeps the title that the pipeline had when the run started. The breadcrumb and the browser tab say "Run of" and the same name. |
| State | The state pill: running, succeeded, failed, or canceled. |
| Time | How long the run took, counting while it goes. |
| Started by | What started it: by hand (and from where: the console, the CLI, the API or the assistant), a schedule, its inputs changing, or a retry. |
| version *n* | The deployed version the run used. |
| "This model alone" or "Asked for *model*, to *models*" | What the run was asked for. A run of a model with what reads it says "Asked for *model*, and every model that reads it"; one of several models lists them. |
| **Retry of a run** | On a run that retries another: links to that run. |
| **Cancel run** | While the run goes. Asks "Cancel this run?" ("Models still waiting do not run. One that is running is stopped, and its table keeps the rows it had, unless its new rows are already being saved.") with **Cancel run** and **Keep running**, then says "Canceled. Models that were waiting will not run." |
| **Re-run** | A menu, once the run has ended: **Retry what failed (N models)…** and **Again, as asked…**. See below. A backfill's says **Retry the slices that did not succeed (N slices)…**, with the models that run once after them. |
| **Copy as curl: run this again as asked** | Copies the `POST …/pipeline-runs/<id>/retry` call with an empty `{}` body, which asks for the same request again. |

Without `model_run:write`, **Cancel run**, **Re-run** and the retry buttons are disabled and the reason is written beside them.

### The failure notice

A run that failed says, above the models, "Failed at *model*:" with the model's error. The model is a link to its run. If another model is chosen, **Show *model*** chooses it. A run that has an error and no failed model shows the error in a notice, in blue if the run was canceled.

### A backfill's progress

A backfill, a run over a range of days in slices, has a panel above the models named for its range, "Backfill, 1 to 28 February 2026, by week". It counts the slices as they end ("2 of 5 slices done, 1 failed, 2 not run", with running and waiting while it goes) with **Show the slices**, which opens the page's **Slices** view: each model's slices as a grid of partitions, newest first, where a cell shows its run and a range of cells can be run again in the backfill's sheet. On a phone the panel is shown as it is: a backfill's progress and history are followed at every width, and one is started from a tablet's width up, from [a pipeline's page](../build/pipeline-page), [the model editor](../build/model-editor) or [a derived table's page](../data/derived-table).

### The models of the run

Two tabs, **List** and **Graph**, at every width, kept in the address as `?view=graph` (the list is the default and is not written). A backfill of a partitioned model has a third, **Slices** (`?view=slices`): its range, newest first, as the grid of the [Partitions tab](../data/derived-table#partitions), "The slices of this backfill, by model", a row for each model it ran by slices, each cell a slice's run, kept on this page when opened, and updated as each slice ends. On a touch screen the graph is dragged to move around it and pinched to zoom. From 1920 px the models stand beside the model chosen; below that, the model chosen is under them.

**List.** A table named "Model runs in run order": one row for each model, in the order they run. Choose a row, or press :kbd[Enter] on it, to see that model's run.

| Column | Shows |
| --- | --- |
| **Model** | The path, and "After *models*" for the models of the run that it reads. |
| **Status** | The model run's state. |
| **Rows written** | "*N* new, *N* changed, *N* removed", or "No row changed", once the model has ended. |
| **Tests** | "*N* passed" or "*N* of *M* failed", or "None ran". |
| **Took** | How long it ran. |

A narrow window drops **Tests** first, then **Rows written** and **Took**.

**Graph.** Each model is a card, with its state, and how it stands: "Running", "Waiting its turn", "Waiting for its inputs", "Queued", "Took *time*" or "Did not run"; its rows ("Nothing written yet" before it has ended) and its tests ("No tests ran" if it has none). A line runs from a model to each model that reads it. A model runs after the models it reads, so the graph reads from left to right. Choose a card to see its run, or Tab to it and press :kbd[Enter]. The line under the graph says "A model runs after the models it reads. Choose one to see its run; the List says the same for the keyboard."

### A model's run

The panel for the model chosen. When the address names none, it is the first model that failed or failed its tests, else the one running, else the first that waits or is queued, else the first. If the address names a model run that is not in this run, a notice says "The model run in the address is not part of this run." and which model is shown instead.

| Item | Shows or does |
| --- | --- |
| Title | The model's path and its state. |
| **Open the model**, **Open its table** | The model, and the table it builds. |
| A notice | Where the model run stands. See the states below. |
| **Retry this model** | Once the run has ended: runs this model alone again. Asks "Retry *model*?" |
| **Retry from here (N models)** | Once the run has ended, and when other models of the run read this one: runs it and every model of the run that reads it, directly or not. Asks "Retry *model* and what reads it?" |
| **Queued**, **Started**, **Finished**, **Took** | When the model run was queued, started and ended, and how long it ran. "—" where it has not happened. |
| **Writes** | How the model updated its table on this run: "Rebuilds the whole table.", "Adds rows.", "Rewrites whole months: November and December 2026." or "Updates rows by *key*." |
| **Rows** | **Read**: each input, with how many of its rows the run read ("No input was read" if none). A `SELECT` can go over the same table more than once. The number is then never more than the rows that the table holds. **Its SELECT gave**: the rows the `SELECT` gave. **Written**: "*N* new, *N* changed, *N* removed". A run whose tests failed keeps its counts of what it read and what its `SELECT` gave, and **Written** says "Nothing was kept: its tests failed, and its table holds the rows it had." A model that is running says "Counted when it ends: its rows are written all at once." One that ended without writing says "Nothing was written: its table keeps the rows it had." |
| **Tests** | Each test as a sentence with **Passed** or **Failed**, how many rows failed it, and a few of the rows that did. A model with none says "The model holds its rows to no test."; one that stopped before its tests, "No test ran: the run stopped before its tests."; one that has not got there, "Its tests run once its rows are written, before they are kept." |
| **The statement that ran** | The SQL, with **Copy the statement**. Before it starts, "Built from the model's SQL when it starts."; if it did not get as far as writing, "None: it did not get as far as writing." |

### Retry

A run that has ended can be run again three ways. Each asks first, says which models run again ("Runs again: *models*. Each model reads its inputs again, on what is deployed now."), and starts a new run, which the console opens. The new run says **Retry of a run**. Nothing is copied from the old run.

| Choice | Where | Runs |
| --- | --- | --- |
| **Again, as asked…** | **Re-run** menu | The same request again: the same models, asked for the same way. |
| **Retry what failed (N models)…** | **Re-run** menu, offered when a model failed, failed its tests, was blocked or was canceled | Those models. |
| **Retry this model** | A model's run | That model alone. |
| **Retry from here (N models)** | A model's run that others read | That model and every model of the run that reads it. |

The API takes the same choices: see [Models in detail](../../../../develop/reference/pipelines/models-in-detail#the-routes). The palette offers, on this page, under **This run**: **Cancel this run** while it goes, otherwise **Retry what failed** (when a model needs it) and **Run again as asked**; and **Open *model* in the editor** and **Copy the run ID**.

A model can also be run from the [assistant](../../assistant), which records the run as started from it.

## States

| State | What the page shows |
| --- | --- |
| Loading | A loading mark. |
| Not found | "Go to the runs of models" beside the not-found notice. |
| Error | The error with a retry. |
| Live | While the run goes, the models, their states and counts update. If the live stream is not connected, the page asks again every 3 seconds. A read that failed and is being tried again shows "Reconnecting…". |
| No model | "No model to run": "This run asked for no model that is deployed." |
| A model **Failed** or **Tests failing** | A red block: "Why it failed", or "Why its rows were not kept", with the message. "It stopped without saying why." if it gave none. |
| A model **Blocked** | The message, or "A model it reads did not succeed, so it was not run." |
| A model **Skipped** | The message, or "It is paused, so it was not run." |
| A model **Canceled** | The message, or "The run was canceled before it ended. Its table keeps the rows it had." |
| A model **Waiting** | "It starts when *models*, which it reads, has succeeded in this run." or, behind another run of the same model, "Another run of this model is going: it starts when that one ends. A model runs once at a time." |
| A model **Queued** | "Queued: it starts when the workspace runs fewer models than it may at once." The number is the workspace's [**Model runs at once**](../configure/settings). |

## Permissions

| Action | Needs |
| --- | --- |
| See the page, the models of the run and each model's run | `model_run:read` |
| **Cancel run**, **Re-run**, **Retry this model**, **Retry from here** | `model_run:write`, at the workspace |

A control held back says "It needs `model_run:write`." and whom to ask for access. The server decides again when you press a control.

## Related

- [Runs](runs): the list, with each model run's row and inspector.
- [The run page](run-page): the page of a script run or a flow run.
- [A pipeline's page](../build/pipeline-page): where a run starts.
- [Derived table](../data/derived-table): the table a model builds, and its **History**.
- [Find out why a run failed](../../../how-to/pipelines/find-out-why-a-run-failed)
- [How pipelines work](../../../explanation/pipelines/how-pipelines-work)
