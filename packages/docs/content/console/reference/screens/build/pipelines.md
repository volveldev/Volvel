---
title: Pipelines
topic: build-pipelines
description: "Every control, column, state and permission of the Pipelines list: the folders of models a workspace holds, their health, and what starts them."
---

A model is a SQL query whose result Volvel keeps in a derived table, and it runs after the models it reads. A pipeline is a folder of models. The **Pipelines** screen lists the pipelines of one workspace, one row for each folder.

The screen is reached from **Build**, then **Pipelines**. F1 (**Help for this page**) opens the help topic `build-pipelines`.

::screenshot{name=console/pipelines-list alt="The Pipelines screen in the Sandbox workspace: a list of pipelines with each one's health, last cascade, what starts it and where its models are kept."}

The health and the last cascade come from the runs of the models. A model that has not run shows **Never built**, and a pipeline none of whose models has run shows "Never" under **Last cascade**. Reading the runs takes `model_run:read`. Without it the list says so in a notice ("Each model's status and last run are not shown: they take the permission to see the runs of models (model_run:read) in this workspace. Ask whoever manages roles in this tenant."), and **Health** and **Last cascade** say "Not known" rather than **Never built** or "Never". If the runs could not be read for another reason, the notice says "The runs of these models could not be read, so their statuses are not known. Try again." with **Try again**. The list is asked for them again every 10 seconds while the live stream is not connected.

## The Pipelines list

The list has a description line ("A pipeline is a folder of models. A model is a SQL query whose result Volvel keeps in a derived table, and runs after the models it reads."), a search box, the **Show** filter, and a table. In a dev workspace the list is the workspace as its drafts will make it, with what a draft adds, changes or removes marked **Draft**.

### Controls

| Control | What it does |
| --- | --- |
| **New model** | Opens [the model editor](model-editor#a-new-model) on a new model, at `pipelines/new`. Shown in a dev workspace only, to someone who holds `resource:write`. |
| **Find a pipeline** (the box shows "Find by folder or model") | Keeps the pipelines whose folder, or whose model's path, holds the words typed. The words are in the address (`?q=`). |
| **Show** | Chips that filter the list: **All**, **Failing** (a model's last run failed, its tests failed, or it was blocked), **Stale or never built** and **Drafted** (a draft touches a model of the folder). Each carries a count. The choice is in the address (`?filter=`). |
| A row | Chooses the pipeline and opens its inspector (`?item=`). The folder's name is a link that opens the folder's graph. |

The models at the top of the workspace, in no folder, are one pipeline named **Top level**. A folder's link opens the workspace's pipeline graph at `pipelines/graph?folder={folder}`, with the other folders collapsed; **Top level** opens the whole graph at `pipelines/graph`.

### Columns

| Column | What it shows |
| --- | --- |
| **Pipeline** | The folder, a **Draft** pill when a draft touches it, and how many models it holds ("N in a draft" when some are in a draft). |
| **Health** | The status of the folder's worst model, and, when it holds more than one model, how many have it ("All 3" or "2 of 3"). |
| **Last cascade** | When the most recent run of one of the folder's models started, as how long ago, or "Never". |
| **Started by** | What starts the folder's models on their own: **Schedule**, with its time, **Inputs changed**, or **By hand** when nothing does. |
| **Kept** | Where the folder's models are kept: **In the console**, **In the repository**, or both with how many models each. A model is kept where it was last deployed from: in the repository after `volvel deploy`, CI or a git sync pull that changed it, and in the console after a deploy of its draft. A model a draft removes counts until the draft is deployed. |

A narrow window drops **Started by** and **Kept** first, then **Last cascade**.

### Health

A model's status is one of the words below. A folder shows the first of these, in this order, that one of its models has.

| Status | Meaning |
| --- | --- |
| **Failed** | Its last run failed and changed nothing. |
| **Tests failing** | Its last run's tests failed, so its rows were not kept. |
| **Blocked** | A model it reads failed, so it did not run. |
| **Stale** | An input changed after its last run, or its last good run is older than its freshness limit. |
| **Running** | A run is under way. |
| **Queued** | A run waits for its turn, or for the models it reads. |
| **Paused** | Its schedule is paused: it runs only when started by hand. |
| **Never built** | It has not run yet. Readers see an empty table. |
| **Fresh** | Up to date with its inputs. |

A model's own status is worked out from its runs: a run under way (**Running** or **Queued**) first, then a failed, tests failing or blocked last run, then a pause, then **Never built** when it has not run, and last **Stale** or **Fresh**. The words that say what readers see ("Readers see the rows of its last good run") are the same on the graph, in the model editor and on a derived table's page.

### The inspector

Choosing a row opens the inspector, titled with the folder and headed **Pipeline**. Its body shows the status with what readers of the derived tables see now, then **Models**, **Kept**, **Last cascade** and **Started by**, then **Its models**: each model's name, its status, a **Draft** pill when a draft touches it, and its description when it has one.

A model's name opens [the model editor](model-editor) at `pipelines/edit/{path}` in a dev workspace. Elsewhere, and for a model a draft removes, it opens [the pipeline graph](pipeline-graph) on that model.

Its footer has two buttons:

| Button | What it does |
| --- | --- |
| **Open the graph** | Opens the folder's [graph](pipeline-graph). |
| **New model here** | Opens the model editor on a new model in this folder, at `pipelines/new?folder=`. Shown in a dev workspace only, to someone who holds `resource:write`. |

### States of the list

| State | What you see |
| --- | --- |
| Empty, dev workspace | "No pipelines yet", with "A model keeps a table derived from others current: a daily total, a join, a clean copy. Apps, scripts and flows write the sources of truth; models write derived tables." and "Write a model here, or add a `<path>.model.yaml` file to your repository's resources folder and run `volvel deploy`. A folder of models is a pipeline.", and **New model**. Without `resource:write` the second sentence is "Models are added from the tenant's repository, as `<path>.model.yaml` files and `volvel deploy`, or here by someone who may change this workspace's resources. A folder of models is a pipeline.", with no **New model**. |
| Empty, production workspace | The same first words, and "Models reach a production workspace by promotion from its dev workspace, or with `volvel deploy` from the tenant's repository." |
| A search or filter finds none | "No pipeline matches", with "Try another word, or show every pipeline." |
| May read, not change | A line under the title names `resource:write` and what it is for ("this workspace's models"), and **New model** and **New model here** are not shown. |
| Not loaded | The error state, with a retry. |

## Permissions

| Action | Needs |
| --- | --- |
| See the list | `resource:read` |
| See health and last cascade | `model_run:read` |
| New model, New model here | `resource:write` |

See the [permissions reference](../../../../administer/reference/permissions). A workspace admin holds both.

## Related

- [The model editor](model-editor): write and check one model.
- [The pipeline graph](pipeline-graph): the models and the tables they read, drawn, with runs.
- [Derived tables](../data/derived-table): the page of the table a model builds.
- [Runs](../operate/runs): runs of models are listed there with those of scripts and flows.
- [Scripts](scripts)
- [Flows](flows)
