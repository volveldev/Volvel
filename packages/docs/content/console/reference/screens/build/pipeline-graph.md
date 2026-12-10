---
title: The pipeline graph
description: "Every control, state and permission of a pipeline's graph: its models and the tables they read drawn in the order they run, with their statuses, the list that shows the same graph, the drawer of a model, the pipeline's pause, and how a model is run or paused."
subjects: [pipelines, models]
since: "0.10"
---

A pipeline's graph draws one pipeline's models. Each model is one card with the derived table it builds, the tables a model reads are plain cards, and a line runs from a table to each model that reads it. The models of other pipelines that it reads, or that read it, are drawn too; nothing else is. A model runs after the models it reads, so the graph reads from left to right in the order they run. A **List** view shows the same graph as a table, for the keyboard and for screen readers. A phone has both.

The graph opens from **Open pipeline** on a lane of [lineage](pipelines#lineage), from a pipeline's name or **Open pipeline** on [the Pipelines screen](pipelines), from a model's chip or card in lineage, from the pipeline's name in the title of [the model editor](model-editor), and from a model's name there in a production workspace. It is in the **Build** area, under **Pipelines**, at `pipelines/p/{pipeline}`, with the model chosen as `?model=`. An address of the workspace's graph from before 0.12.2, `pipelines/graph?…`, opens the new place: one that names a model (`model=` or `focus=`) opens its pipeline with it chosen, one that names a folder (`folder=`) opens that pipeline, `view=list` opens the list of pipelines, and any other opens lineage. F1 (**Help for this page**) opens the help topic `build-pipelines`.

::screenshot{name=console/pipeline-graph alt="The graph of the revenue pipeline: the tables clinics and invoices on the left, and the models revenue/daily_by_clinic and revenue/clinic_summary, each card with its status, rows and tests."}

The title is the pipeline's name, and under it what its `pipeline.yaml` says it is for. Beside the title, **Pause this pipeline** holds the schedules and the "inputs changed" starts of every model in it ("Its schedules and inputs-changed starts wait. Run still runs."); pausing takes `trigger:write`. **Lineage** opens lineage. A graph with more than 200 nodes (models and tables) is laid out in the background. A pipeline no model is in says "No pipeline *name*", with **Every pipeline**.

## Controls

### The toolbar

| Control | What it does |
| --- | --- |
| **What the graph shows**: **Deployed**, **With drafts** | In a dev workspace, whether the graph is what is deployed or what it will be once the drafts are deployed. A draft's models and lines are marked. In the address as `?show=drafts`. |
| **View**: **Graph**, **List** | The canvas or the list, at every width. The graph is the default. In the address as `?view=list`. |
| **Find a model or a table** | Dims the cards whose path does not hold the words typed, and keeps the rows of the list that do. In the address as `?q=`. |
| **Which models**: **All**, **Only failing or stale** | **Only failing or stale** keeps the models whose status is **Failed**, **Tests failing**, **Blocked** or **Stale**, with the tables and models they read. Each chip carries a count. In the address as `?only=attention`. When the runs cannot be read (see **Runs not read**) the chip is not offered, and `?only=attention` shows every model. |
| **Show all** | Shown with "Around *model*: *N* up, *N* down." after **Focus here**: ends the focus. |

### The canvas

The canvas has buttons to zoom in, zoom out and fit the graph, and a map of the whole graph that can be shown or hidden (**Map of the graph**); a phone has no map. Scrolling the page does not zoom it. On a touch screen, drag to move around it and pinch to zoom. The graph opens, and the fit button fits it, at a size its cards can be read at: a graph too wide for the window at that size opens on its first column, where the models that run first are. Choosing a card opens its drawer and puts it in the address (`?model=`).

| Card | What it shows |
| --- | --- |
| A model | What starts it ("By hand", "On schedule every hour at :00", "When its inputs change"), its path, a **Draft** mark when a draft touches it, how it writes ("Replaces all rows", "Adds rows", "Merges on *key*"), its status, its rows ("No table yet" before it is built), its tests ("No tests" or "N tests") and where it is kept. Its edge takes the color of its status. A model only a draft makes has a dashed edge. |
| A table | A table a model reads: its path and "Table · N rows", or "Not a table in this workspace" when no table is at the path. A data source's table an extract copies: its name and "Data source · *source*", or "Not set up here" with a warning mark when the source is not set up in this workspace. |

A line is a read: the model on the right reads the table on the left. In **With drafts**, a line only a draft makes is dashed. The legend under the canvas says so, and adds what a dimmed card means while a search or a run is being chosen.

### The list

The list is in the order the models run. Choosing a row opens the drawer.

| Column | What it shows |
| --- | --- |
| **Model** | The path and a **Draft** mark. |
| **Pipeline** | The model's pipeline, or "Not in a pipeline". |
| **Status** | The model's status. |
| **Reads** | The models and tables it reads, with "(table)" for a table. |
| **Read by** | The models that read its table. |
| **Last run** | When its last run ended: the time with seconds for today, the date for another day, or "Never". |

A narrow window drops **Pipeline** and **Last run**, then **Reads** and **Read by**. A search or filter that keeps no model says "No model matches", with "Try another word, or show every model."

### The drawer of a model or a table

The drawer opens beside the graph from 1280 px wide and as a sheet on a narrower window. On a phone (narrower than 768 px), on the graph, it is a sheet over the bottom of the graph, which stays in use above it: it opens at half the graph's height, its grip (**Make the details taller**, **Make the details shorter**) or a drag makes it taller or shorter, and **Close the details**, :kbd[Esc] or a drag down closes it. In the list a phone's drawer takes the screen. It is headed **Model and derived table** or **Table**, with the path as its title.

For a model:

| Part | What it holds |
| --- | --- |
| Tags | **Derived**, **In the console** or **In the repository**, and a **Draft** mark. |
| Status | The status, with what readers see now ("Up to date with its inputs. Readers see rows built from the newest ones."). The error of a failed last run, in red. Its description. For an extract whose data source is not set up here: "*source* is not set up in this workspace, so a worker has nothing to read: the extract's runs fail, and the models that read it are not run. Connect it on Data sources, then deploy again.", whose link opens **Data sources** with its **Connect database** form open on the source. |
| Facts | **Last run**, **Next run**, **Pipeline** (or "Not in a pipeline"), **Writes** (how it writes, and what its last run wrote), **Rows**, **Tests** and **Starts**. |
| **Reads**, **Read by** | The models and tables it reads and the models that read it, each a button that chooses it. |
| **Show only its neighborhood** | **Levels up** and **Levels down**, each 1, 2, 3 or All, and **Focus here**, which keeps that neighborhood. |
| **Schedule** | **Pause** or **Resume** for this model. A pause holds the model's schedule and its "inputs changed" starts. A person's Run still runs it. When its pipeline is paused the model says "Its pipeline is paused, so it does not run on a schedule or when its inputs change.", and when the workspace or the instance holds every model it says "Every model in this workspace is paused." or "Every model on this instance is paused." and "It is resumed where it was paused." Pausing takes `trigger:write`. |
| **Run** | **Run…**, **Run with what reads it…** and **Run from here to…**, and for a model that reads only new rows **Run a full refresh…** and **Backfill…**. Each first shows what the run would change: for a model that reads only new rows, the window it will read, or that a full refresh reads every row and replaces the table whole (a history keeps every version). A model that nothing reads says "No model reads it, so it runs alone." A model only a draft makes says "Only a draft makes this model: it can be run once it is deployed." Shown from 768 px wide. On a phone the graph shows status only, and the drawer says "On a phone the graph shows status only. A run or a backfill is started from a wider screen, where what it would change can be read first." |
| **Backfill…** | A sheet that runs the model over a range of days, a slice at a time: **From** and **To, included** (with the quick picks **Last 7 days** and **Last month**; days start at midnight UTC), **Slice** (a day, a week from Monday to Sunday, or a month; a partitioned model is cut into its partitions and offers no other), and **With what reads it**. Before it starts it says how many slices and model runs it makes, the models (an incremental model that reads it runs the same slices, any other once after the last), what each slice does to the rows of its days, and, as a guide, what the model's last slice of the same grain wrote and about how many rows the range's slices write (nothing, when no slice of that grain has run: never the table's size). A range of more slices than the instance allows (366 unless `BACKFILL_SLICES_MOST` says otherwise), a model that reads by an integer, or a range before what a partitioned model keeps is refused there, in the instance's words. **Backfill N slices** starts it and opens its run. The same as `volvel run <model> --from <day> --until <day> --check`, then without `--check`. |
| Footer | **Open editor**, which opens [the model editor](model-editor), and **Open its table**, which opens its [derived table](../data/derived-table). |

For a table, the drawer shows where it is kept when that is known, **Rows**, **Read by**, and the footer button **Open the table**. A table a model names that the workspace does not have says "A model reads it, but the workspace has no table at this path" (and ", deployed or in a draft" in **With drafts**).

### Running models

| Step | What you see |
| --- | --- |
| **Run…** | A sheet titled **Run this model**. It says "This run changes N tables" and about how many rows they hold, which tables are **Rebuilt from scratch** (a replace model), what reads each table and whether it reads it in a draft. |
| **Run with what reads it…** | **Run with what reads it**: the same, for "This run and the models after it". |
| **Run from here to…** | The graph dims what the model does not reach. Choose one or more of the models it reaches. A notice says "Run from *model* to the models you choose." and how many are chosen, with **Cancel** and **What this run changes**, which opens **Run from here to the models chosen**. |
| **Run** or **Run N models** | Starts the run. The console says "Started a run of N models." with the link **Open the run**, which opens [the pipeline run page](../operate/pipeline-run). **Close** shuts the sheet. Without `model_run:write` the button is disabled and says "Starting a run of a model takes the permission to run models (model_run:write) in this workspace. Ask whoever manages roles in this tenant." |

In **With drafts**, the sheet says "A run runs what is deployed. A model in a draft runs as it is once it is deployed." A refusal is shown in the sheet. A run starts a pipeline run, which is listed in [Runs](../operate/runs).

## States

| State | What you see |
| --- | --- |
| Loading | "Loading the pipeline graph". |
| Not loaded | The error state, "the pipeline graph" or "the graph with its drafts", with a retry. |
| Runs not read | A notice, "The runs of these models could not be read, so their statuses are not known. Try again." with **Try again**. Without `model_run:read` the notice says "Each model's status and last run are not shown: they take the permission to see the runs of models (model_run:read) in this workspace. Ask whoever manages roles in this tenant." and has no button. Either way each model's status reads **Not known** in the list, not **Never built**, and **Only failing or stale** is not offered. |
| No such pipeline | "No pipeline *name*", with "No deployed model is in a pipeline of this name. It may have been renamed or removed, or only a draft has it." (or, in **With drafts**, "No model, deployed or in a draft, is in a pipeline of this name."), **Every pipeline**, and in a dev workspace **Show drafts too**. |
| Filtered to nothing | "No model is failing or stale", with "Every model's last run kept its rows, and none has an input that changed since.", or "Nothing to show", with "Nothing matches what is chosen." and **Show every model**. |
| Laying out | A large graph says "Loading the layout of N nodes" until the layout is done. |
| Live | The statuses follow the workspace's live stream. While it is not connected they are read again every 10 seconds. |

## Permissions

| Action | Needs |
| --- | --- |
| See the graph | `resource:read` |
| See statuses, last runs and next runs | `model_run:read` |
| **Run…**, **Run with what reads it…**, **Run from here to…**, **Run a full refresh…** | `model_run:write` |
| **Pause**, **Resume**, **Pause this pipeline** | `trigger:write` |
| **Open editor** | The editor opens for `resource:read`; changing the model there takes `resource:write` |

See the [permissions reference](../../../../administer/reference/permissions).

## Related

- [Pipelines](pipelines): the list of pipelines, and lineage.
- [The model editor](model-editor): write and check one model.
- [Derived tables](../data/derived-table)
- [Runs](../operate/runs)
- [The pipeline run page](../operate/pipeline-run): a run started here, model by model.
