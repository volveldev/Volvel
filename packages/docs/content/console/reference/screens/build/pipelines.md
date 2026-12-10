---
title: Pipelines
topic: build-pipelines
description: "Every control, column, state and permission of the Pipelines list: a workspace's pipelines, whether each is up to date, what runs next, and each pipeline's models opened in place."
---

A model is a SQL query whose result Volvel keeps in a derived table, and it runs after the models it reads. A pipeline is the models in one folder, with its optional `pipeline.yaml` that says what it is for. The **Pipelines** screen lists the pipelines of one workspace, one row each, and opens a pipeline's models right under its row.

The screen is reached from **Build**, then **Pipelines**. F1 (**Help for this page**) opens the help topic `build-pipelines`.

::screenshot{name=console/pipelines-list alt="The Pipelines screen in the Sandbox workspace: a list of pipelines with each one's models, what starts it, its last and next run, and where it lives."}

The statuses and the last and next runs come from the runs of the models. Reading the runs takes `model_run:read`. Without it the list says so in a notice ("Each model's status and last run are not shown: they take the permission to see the runs of models (model_run:read) in this workspace. Ask whoever manages roles in this tenant."), and **Last run** and **Next run** say "Not known" rather than **Never built**. If the runs could not be read for another reason, the notice says "The runs of these models could not be read, so their statuses are not known. Try again." with **Try again**. The list is asked for them again every 10 seconds while the live stream is not connected.

## The Pipelines list

Under the title, one sentence ("Each pipeline is a set of models that build tables from other tables. Open one to see its models in order.") and a line of facts: how many pipelines and models there are, the worst status among the models ("Fresh, all of them" when every one is), and which pipeline runs next and when. In a dev workspace the list is the workspace as its drafts will make it, with what a draft adds, changes or removes marked **Draft**.

### Controls

| Control | What it does |
| --- | --- |
| **List** and **Lineage** | **List** is this list. **Lineage** opens the workspace's [pipeline graph](pipeline-graph). |
| **New pipeline** | Asks for a name and what the pipeline is for, then **Create draft and open** saves a draft of its `pipeline.yaml` and opens it in the list, with **Add its first model**. Shown in a dev workspace. Grayed without `resource:write`. |
| **Model** | Opens [the model editor](model-editor#a-new-model) on a new model, at `pipelines/new`. Shown in a dev workspace. Grayed without `resource:write`. |
| **Find a pipeline, model or table** | Keeps the pipelines whose name or description holds the words typed, and those with a model whose path, or a table it reads, holds them. A pipeline found by one of its models is opened, with the model marked. The words are in the address (`?q=`). |
| **Show** | Chips that filter the list: **All**, **Needs attention** (a model's last run failed, its tests failed, it was blocked, or it is stale) and **Has drafts**. Each carries a count. **Needs attention** opens each pipeline it keeps, with the models that need attention marked. The choice is in the address (`?filter=`). |
| The chevron | Opens the pipeline's models under its row, or closes them. A press elsewhere on the row does the same. Which pipelines are open is in the address (`?open=vetbase,revenue`), so a reload, Back and a shared link keep them open. |
| **Open** | Opens the pipeline, at `pipelines/graph?folder={pipeline}`. The pipeline's name is the same link. |

The models at the top of the workspace, in no folder, are one group named **Not in a pipeline**, with no **Open**.

### Columns

| Column | What it shows |
| --- | --- |
| **Pipeline** | The pipeline's name, a **Draft** pill when a draft touches it or its `pipeline.yaml`, and its description. |
| **Models** | How many models it holds, with a dot for each model in the color of its status. |
| **Starts** | What starts its first model, in the order they run: its schedule in words ("Every day at 02:00"), "When invoices change" for a table it reads, or **By hand**. |
| **Last run** | The status of its worst model, and when its last model run ended. **Paused** when the pipeline is paused. |
| **Next run** | The soonest of its models' next scheduled runs, "On the next change" when its first model runs when its inputs change, "Only by hand", or "Paused". |
| **Lives in** | **Repository** or **Console**: where its models and its `pipeline.yaml` are kept, or **Both**, whose tooltip says how many files are in each. A model is kept where it was last deployed from: in the repository after `volvel deploy`, CI or a git sync pull that changed it, and in the console after a deploy of its draft. |

Narrower than 1,024 px of list, **Next run** and **Lives in** move to a second line under the row. Narrower than 576 px, each pipeline is a card, with each fact on a line of its own.

### A pipeline's models

An opened pipeline lists its models in the order they run, each after the models it reads. Each shows:

| Part | What it shows |
| --- | --- |
| The name | The model's path. In a dev workspace it opens [the model editor](model-editor) at `pipelines/edit/{path}`. Elsewhere, and for a model a draft removes, it opens [the pipeline graph](pipeline-graph) on that model. |
| What it does | How it writes its table, in the model editor's words. |
| What starts it | Its schedule in words, "After vetbase/visits" when it runs after another model, "When invoices change" for a table, or **By hand**. |
| Last run | Its status and when its last run ended. |
| Tests | "3 tests pass" after a good run, **Tests fail** when its last run's tests failed, or how many tests it has. |
| **Edit** | Opens the model editor. In a dev workspace, to someone who holds `resource:write`. |

A pipeline with no models yet says **Add its first model**, with **Model**.

### Health

A model's status is one of the words below. A pipeline shows the first of these, in this order, that one of its models has.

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

A model's own status is worked out from its runs: a run under way (**Running** or **Queued**) first, then a failed, tests failing or blocked last run, then a pause, then **Never built** when it has not run, and last **Stale** or **Fresh**.

### States of the list

| State | What you see |
| --- | --- |
| Empty, dev workspace | "No pipelines yet", with **New pipeline** and **Model**, and one line on writing a model in the repository, with a link to how. |
| Empty, production workspace | "No pipelines yet", and "Pipelines reach a production workspace by promotion from its dev workspace, or with `volvel deploy`." |
| A search or filter finds none | "No pipeline matches", with what was looked for and **Show every pipeline**. |
| May read, not change | A line under the title names `resource:write` and what it is for ("this workspace's models"), and **New pipeline** and **Model** are grayed. |
| Not loaded | The error state, with a retry. |

## Permissions

| Action | Needs |
| --- | --- |
| See the list | `resource:read` |
| See statuses and runs | `model_run:read` |
| New pipeline, Model, Edit | `resource:write` |

See the [permissions reference](../../../../administer/reference/permissions). A workspace admin holds both.

## Related

- [The model editor](model-editor): write and check one model.
- [The pipeline graph](pipeline-graph): the models and the tables they read, drawn, with runs.
- [Derived tables](../data/derived-table): the page of the table a model builds.
- [Runs](../operate/runs): runs of models are listed there with those of scripts and flows.
- [Scripts](scripts)
- [Flows](flows)
