---
title: Derived tables
description: "Every control, state and permission of a derived table's page: the Derived tag, its facts, its rows that only a model changes, its schema, the runs that wrote it and the tests its rows are held to."
subjects: [pipelines, tables]
since: "0.10"
---

A derived table is a table that a model builds. Its rows come from the model's `SELECT`, and only the model's runs change them. Its page is the page of any table, [Tables](tables), with a **Derived** tag, a region of facts above the tabs, and two more tabs, **History** and **Tests**. This page lists what is different. What a table's grid, filters and views do is on the [Tables](tables) page.

A derived table is reached from **Data**, then **Tables**, where the list marks it with **Derived** after its name, and from **Open its table** in a model's panel on [a pipeline's page](../build/pipeline-page) and its links in [the model editor](../build/model-editor). It has the same path as the model that builds it. F1 (**Help for this page**) opens the help topic `data-tables`.

::screenshot{name=console/derived-table alt="The page of the derived table revenue/clinic_summary: the Derived tag, its status, when its rows last changed, the model that built it, the tabs Rows, Schema, History and Tests, and its three rows read only."}

## Controls

### The header

| Control | What it does |
| --- | --- |
| Title and **Derived** | The table's path, and the tag **Derived**. The tag is fixed when the table is made. |
| **Backfill…** | Only when the model that builds the table reads only new rows. Opens [the backfill grid](../build/model-editor#backfill), the same as **Backfill…** on [a pipeline's page](../build/pipeline-page): its months, weeks or days picked from a grid, in UTC, and a numbered plan of what each run rewrites before it starts. A cell or a range of cells chosen in **Partitions**, with **Backfill it…** or **Backfill these *N*…**, opens the same sheet with those cells picked. Disabled, with why, for someone without `model_run:write`. On a phone the sheet takes the screen. |
| **New model reading this** | Opens [New model](../build/model-editor#a-new-model) over the page, on SQL that selects this table's columns, in the pipeline that builds it. Every table that is not retired has it, for someone who holds `resource:write`; without it the button is not shown. |
| The description line | The table's description, how many rows it holds, and the sentence for who sees rows. It does not say how the table is managed: the facts below say **In the console** or **In the repository**, as the model does. |

### The facts

A region of four lines between the header and the tabs. On a phone it shows **Status** and **Built by** only; **Rows last changed** is in **History** and what reads the table is in **Schema**.

| Line | What it shows |
| --- | --- |
| **Status** | The status of the model, with what readers see now, in the words of [Pipelines](../build/pipelines#health): for example "Fresh" and "Up to date with its inputs. Readers see rows built from the newest ones." |
| **Rows last changed** | When a run last changed the rows, as how long ago, or "Not since it was made". |
| **Built by** | The model's path, a link to [the model editor](../build/model-editor), and where the model is kept: **In the console** or **In the repository**. |
| **Read by** | What reads the table, counted by kind ("2 models, 1 app and 3 dashboards"), then the first three, each a link, and "and *N* more" as a link to **What reads it** in **Schema**. "Nothing deployed uses it" when nothing does. |

### The tabs

| Tab | What it shows |
| --- | --- |
| **Rows** | The table's rows, read only. |
| **Schema** | The table's columns, read only. Where a table has **Definition**, a derived table has **Schema**. |
| **History** | The runs that wrote the table. |
| **Partitions** | Only for a partitioned model's table: how each partition stands. See [Partitions](#partitions). |
| **Tests** | The tests the model holds its rows to, and how they went. |

The tab is in the address (`?view=definition` for **Schema**, `?view=history`, `?view=partitions` or `?view=tests`).

### Rows

The grid, its sorting, its filters, **Columns**, the row density, saved views and **CSV** are the same as for any table. See [Tables](tables#rows). Beside them is the sentence "Built by *model*. Change the model, not the rows." There is no **Add row**, no checkbox, no edit in the grid and no **Delete row**: a row opens in an inspector that only shows it. The **Keys** popover is not shown.

### Schema

The sentence "Built by *model*. Change the model, not the rows." links to the model. The view lists the columns the model's `SELECT` gives, each with its type, then **What reads it**, **What stands for a row**, **Indexes**, **Who sees rows**, with **See it as**, and **Where it is stored**. Nothing on it changes: there is no **Add column**, **Rename table** or **Describe the table**, because the columns, the indexes and the rules come from the model. Change them in [the model editor](../build/model-editor). A column that left the `SELECT` is listed under **Retired columns**: "These left the model's SELECT. They are hidden from rows, and what they held is kept until someone deletes it here."

### History

The tab opens with how the model updates its table ("Rebuilds the whole table.", "Adds rows.", "Rewrites the last 2 days, by *day*." or "Updates rows by *key*."), then what the last run that ended wrote ("Last run: 1,204 rows.", "Last run: 32 new, 118 changed." or "Last run: 40 added."), or "Not run yet." when no run has ended. A model whose runs the page does not know says nothing of them. Then "Each run of the model writes its rows in one step: readers see the rows of the last good run until the next one ends." It then lists the runs, newest first, the newest 20.

| Column | What it shows |
| --- | --- |
| **Run** | The run's state, and its error when it has one. |
| **Started** | How long ago, a link to the run on [the pipeline run page](../operate/pipeline-run), opened on this model's run, when the run belongs to one; and what started it: "By hand", "By hand, from the console", "By hand, from the CLI", "By hand, from the API", "By hand, from the assistant", "On its schedule", "Its inputs changed", or "A retry" (with "from" and where it was asked). |
| **Rows written** | "*N* new, *N* changed, *N* removed", whichever were written; "No row changed"; or "Nothing written" for a run that wrote nothing. |
| **Tests** | "*N* passed" or "*N* of *M* failed", or nothing when the run ran none. |
| **Took** | How long the run took. |

A narrow window drops **Took**, then **Tests**.

Under the list, "Every run of *model* is in the run log, under Operate." and the link **Open the run log**, which opens [Runs](../operate/runs).

### Partitions

For a table whose model is partitioned (`partition: day`, `week` or `month`). It says how it is cut ("Cut by month on day, at midnight UTC.") and that a partition is never marked stale. A page at a time: a month of days, or two years of weeks or months, newest first. **Newer** and **Older** move a page, and the page is in the address as `&through=<year>-<month>`. **All** and **Only failed** (with how many) narrow it, kept as `&only=failed`.

A grid of the model's partitions, each cell named "*model*, *partition*, *state*" in the states of the legend under it: Succeeded, Failed, Tests failing, Running, Queued, Canceled, Blocked, "Built, no record" (rows written before the model was partitioned, with no run recorded) and Never run. The model's row says "Inputs changed since its last run" when they have. The arrow keys move between cells, :kbd[Home] and :kbd[End] go to a row's ends, :kbd[Enter] or :kbd[Space] opens a cell, kept as `&cell=`, and :kbd[Escape] lets it go. Shift with an arrow key, or Shift and a click, chooses a range of the model's partitions.

From a cell, from 768 px: **Open its last run**, and **Backfill it…** (**Backfill these *N*…** for a range), which opens [the backfill grid](../build/model-editor#backfill) with those partitions picked; it says what the run rewrites before it starts. Without `model_run:write` they are disabled, with why. Below 768 px the grid is a list: the model's states as counts, and its partitions, each with its state and a link to its run.

A page with no partition built says "No partition built in these days".

### Tests

The tab opens with "A run checks its rows against these before they are kept. When one fails, the run keeps nothing and readers keep the rows of the last good run." and, when a run has tested, "Results of the run that ended *how long ago*." Each test is the sentence the model's Tests tab says ("*column* is never empty", "Each *column* appears once"), and a rule in SQL is what it means when the model says, with its name under it, and **The rule's SQL**, which opens to show its SELECT. Each has the result of the last run that got as far as its tests:

| Result | Meaning |
| --- | --- |
| **Passed** | The test held in that run. |
| **Failed** | It did not hold, with how many rows failed it, and a sample of those rows, up to six of their columns. For a rule in SQL, "The first *N* of the *M* rows its SELECT gave." and those rows, 20 at most, in its columns' order, up to eight of them; on a phone, each row is a list of its columns and values. |
| **Not run yet** | No run has tested it yet. |

A run that failed or was blocked never ran its tests, so the tab shows the last run that did.

## States

| State | What you see |
| --- | --- |
| Never built | **Status** says **Never built**, and "It has not run yet. Readers see an empty table." **Rows** is empty. **History** says "Never built", "The model *path* has not run yet, so nothing has written this table and readers see it empty. Each run will be listed here, with the rows it added, changed and removed, and how its tests went." |
| Waits in a copy | A model that adds rows on each run, in a clone or an imported tenant, when Volvel does not know if it had read the newest rows of its inputs. Under **Status**: "This workspace is a copy. Volvel does not know if the model had read the newest rows of its inputs before the copy was made, so it does not start by itself for them." It then says how to correct the table: **Run a full refresh…**, in the model's **Run** menu. |
| Waits after a rename | A model that adds rows on each run, when a table that it reads was renamed and the last good run is from a version before 0.15. Volvel does not know if that run had read the newest rows. Under **Status**: "A table that this model reads was renamed. Volvel does not know if the model had read its newest rows before the rename, so it does not start by itself for them." It then says how to correct the table: **Run a full refresh…**, in the model's **Run** menu. |
| Waits because its table has rows | A model that adds rows on each run and that was deleted and then made again. It has the rows of before, and a run adds them again. Under **Status**: "The table of this model had rows before the model's first run." It then says to use **Run a full refresh…**, in the model's **Run** menu. After that, the model starts by itself. |
| Not run here yet | The rows came with a clone or an import of the workspace, and the model has not run there. **Status** says **Fresh**, or **Stale** when an input has a change that the model has not read. **History** says "Not run here yet", "The rows of this table came with the copy of this workspace. The model *path* has not run here. Each run will be listed here, with the rows it added, changed and removed, and how its tests went." |
| Failed, tests failing, blocked | **Status** says so, and **History** lists the run with its error. Readers see the rows of the last good run. |
| Running | **Status** says **Running**; the rows change all at once when the run ends. |
| No tests | **Tests** says "No tests", "The model *path* holds its rows to no test. A test can say a column is never empty, is unique, is one of a list, or is found in another table, or hold the rows to a rule written in SQL." with the link **Add a test to the model**. |
| Retired | A retired table has no tabs. It shows the notice of a retired table, and **Delete for good**, but not **Restore**. See [Tables](tables). |

## Permissions

| Action | Needs |
| --- | --- |
| See the page, its facts, **Schema**, **History** and **Tests** | `table:read` |
| See the rows | `data:read`, and the table's rules for who sees rows |
| **New model reading this** | `resource:write`: without it the button is not shown |
| **Backfill…** | `model_run:write`: without it the button is disabled and says why |
| Change the rows | Nobody: a model's runs write them. A write to a derived table is refused with "Built by *model*. Change the model, not the rows." |

See the [permissions reference](../../../../administer/reference/permissions).

## Related

- [Tables](tables)
- [Pipelines](../build/pipelines)
- [The model editor](../build/model-editor)
- [A pipeline's page](../build/pipeline-page)
- [Runs](../operate/runs)
