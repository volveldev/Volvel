---
title: Pipelines
topic: build-pipelines
description: "Every control, column, state and permission of the Pipelines list: a workspace's pipelines, whether each is up to date, what runs next, and each pipeline's models opened in place."
---

A model is a SQL query whose result Volvel keeps in a derived table, and it runs after the models it reads. A pipeline is a folder of models, such as `vetbase`. Its optional `folder.yaml` gives it a title and says what its models do together. A folder of models inside it is a sub-pipeline. See [Folders](../../../../start/explanation/folders#a-folder-of-models-is-a-pipeline). The **Pipelines** screen lists the pipelines of one workspace in the folder list that every kind's screen uses. Each pipeline is a folder row, and its models are the rows in it. Its other view is [lineage](lineage).

The screen is reached from **Build**, then **Pipelines**. F1 (**Help for this page**) opens the help topic `build-pipelines`.

::screenshot{name=console/pipelines-list alt="The Pipelines screen in the Sandbox workspace: a folder row for each pipeline with what it is for, its models, what starts it, its last and next run, and where it lives. Revenue is open, with its sub-pipeline Forecast and its three models in it."}

The statuses and the last and next runs come from the runs of the models. Reading the runs takes `model_run:read`. Without it the list says so in a notice ("Each model's status and last run are not shown: they take the permission to see the runs of models (model_run:read) in this workspace. Ask whoever manages roles in this tenant."), and **Last run** and **Next run** say "Not known" rather than **Never built**. If the runs could not be read for another reason, the notice says "The runs of these models could not be read, so their statuses are not known. Try again." with **Try again**. The list is asked for them again every 10 seconds while the live stream is not connected.

## The Pipelines list

Under the title, one sentence ("Each pipeline is a set of models that build tables from other tables. Open one to see its models in order.") and a line of facts: how many pipelines and models there are, the worst status among the models ("Fresh, all of them" when every one is), and which pipeline runs next and when. In a dev workspace the list is the workspace as its drafts will make it, with what a draft adds, changes or removes marked **Draft**.

### Controls

| Control | What it does |
| --- | --- |
| **List** and **Lineage** | **List** is this list. **Lineage** shows the same pipelines as [lanes](lineage). The choice is in the address (`?view=`) and kept for you in each tenant. |
| **New pipeline** | Asks for a **Name** ("Its models are named under it: vetbase/visits is in vetbase.") and **What it is for** (up to 500 characters). Then **Create draft and open** saves a draft of its folder's `folder.yaml` and lists the pipeline, with **Model** in its row to add its first model. A `folder.yaml` in a folder with nothing in it is refused when it is deployed: "*name* has a folder.yaml and nothing in it. Add something to the folder, or remove the file." Add its first model before you deploy. Shown in a dev workspace. Grayed without `resource:write`. |
| **Model** | Opens [New model](model-editor#a-new-model), a dialog over the list, outside any pipeline. Shown in a dev workspace. Grayed without `resource:write`. |
| **Find a pipeline, model or table** | Keeps the pipelines whose path or description matches the words typed, and the models whose path, a model or table it reads, or a table it copies matches them. A word matches as typed or spelled nearly so. A pipeline found by its own path or description shows all its models. A pipeline found by one of its models shows the models found, and it opens with the pipelines above it. The words are in the address (`?q=`). |
| **Show** | Chips that filter the list: **All**, **Needs attention** (a model's last run failed, its tests failed, it was blocked, or it is stale) and **Has drafts**. Each carries a count. **Needs attention** shows the models that need attention, in their pipelines. The choice is in the address (`?filter=`). |
| **Your order** and **A–Z** | **Your order** lists the pipelines and the models in each folder in the order its `folder.yaml` gives. **A–Z** sorts them by name, folders first, for you only, and writes nothing. The choice is kept for you. |
| **Expand all** or **Collapse all** | Opens every pipeline, or closes every pipeline. The button says what it does next. |
| A pipeline's row | A click on the row, or :kbd[→] and :kbd[←], opens or closes the pipeline in place. With :kbd[Alt], a click also opens or closes the sub-pipelines in it. The list keeps the closed pipelines for this browser tab, so a reload keeps them closed. |
| **Open** | In a pipeline's row. It shows when you point at the row or move to it with the keys. Opens [the pipeline's page](pipeline-page), at `pipelines/p/{pipeline}`. Its **⋯** has **Open pipeline** too. On a phone, only the **⋯** is shown. |
| **⋯** | A pipeline's menu, shown when you point at its row or move to it with the keyboard. It has **Open folder**, **New model here** (with `resource:write` in a dev workspace), **Open pipeline**, and in a dev workspace the actions on a folder. See [A folder's actions](resources#a-folders-actions). :kbd[Shift] :kbd[F10], or the menu key, opens it. |

The models at the top of the workspace, in no pipeline, come last, under no folder row.

The list is one stop of :kbd[Tab]. In it, :kbd[↑] and :kbd[↓] move between rows. On a pipeline's row, :kbd[→] opens it, and :kbd[→] again moves to its first row. :kbd[←] closes it, or moves to the pipeline above. :kbd[Enter] on a model opens it.

### Columns

| Column | A pipeline's row | A model's row |
| --- | --- | --- |
| **Pipeline** | The pipeline's title, with its path beside it in a monospaced font. Without a title, its path. A sub-pipeline is one step in, with a line under its parent. | The model's own name, such as `visits`, one step in from its pipeline. In a dev workspace it opens [the model editor](model-editor) at `pipelines/edit/{path}`. Elsewhere, and for a model a draft removes, it opens [its pipeline's page](pipeline-page) with that model chosen. **Draft** when a draft adds, changes or removes it. |
| **What it does** | Its description, then how many models it holds itself, how many sub-pipelines and drafts it has, and a dot for each model in the color of its status. | How it writes its table, in the model editor's words. |
| **Starts** | What starts its first model, in the order they run: its schedule in words ("Every day at 02:00"), "When invoices change" for a table it reads, or **By hand**. | Its schedule in words, "After vetbase/visits" when it runs after another model, "When invoices change" for a table, or **By hand**. |
| **Last run** | The status of its worst model, and when its last model run ended. **Paused** when the pipeline is paused. | Its status and when its last run ended. Under it, its tests: "3 tests pass" after a good run, **Tests fail** when its last run's tests failed, or how many tests it has. |
| **Next run** | The soonest of its models' next scheduled runs, "On the next change" when its first model runs when its inputs change, "Only by hand", or "Paused". | Its next scheduled run, "On the next change", "Only by hand", or "Paused". |
| **Lives in** | **Repository** or **Console**: where its models and its `folder.yaml` are kept, or **Both**, whose tooltip says how many files are in each, such as "3 files in the repository, 1 file in the console, its folder.yaml among them". | **Repository** or **Console**. |
| The last column | **Open**, and the **⋯**. **Open** shows when you point at the row or move to it with the keys. | **Edit**, which opens the model editor. It shows when you point at the row or move to it with the keys. In a dev workspace, to someone who holds `resource:write`. |

A model is kept where it was last deployed from: in the repository after `volvel deploy`, CI or a git sync pull that changed it, and in the console after a deploy of its draft.

On a tablet, **Starts**, **Next run** and **Lives in** are not shown, and the next run is said after a pipeline's models in **What it does**. On a phone, a row shows its name, **Last run** and the **⋯**. A pipeline's row then says under its title how many models it holds, its sub-pipelines and drafts, and when it runs next.

### A pipeline's models

An open pipeline shows its sub-pipelines first, then its models, in the order they run, each after the models it reads. A folder opens over a short time and its rows fade in. With reduced motion, it opens at once.

A pipeline with no models yet says "No models" in **What it does**, with **Model** to add its first one.

### Sub-pipelines

A sub-pipeline is a pipeline in the folder of another pipeline: `revenue/forecast` is a sub-pipeline of `revenue`. The list shows it as a folder row in its parent's folder, before the parent's models. The parent's row says how many sub-pipelines it has, such as "1 sub-pipeline". On a phone, the indent stops after two steps.

A search that finds a model in a sub-pipeline opens the sub-pipeline and the pipelines above it. Clearing the search puts the pipelines back as they were.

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

A model's own status is worked out from its runs: a run under way (**Running** or **Queued**) first, then a failed, tests failing or blocked last run, then a pause, then **Never built** when it has not run, and last **Stale** or **Fresh**. A model whose rows came with a clone or an import of the workspace is not **Never built**: until its first run there, it shows **Stale** or **Fresh** by what it had read in the original.

### States of the list

| State | What you see |
| --- | --- |
| Empty, dev workspace | "No pipelines yet", with **New pipeline** and **Model**, and one line on writing a model in the repository, with a link to how. |
| Empty, production workspace | "No pipelines yet", and "Pipelines reach a production workspace by promotion from its dev workspace, or with `volvel deploy`." |
| A search finds none | "No pipelines match “*text*”", with "No pipeline, model or table has a name near it. Check the spelling, or try fewer words." and **Show every pipeline**. |
| A filter finds none | "No pipeline matches", with "No model needs attention: none failed, and none is behind." or "No pipeline has a draft.", and **Show every pipeline**. |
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

- [Folders](../../../../start/explanation/folders): a folder of models is a pipeline, and a folder of models in it is a sub-pipeline.
- [The model editor](model-editor): write and check one model.
- [Lineage](lineage): every pipeline as a lane, with the tables they read.
- [A pipeline's page](pipeline-page): one pipeline's models in the order they run, with its runs and settings.
- [Derived tables](../data/derived-table): the page of the table a model builds.
- [Runs](../operate/runs): runs of models are listed there with those of scripts and flows.
- [Scripts](scripts)
- [Flows](flows)
