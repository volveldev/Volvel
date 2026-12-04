---
title: Pipelines
topic: build-pipelines
description: "Every control, column, state and permission of the Pipelines list: the folders of models a workspace holds, their health, and what starts them."
---

A model is a SQL query whose result Volvel keeps in a derived table, and it runs after the models it reads. A pipeline is a folder of models. The **Pipelines** screen lists the pipelines of one workspace, one row for each folder.

The screen is reached from **Build**, then **Pipelines**. F1 (**Help for this page**) opens the help topic `build-pipelines`.

In this release runs of models are not recorded yet. Until they are, every model shows **Never built** and **Last cascade** shows "Never".

## The Pipelines list

The list has a description line ("A pipeline is a folder of models. A model is a SQL query whose result Volvel keeps in a derived table, and runs after the models it reads."), a search box, the **Show** filter, and a table. In a dev workspace the list is the workspace as its drafts will make it, with what a draft adds, changes or removes marked **Draft**.

### Controls

| Control | What it does |
| --- | --- |
| **New model** | Opens the model editor on a new model, at `pipelines/new`. Shown in a dev workspace only, to someone who holds `resource:write`. |
| **Find a pipeline** | Keeps the pipelines whose folder, or whose model's path, holds the words typed. The words are in the address (`?q=`). |
| **Show** | Chips that filter the list: **All**, **Failing** (a model's last run failed, its tests failed, or it was blocked), **Stale or never built** and **Drafted** (a draft touches a model of the folder). Each carries a count. The choice is in the address (`?filter=`). |
| A row | Chooses the pipeline and opens its inspector (`?item=`). The folder's name is a link that opens the folder's graph. |

The models at the top of the workspace, in no folder, are one pipeline named **Top level**. A folder's link opens the workspace's pipeline graph at `pipelines/graph?folder={folder}`, with the other folders collapsed; **Top level** opens the whole graph at `pipelines/graph`.

### Columns

| Column | What it shows |
| --- | --- |
| **Pipeline** | The folder, a **Draft** pill when a draft touches it, and how many models it holds ("N in a draft" when some are in a draft). |
| **Health** | The status of the folder's worst model, and, when it holds more than one model, how many have it ("All 3" or "2 of 3"). |
| **Last cascade** | When the last run of the folder's models started, or "Never". |
| **Started by** | What starts the folder's models on their own: **Schedule**, with its time, **Inputs changed**, or **By hand** when nothing does. |
| **Kept** | Where the folder's models are kept: **In the console**, **In the repository**, or both with how many models each. A model is kept where it was last deployed from: in the repository after `volvel deploy`, CI or a git sync pull that changed it, and in the console after a deploy of its draft. A model a draft removes counts until the draft is deployed. |

A narrow window drops **Started by** and **Kept** first, then **Last cascade**.

### Health

A model's status is one of the words below. A folder shows the first of these that one of its models has.

| Status | Meaning |
| --- | --- |
| **Failed** | Its last run failed and changed nothing. |
| **Tests failing** | Its last run's tests failed, so its rows were not kept. |
| **Blocked** | A model it reads failed, so it did not run. |
| **Running** | A run is under way. |
| **Queued** | A run waits for its turn, or for the models it reads. |
| **Stale** | An input changed after its last run. |
| **Never built** | It has not run. Readers see an empty table. |
| **Paused** | Its schedule is paused: it runs only when started by hand. |
| **Fresh** | Up to date with its inputs. |

### The inspector

Choosing a row opens the inspector, titled with the folder and headed **Pipeline**. Its body shows the status with what readers of the derived tables see now, then **Models**, **Kept**, **Last cascade** and **Started by**, then **Its models**: each model's name, its status, a **Draft** pill when a draft touches it, and its description when it has one.

A model's name opens the model editor at `pipelines/edit/{path}` in a dev workspace. Elsewhere, and for a model a draft removes, it opens the folder's graph on that model.

Its footer has two buttons:

| Button | What it does |
| --- | --- |
| **Open the graph** | Opens the folder's graph. |
| **New model here** | Opens the model editor on a new model in this folder, at `pipelines/new?folder=`. Shown in a dev workspace only, to someone who holds `resource:write`. |

### States of the list

| State | What you see |
| --- | --- |
| Empty, dev workspace | "No pipelines yet", with what a model does, and "Write a model here, or add a `<path>.model.yaml` file to your repository's resources folder and run `volvel deploy`. A folder of models is a pipeline." and **New model**. Without `resource:write` it says "Models are added from the tenant's repository, as `<path>.model.yaml` files and `volvel deploy`, or here by someone who may change this workspace's resources. A folder of models is a pipeline.", with no **New model**. |
| Empty, production workspace | "No pipelines yet", with "Models reach a production workspace by promotion from its dev workspace, or with `volvel deploy` from the tenant's repository." |
| A search or filter finds none | "No pipeline matches", with "Try another word, or show every pipeline." |
| May read, not change | A line under the title names `resource:write` and what it is for ("this workspace's models"), and **New model** and **New model here** are not shown. |
| Not loaded | The error state, with a retry. |

## Permissions

| Action | Needs |
| --- | --- |
| See the list | `resource:read` |
| New model, New model here | `resource:write` |

See the [permissions reference](../../../../administer/reference/permissions). A workspace admin holds both.

## Related

- [Scripts](scripts)
- [Flows](flows)
