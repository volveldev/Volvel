---
title: Lineage
description: "Every control, state and permission of lineage: the workspace's pipelines as fixed lanes, the tables and data sources they read, and which of it is failing."
subjects: [pipelines, models]
since: "0.12.2"
---

Lineage is the second view of the **Pipelines** screen. It draws every pipeline of a workspace as a lane, with the tables and data sources they read on its left, so you can see which tables feed which pipelines and whether any of it is failing. A lane stays in the same place each time you open it.

It is in the **Build** area, under **Pipelines**, with **Lineage** chosen beside the title. F1 (**Help for this page**) opens the help topic `build-pipelines`.

::screenshot{name=console/pipelines-lineage alt="Lineage in the Sandbox workspace: a column of tables and data sources on the left, and a lane for each pipeline, with its models as chips in the order they run. The lane Revenue › Forecast is under the lane Revenue."}

## Controls

The title, the line of facts and the actions are the list's. The title is **Pipelines**, with one sentence under it ("Every pipeline in this workspace as a lane, with the tables they read. Open a lane to see its models.") and a line of facts: how many pipelines and models the workspace has, and their worst status with how many models have it.

| Control | What it does |
| --- | --- |
| **List** and **Lineage** | Switch the screen between [the list](pipelines) and lineage. The choice is in the address (`?view=list`, `?view=lineage`), and the last one chosen is kept for you in each tenant, so `pipelines` opens it again. |
| **New pipeline**, **Model** | The same as on [the list](pipelines#controls). Shown in a dev workspace and grayed without `resource:write`. |
| **Find a pipeline, model or table** | Marks the lanes, models and tables whose names hold the words typed, and says how many matches are marked. The words are in the address (`?q=`). When nothing matches it says "No pipeline, model or table here is called …", with **Clear the search**. |
| A lane's head | The pipeline's title, with its path beside it in a monospaced font, as a button that opens and closes the lane (also :kbd[Enter] or :kbd[Space]). A sub-pipeline's title has the titles of the pipelines above it first, such as "Revenue › Forecast". A pipeline with no title is named by its path. Beside it: how many models it has, its worst status (or **Paused**), a **Draft** mark when a draft touches it, and **Open pipeline**, which opens [the pipeline's page](pipeline-page). Under it, what its `folder.yaml` says it is for. |
| A model's chip or card | Opens the model on [its pipeline's page](pipeline-page), chosen. The arrow keys move between the chips of a closed lane. |
| A table's card | Opens the table's page; a data source's card opens the source's page on that table. |

## What it shows

| Part | What it shows |
| --- | --- |
| **Tables and sources** | A card for each table, and each data source's table, that a pipeline reads: its name and "Table · N rows", "Table · Not in this workspace", or "Data source · *source*" (with "Not set up here" when the source is not set up). A card is beside the first lane that reads it, with a line into each lane that does. |
| A lane | One pipeline that has models of its own, always in the same place, in the order of the folders: a sub-pipeline's lane comes after its parent's. A lane is **Paused** when its pipeline, or a pipeline above it, is paused. The models in no pipeline are the last lane, **Not in a pipeline**, which says "No pipeline page" instead of **Open pipeline**. A line on the right joins a lane to another whose models it reads. |
| A closed lane | Each model as a chip, in the order they run: a dot in its status's color, and the status in a word too when it is **Failed**, **Tests failing**, **Blocked**, **Stale**, **Running** or **Paused**. A chip a draft makes or changes is dashed. |
| An open lane | Each model as a card, left to right in the order they run: what it does, its status, rows and tests, and what starts it ("When invoices changes", "After revenue/invoice_days", "Every day at 02:00"). Opening a lane grows it down from its own top; only the lanes below move. The open lanes are in the address (`?open=`). |

The statuses are the ones [the list](pipelines#health) words. At a tablet's width the tables are a row of chips above the lanes, and each lane says what it reads. On a phone lineage opens as the list, with "Lineage is wider than this screen, so the pipelines are listed." and **Show lineage**.

An address of the workspace's graph from before 0.12.2, `pipelines/graph?…`, opens the new place; see [A pipeline's page](pipeline-page).

## States

| State | What you see |
| --- | --- |
| Loading | "Loading the pipelines' lineage". |
| No models | "No pipelines yet", with how a pipeline is written in the repository, and **New pipeline** and **Model** where you may add them. |
| Runs not read | The same notice as the list (without `model_run:read`, or when the runs could not be read); no status is drawn. |
| Search finds none | "No pipeline, model or table here is called …", with **Clear the search**. |
| Not loaded | The error state, with a retry. |

## Permissions

| Action | Needs |
| --- | --- |
| See lineage | `resource:read` |
| See statuses | `model_run:read` |
| **New pipeline**, **Model** | `resource:write`, in a dev workspace |

See the [permissions reference](../../../../administer/reference/permissions). A workspace admin holds both.

## Related

- [Pipelines](pipelines): the list of pipelines, the other view.
- [Folders](../../../../start/explanation/folders): a folder of models is a pipeline, and a folder of models in it is a sub-pipeline.
- [A pipeline's page](pipeline-page): one pipeline's models in the order they run.
- [The model editor](model-editor): write and check one model.
- [Derived tables](../data/derived-table): the page of the table a model builds.
