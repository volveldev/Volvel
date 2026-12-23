---
title: A pipeline's page
description: "Every control, state and permission of a pipeline's page: what feeds it, its models in the order they run and what uses them, the panel of a model, Run and what each choice will do, its runs, and its settings: its description, where it lives and its pause."
subjects: [pipelines, models]
since: "0.12.2"
moved_from:
  - console/reference/screens/build/pipeline-graph
---

A pipeline's page shows one pipeline: the tables it reads from outside, its models in the order they run, and what uses the last of them. It has three tabs: **Models**, **Runs** and **Settings**. It is in the **Build** area, under **Pipelines**, at `pipelines/p/{pipeline}`, with the tab as `?tab=runs` or `?tab=settings`, the model chosen as `?model=`, the view as `?view=list`, and what is typed in the search as `?find=`, so a reload, Back or a shared link keeps them.

The page opens from a pipeline's name or **Open** on [the Pipelines screen](pipelines), from **Open pipeline** on a lane of [lineage](lineage), from a model's chip or card in lineage, from the pipeline's name in the title of [the model editor](model-editor), and from a source's count of the models that read an extract. An address of the workspace's graph from before 0.12.2, `pipelines/graph?…`, opens the new place: one that names a model (`model=` or `focus=`) opens its pipeline with it chosen, one that names a pipeline (`folder=`) opens that pipeline, `view=list` opens the list of pipelines, and any other opens lineage. F1 (**Help for this page**) opens the help topic `build-pipelines`.

::screenshot{name=console/pipeline-page alt="The page of the Revenue pipeline, its path revenue beside the title: the tables invoices and clinics under From, then its models in run order, each card with what it does, its status, rows, tests and what starts it, then the closed group of its sub-pipeline Forecast."}

## The heading

The title is the pipeline's title, from its `folder.yaml`, with its path beside it in a monospaced font. Without a title, the title is its path. Then **Pipeline**, and a **Draft** mark when a draft changes its `folder.yaml` or one of its models. Under it is its description, from its `folder.yaml`: in a dev workspace, when the console keeps the pipeline, pressing it edits it in place, and saving writes a draft of the file: "Saved the description as a draft of its folder.yaml." With no description, it says "Say what this pipeline is for". Then its facts, as [the Pipelines screen](pipelines) says them: its status ("Fresh", "Failed", "Paused" and the others, with "*n* of *m*" when not every model shares it), what starts it ("Every day at 02:00, Pacific", "By hand"), its last run ("Last run 03:13, took 1.7 s") and where it lives (**Repository**, **Console** or both). A pipeline the repository keeps says "Read-only. The repository owns this pipeline; change it there, or take it over to change it here.", with **Take over…** where the console may take it.

| Control | What it does |
| --- | --- |
| **Model** | Opens [New model](model-editor#a-new-model) over the page, in this pipeline. Shown in a dev workspace, with `resource:write`, when the console keeps the pipeline. Narrower than 768 px, it is **Add a model** in **⋯**. |
| **Run ▾** | **Run the pipeline**, and **Backfill…** when every model reads only new rows and they are stored the same way. See [Run](#run). |
| **⋯** | **Pause this pipeline** or **Resume this pipeline** (`trigger:write`, once a model is deployed). **Rename…** and **Move…** (a dev workspace, `resource:write`), also for a pipeline the repository keeps. **Delete…** (a dev workspace, `resource:write`, a pipeline the console keeps). |

**Rename…** and **Move…** open the dialog that moves any folder, as on [All resources](resources#a-folders-actions). A pipeline is a folder, so its models, its sub-pipelines and its `folder.yaml` move together, with their tables, in one batch of drafts. The dialog lists what moves, and what outside the pipeline names its models or reads their tables, and it changes those too. Models that the repository's code defines move, and stay the repository's: the dialog says what to write in the code. **Move** and the number of resources saves the drafts, and the page opens at the new path. See [Folders](../../../../start/explanation/folders#moving-a-folder).

**Delete…** asks "Delete *path*?", says what it deletes, such as "A draft deletes its 3 models, with those of its 1 sub-pipeline, and its folder.yaml. Once deployed, their tables are dropped.", and lists what reads its tables. **Delete** saves the drafts, and **Cancel** closes it. A pipeline that was only ever a draft is gone at once. Either way the list of pipelines opens.

## Models

**Find in this pipeline** dims the cards, or keeps the rows, whose path or description does not hold the words typed. **View**: **Graph** or **List**; a phone opens on the list.

### The graph

The graph is three columns. **From** holds what the pipeline reads from outside it, as dashed cards: a table ("Table · N rows"), a data source's table an extract copies (its source's name, and "Not set up here" when the source is not set up in this workspace), or a model of another pipeline. **Models, in run order** holds the pipeline's models, each a card, top to bottom in the order they run, a line from each to the model that reads it. **Used by** holds what reads the last of them from outside the pipeline, or a dashed card that says "Nothing reads it yet. Use it in a query, an app or another model." The legend says what a dashed card, a model's card and, with drafts, a dashed line mean.

A model's card shows its path, a **Draft** mark, how it updates, in the words every page says ("Rebuilds the whole table", "Updates rows by day + clinic", "Rewrites the last 2 days, by day, stored by month", "Copies changed rows, by changed_at…"), a change found in its source or that breaks it (in red), its status, its rows, its tests and what starts it. Its edge takes the color of its status.

Pressing a card's name chooses it and opens its panel; the arrow keys move between the cards in run order, and :kbd[Enter] chooses one. The canvas has **Zoom in**, **Zoom out**, **Fit in view** and **Actual size**.

#### Sub-pipelines

A sub-pipeline is a folder of models inside this pipeline's folder. See [How pipelines work](../../../explanation/pipelines/how-pipelines-work#sub-pipelines). Each sub-pipeline is a group in the **Models, in run order** column, at the place of its first model in run order. A closed group shows the sub-pipeline's title and path, "Sub-pipeline" with what it holds, and the worst status of its models. What it holds is its own models and its own sub-pipelines, counted apart: "Sub-pipeline · 2 models and 1 sub-pipeline". The cards outside it are beside it, and a line into any of its models goes to the group. Press the group's name to open it. It grows down in place, and shows its models and its own sub-pipelines in run order, in a dashed frame. Nothing above it moves. The address keeps the groups that are open (`?open=`), so a reload shows them open.

### The list

The list is in run order. Choosing a row opens the panel. A sub-pipeline is a row with its title, its path and "Sub-pipeline · *n* models". Choosing it opens it, and its models are rows under it.

| Column | What it shows |
| --- | --- |
| **Model** | The path, what it does, "Extract from *source*, not set up here", a change found in its source, and a **Draft** mark. |
| **Status** | The model's status, or **Not known** when the runs cannot be read. |
| **Rows** | Its table's rows, or "No table yet". |
| **Tests** | "*n* of *m* pass", or "No tests". |
| **Runs** | What starts it. |
| **Reads** | What it reads. |

A narrow window drops **Rows** and **Tests** first. A search that keeps no model says "No model matches", with **Clear**.

### The panel of a model

The panel opens beside the graph from 1280 px wide, and as a sheet on a narrower window. Its title is the model's path, under what kind it is ("Model, in SQL · builds the table of the same name"). :kbd[Esc] or **Close** closes it, and the card it was opened from has the focus again.

| Part | What it holds |
| --- | --- |
| Description | The model's description. |
| Notices | For an extract whose source is not set up here, what that means and the link to set it up. A change found in a source that this model copies or that breaks it, as its editor says it. |
| Status | Its status, when it was built and what its last run wrote ("Built at 03:13. 6 new and 100 changed."), and the error of a failed run. |
| **How it works** | **Updates** (what it does), **Stored** (as one table, or by day, month or year, in UTC), **Runs** (what starts it) and **Tests**. |
| **Lineage** | **Reads** and **Read by**: a model of this pipeline is a button that chooses it, anything else a link to its page. |
| **Columns** | Its table's columns and their types. |
| Footer | **Open model** opens [the model editor](model-editor). **Run ▾** (see [Run](#run)). **⋯** holds **Open its table**, which opens its [derived table](../data/derived-table), and **Pause this model** or **Resume this model** (`trigger:write`). |

## Run

**Run ▾** is on the heading for the whole pipeline and on the panel's footer for one model. When it opens, each choice is checked with the instance, and says under its name what it will do; nothing is started.

| Choice | What it says it will do |
| --- | --- |
| **Run the pipeline** | "2 models, vetbase/visits first", and how many of them are paused and skipped. A pipeline with sub-pipelines says how many: "4 models with 1 sub-pipeline, revenue/daily_by_clinic first". |
| **Run this model** | What it rewrites: "Rewrites Dec 6 to now, about 40 rows", or that it replaces its table. |
| **Run what it reads, then it** | "vetbase/visits first, then this one". |
| **Run it and what reads it** | The models after it, or "No model reads it, so it runs alone". |
| **Run a full refresh…** | For a model that reads only new rows, and for one that adds rows on each run: "Reads every row and replaces its table whole". For a model that adds rows, the window is a warning: it says how many rows the table has now, and that the rows which the SELECT no longer gives are deleted, and you cannot get them back. **Cancel** has the focus. |
| **Backfill…** | On a model: "Rewrites the days you pick, in UTC"; on the heading: "Rewrites the days you pick, in UTC, in every model under it". It opens the backfill grid, as [the model editor](model-editor#backfill) and [the derived table](../data/derived-table) do: months, weeks or days, in UTC. On the heading it backfills the pipeline and its sub-pipelines, in one run: the sheet is **Backfill the pipeline *path***, and **What it will do** groups the models by pipeline and sub-pipeline, as a run's plan does. |

A run of the pipeline runs its sub-pipelines too. Its plan groups the models by pipeline and sub-pipeline, each with its title and its count ("2 models · 1 skipped"). A model that a pause holds says "Paused, so a run skips it", or "Paused with *folder*, so a run skips it" when a pipeline above it is paused. The button says how many models run: **Run 4 models**.

A choice the instance would refuse is grayed out, with its reason. While a run is going it says "Running since 03:36 · Open the run", and opens that run. Choosing one shows the plan, each model with what its run rewrites, then **Run** or **Run N models** starts it and says "Started a run of N models." with **Open the run**. A run runs what is deployed: a draft says so. Without `model_run:write`, **Run** is disabled and says why.

## Runs

The pipeline's runs, newest first: the [Runs](../operate/runs) list kept to this pipeline's models, with its states, its search and its window. Choosing a run opens [the pipeline run page](../operate/pipeline-run). A pipeline that has not run says "This pipeline has not run yet".

## Settings

| Setting | What it is |
| --- | --- |
| **Description** | What the pipeline is for, edited in place as on the heading, up to 500 characters. Its foot says "Writes folder.yaml · description". |
| **Lives in** | **Repository**, **Console** or **Both**, with how many files are in each, and **Take over** for a pipeline the repository keeps: "Taking it over takes its folder.yaml alone. Each model is taken over in its editor." |
| **Pause** | **Pause this pipeline**: "Its schedules and inputs-changed starts wait. Run still runs." Once paused it says who paused it and when. A pipeline held by a paused workspace says "It waits now because this workspace is paused. Resuming the workspace starts it again." A sub-pipeline whose parent is paused has the switch on and grayed out, and says "Paused with its parent, *Revenue*", with a link to the parent. The heading says the same. |

## States

| State | What you see |
| --- | --- |
| Loading | "Loading the pipeline". |
| Not loaded | The error state for "the pipeline", with a retry. |
| Runs not read | A notice that the runs of its models could not be read, with **Try again**. Each model's status reads **Not known**. |
| No such pipeline | "No pipeline *name*", with "No model is in a pipeline of this name, deployed or in a draft. It may have been renamed or removed." and **Every pipeline**. |
| No models | "Add its first model", with **Model** where models may be added. |
| Live | The statuses follow the workspace's live stream. While it is not connected they are read again every 10 seconds. |

## Permissions

| Action | Needs |
| --- | --- |
| See the page | `resource:read` |
| See statuses, last runs and runs | `model_run:read` |
| **Run ▾** | `model_run:write` |
| **Pause this pipeline**, **Pause this model** and their resumes | `trigger:write` |
| **Model**, the description, **Rename…**, **Move…**, **Delete…** | `resource:write`, in a dev workspace |

See the [permissions reference](../../../../administer/reference/permissions).

## Related

- [Pipelines](pipelines): the list of pipelines.
- [Folders](../../../../start/explanation/folders): a pipeline is a folder of models, and what a move of it does.
- [Lineage](lineage): every pipeline as a lane.
- [The model editor](model-editor): write and check one model.
- [Derived tables](../data/derived-table)
- [Runs](../operate/runs)
- [The pipeline run page](../operate/pipeline-run): a run started here, model by model.
