---
title: The model editor
description: "Every control, state and permission of the model editor: making a model, its SQL with the checks a deploy runs, the preview, and the settings beside it for how it writes, what starts it, its tests, its columns and who sees its rows."
subjects: [pipelines, models]
since: "0.10"
---

The model editor is where a model is written. A model is one `SELECT` over the workspace's tables, and how its rows are written into the table it builds, its derived table, at the same path. The table browser is on the left (the same one as on [Queries](../data/queries)), the SQL beside it with the checks of a deploy run as you type, a preview is under it, and every other setting of the model is in the panel on the right.

The editor opens from **New model** and **New model here** on [the Pipelines screen](pipelines), from a model's name there, from **Open editor** on [the pipeline graph](pipeline-graph), from **New model reading this** on a table's page, and from a link on a table or model the editor names. It is in the **Build** area, under **Pipelines**. F1 (**Help for this page**) opens the help topic `build-pipelines`.

A model is written in a dev workspace and promoted to a production one. A production workspace shows the model as it is deployed, read only, with the notice "Models are written in a dev workspace and promoted to this one, so they are not changed here."

::screenshot{name=console/pipelines-model-editor alt="The model editor for revenue/daily_by_clinic: the SQL with 'Passes the checks a deploy runs', the preview under it, and the panel on the right with its status, the tables it reads, what reads it and how it writes."}

## A new model

**New model** opens a form, at `pipelines/new`, that makes the model as a draft and then opens it in the editor. `?folder=` chooses the pipeline (`~` for the top level), and `?reads=` chooses the table it reads.

| Field | What it takes |
| --- | --- |
| **Pipeline** | The folder the model is in. **None: at the top**, one of the workspace's folders, or **A new folder…**. The first folder is chosen until you say otherwise. A folder that does not exist yet is said to be new: "*folder* is a new pipeline: this is its first model." |
| **Folder** | Only for **A new folder…**: its name. |
| **Name** | The model's name. Its path, and its derived table's, is the folder and this name. The hint shows it. A path takes lowercase letters, digits, `-` and `_`, with `/` between folders; any other gives "Lowercase letters, digits, - and _, with / between folders." |
| **Reads** | The table its `SELECT` starts from, or **No table yet**. It can read more once the model is made. |
| **Write mode** | **Replace all rows**, **Add rows** or **Merge on a key**. |
| **Key** | Only for **Merge on a key**, when a table is chosen: the column that says which row a row is. |
| **Make the model** | Saves the draft and opens it. The console says "*path* is made as a draft." |
| **Cancel** | Goes back. |

**Written in** chooses **SQL**, **Code** or **Extract from a data source** (`?language=extract`). An extract has no **Reads**: it asks for **Data source**, one bound in this workspace, and its table, from the list a worker last read (`?source=` and `?table=` keep them in the address, so a data source's page can link here with its own chosen). The name starts as the table's. Its **Key**, for a merge, is one of the table's columns. See [An extract](#an-extract).

A path already in use is refused with the server's words, shown above the buttons. Without `resource:write` the form is disabled and says what is needed. In a production workspace it says "Models are written in a dev workspace and promoted to this one."

## Controls

### The header

The title is the model's path. A line under it says what a model is.

| Control | What it does |
| --- | --- |
| **Draft** mark | **Draft, never deployed** for a model only a draft has, **Draft** for a draft over a deployed model, and **Removing** when a draft removes it. Nothing when the model is as deployed. |
| **In the console** or **In the repository** | Where the model is kept. A model is kept where it was last deployed from. See [Pipelines](pipelines#the-pipelines-list). |
| Who is editing | A person who has the same draft open shows as "*name* is editing." |
| Undo, Redo | Take back and put back a change to the settings. The SQL has the editor's own undo. Not shown on a model that is read only. |
| **Rename** | Opens **Name and path of** *path*, with **Path** and **Title**. Saving it makes a draft that moves the model. Not shown to someone without `resource:write`, or while the model is kept in the repository. |
| **Discard draft**, **Remove** or **Keep this model** | **Discard draft** throws the draft away: the model goes back to how it was last deployed, and one that was never deployed is gone. **Remove** saves a draft that removes it; "Its derived table and its rows stay, as every table's do." **Keep this model** takes back a draft that removes it. Each asks first. For a model kept in the repository the button is replaced by "Managed in the repository: the model is removed there." |
| **Backfill…** | Only for a deployed model that reads only new rows, and not while a draft removes it. Opens the same sheet as the Run section of [the pipeline graph](pipeline-graph): it backfills the model as it is deployed, whatever the draft says. Disabled, with why, for someone without `model_run:write`. On a phone it is replaced by "A backfill is started from a wider screen." |
| **Save** | Saves the draft. There is no autosave. When the model has a draft, it is disabled until something changed since the last save. The console says "*path* is saved as a draft. It is checked again when it is deployed." with the link **Review and deploy**. :kbd[⌘S] saves. |

Leaving with unsaved changes asks first: "Your changes to *path* are not saved."

### The SQL and the checks

| Control | What it does |
| --- | --- |
| **Show**: **SQL**, **Source** | **SQL** is the editor. **Source** shows the whole file as it will be committed, at `platform/<path>.model.yaml` in the repository: every setting of the panel is in it. It is read only. Change the model in the SQL and the panel. The view is in the address (`?view=source`). |
| The SQL editor | Completes from the workspace's tables, and offers the other models' names. :kbd[⌘↵] runs the preview for as many rows as **Limit** says, as the **Preview** button does. :kbd[Enter] on a column in the table browser puts its name at the cursor. |
| The check line | "Checking…" while the check runs, "Passes the checks a deploy runs." or "N problems a deploy would refuse." ("1 problem" for one). If the checks could not run it says "The checks could not run:" and why. The check runs 400 ms after the last key. |
| **Problems** | One line for each problem, in the words of the CLI. A problem with a place has a button **Line N, column M** that shows it in the SQL, and a table name the SQL gets wrong can have **Use** *name* buttons that put the right name in. |

### Preview

| Control | What it does |
| --- | --- |
| **Limit** | How many rows to show: **100**, **1,000** or the most the check allows. It starts at 100. Its name is "Limit N rows to return". |
| **Preview** | Runs the `SELECT` on a sample, read only, as a query runs. While it runs it says "Running for" and how long, and "and stops at *N* seconds." |
| The answer | **Its table's columns** with their types, "And id, created_at, updated_at, which Volvel adds. The deploy sets each column's type from the SQL.", a line of "*N* rows" (", and there are more" when it stopped at the limit), the time in ms and the tables read, and a sample of the rows. For a merge it says whether each value of the key is on one row. |

The preview reads as you do, so rows your access hides are left out of it. A run of the model reads every row. A preview that is refused shows the reason, with "Line N, column M:" when the SQL has the place. If the SQL changed since the preview, a line says so.

### The panel on the right

Each part is a heading with its settings. A problem with a setting is written under its heading.

| Part | What it holds |
| --- | --- |
| **Status** | The model's status, as [Pipelines](pipelines#health) words it, with what readers see now. A model that is not deployed shows **Never built** and says "A run runs what is deployed, so it can run once this model is deployed." It says how the model writes and what its last run wrote, the error of a failed last run, **Last run** (the time of day for today, the date for another day, as a link that opens that run in [Runs](../operate/runs)) and **Next run**. **Run from the graph…** opens [the graph](pipeline-graph) on this model; it is shown from a tablet's width up, and disabled without `model_run:write`. |
| **Reads** | The tables the SQL names, as chips that link to the table or the model. A name that is not a table of the workspace is marked **not found** and shows its line in the SQL. "Its SQL names no table yet." until one is named. **Each run reads**: **All rows each run** or **Only new rows**, with **By** (a timestamp, date or whole-number column) and **Looking back** (a number and a unit; a whole number takes a number only). **Only new rows** is held back, with the reason, for **Add rows** and until the SQL's columns are known. |
| **Read by** | What the derived table's change reaches: how many tables change, whether it is rebuilt from scratch (a replace model) and what reads it: models, apps, dashboards, queries, scripts and flows, each linked, with "in a draft" where only a draft reads it. A changed merge key says that the rows are kept and the next run merges on the new key. For a deployed model with no draft the sentence begins "Each run of this model writes N tables", for what each run writes; with a draft it says what the draft would change once deployed. |
| **How it writes** | **Write mode**: **Replace all rows**, **Add rows**, **Merge on a key** or **Keep each version**, with a sentence on what it does and how it reads. For a merge or a history, **Key**: up to five columns. For a history, **Opens a version when these change** (left empty, any column but the key, the column it reads by and the one it is dated by), **Dated by** (**The time of each run**, or a timestamp or date column) and **When a key is no longer given** (**Close its current version** or **Keep it current**). |
| **What starts it** | A person, the CLI or the API can always start a model. **When a table it reads changes**, with **Quiet for** (60 seconds when left out) and **At most** (600 seconds), each a number and a unit. **Schedule 1** and the next ones, each with the schedule's own fields and **Remove schedule N**; **Add a schedule** (up to 9). |
| **Freshness** | **Say it is stale when it is old**, and **Within**: a number of days, hours or minutes. Past it since the last run that succeeded the table is stale and an alert is sent. |
| **Tests** | **Add a test** (up to 50), and for each: **Test** (**Never empty**, **Unique**, **One of a list**, **Found in another table**), **Column** or **Columns**, **Values** (separated by commas) or **Table** and **Its column**, and **Remove test N**. A test is checked after a run writes and before its rows are kept: a test that fails keeps the rows there were. |
| **Columns** | Each column of the `SELECT` with its type once a preview has said it, and a note, **What it holds**, up to 500 characters. "Volvel adds id, created_at, updated_at to every row." **Shown as** chooses the column that stands for a row. **Index** chooses the columns to look rows up by. |
| **Who sees its rows** | The rules for who sees rows of the derived table, as a table has them: **Everyone with access sees every row**, **Each person sees their own rows** or **Rules decide**. A model reads every row of what it reads, so rows an input hides from some people can reach its table. |
| **About** | **What it is for**: the description, up to 500 characters. |

The panel sits beside the SQL from 1024 px wide and under it on a narrower window.

## An extract

An extract copies a table of a [data source](../data/data-sources) into its derived table. It has no SQL: in its place the editor shows **Extract**, with its source, its table and its columns. The instance never reads the source itself. A worker of the pool the source names reads it, for the list of tables and for the preview as for a run.

| Control | What it does |
| --- | --- |
<<<<<<< HEAD
| **Data source** | The workspace's data sources. One declared but not set up here says so, with **Connect**, which opens the same form as **Connect** on Data sources (its fields per kind of database, and for SQL Server how it signs in); once connected, its tables can be read. One not reached when it was last checked says so, with a link to its page. |
| **Read the tables**, **Read the tables again** | Asks a worker to read the source's tables and their columns. "As a worker read them" and when; after a day it adds that they may have changed. While a worker has not taken it, it says which pool it waits on. After 30 seconds with no worker it says **No worker answered**, with a link to the tenant's workers; a source the worker could not read gives its reason, a refused password among them, with a link to the source. |
=======
| **Data source** | The workspace's data sources. One declared but not set up here, or not reached when it was last checked, says so, with a link to its page. |
| **Read the tables**, **Read the tables again** | Asks a worker to read the source's tables and their columns. "As a worker read them" and when; after a day it adds that they may have changed. While a worker has not taken it, it says which pool it waits on. After 30 seconds with no worker it says so in the words the data source's page uses, 'No worker of the "<pool>" pool answered in 30 seconds…', then 'Start one (see the "<pool>" pool on Workers), or try again.', with **Try again** and the tables still shown with their age. A source the worker could not read says 'A worker of the "<pool>" pool tried to read <source>, and could not', with its reason, a refused password among them, and a link to the source. The preview says the same. |
>>>>>>> a896324b (feat(console): one piece says every wait for a worker of a source's pool, and the Workers page lists each pool's sources)
| The list of tables | The source's tables, as a worker read them, each with its count of columns. A search field shows from 8 tables. A table that is gone since says "The table … is gone from …, as a worker last read it." |
| **Its columns from the source** | A box for each column: each one ticked is copied. Each has its name in the table: `id`, `created_at` and `updated_at` start as *table*`_id`, `made_at` and `changed_at`, since Volvel adds columns of those names. A timestamp without a zone has **Time zone of** it (UTC when left empty). A column of a type a table cannot hold, such as `bytea`, is left out and says so. Under them, what the deploy review says of the types. |
| **Preview** | A worker reads the first 20 rows, as the extract reads them, with its names and its types. Nothing is written. While it waits it says which pool it asks and for how long. A change since says so. |

In the panel, **Reads** shows the source's table as a chip that links to it, and **Only new rows** takes one of the columns it copies, by its name in the table. Under it, what a row deleted at the source becomes: "A row deleted at the source is not seen by a copy of only new rows: it stays here until a full refresh reads the whole table." **What starts it** has no **When a table it reads changes**: a data source does not say when its tables change. The sentence of **How it writes** says what it copies: "Copies the whole table each run, in place of the rows it had."

On [the pipeline graph](pipeline-graph) the source's table is a card of its own before the extract, marked as a data source, with **Open the data source**.

## States

| State | What you see |
| --- | --- |
| Loading | A placeholder while the model, its tables and the workspace's schema are read. |
| No model at the path | "There is no model at *path*. It was discarded or removed, or the address is wrong." with **New model**. |
| Not loaded | The error state, with a retry. |
| Kept in the repository | The settings and the SQL are read only. A notice says the model was last deployed from the tenant's repository and is changed there, and that it can be taken over, with **Take it over** for someone with `resource:write`. Taking it over makes a draft, and the notice then says "You are taking this model over from the repository: once its draft is deployed it is kept in the console. A deploy of the repository is then refused until volvel pull brings the change to the repository, or --force takes it back." |
| Defined in code | "This model lives in the repository. Change it there and deploy: the console shows it as it is deployed." Read only. |
| Removed in a draft | "This model is removed in your drafts. Nothing changes until that draft is deployed. What is shown is what is deployed now." Read only. |
| Production workspace | Read only, with the notice about dev workspaces. |
| Read only | "You can read this model but not change it: that takes the permission to write resources (`resource:write`)." |
| Someone else saved first | The draft clash notice: the editor offers their version. |
| A proposal from the assistant | While the assistant's change to this draft is put in, a notice says so; the SQL change is one step of Undo. |
| No `sql:read` | The preview is disabled and a notice says that running the SQL takes `sql:read`. The checks still run. |

## Permissions

| Action | Needs |
| --- | --- |
| Open a model, and the checks | `resource:read` |
| Save, Rename, Discard draft, Remove, Take it over, Make the model | `resource:write`, in a dev workspace |
| Preview | `sql:read` |
| An extract's tables and its preview | `data_source:read` |
| Status, **Last run**, **Next run** | `model_run:read` |
| **Run from the graph…** | `model_run:write` |

See the [permissions reference](../../../../administer/reference/permissions).

## Related

- [Pipelines](pipelines): the list of folders of models.
- [The pipeline graph](pipeline-graph): the models and the tables they read, and how to run them.
- [Derived tables](../data/derived-table): the page of the table a model builds.
- [Tables](../data/tables)
