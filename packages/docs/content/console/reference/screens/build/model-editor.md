---
title: The model editor
description: "Every control, state and permission of the model editor: making a model, its SQL with the checks a deploy runs, the preview and the tabs under it, and the rail beside it that says how it updates, when it runs, what it reads and who sees its rows."
subjects: [pipelines, models]
since: "0.10"
---

The model editor is where a model is written. A model is one `SELECT` over the workspace's tables, and how its rows are written into the table it builds, its derived table, at the same path. It is the same workbench as [Queries](../data/queries): the table browser on the left, the SQL in the middle with the checks of a deploy run as you type, and the rows under it. Beside them, the rail says in sentences how the model updates, when it runs, what it reads and what reads it, its columns, its tests and who sees its rows.

The editor opens from [New model](#a-new-model), from a model's name on [the Pipelines screen](pipelines), from **Open model** on [a pipeline's page](pipeline-page), from **New model reading this** on a table's page, and from a link on a table or model the editor names. It is in the **Build** area, under **Pipelines**, and fills the window: the section's own list folds away. F1 (**Help for this page**) opens the help topic `build-pipelines`.

A model is written in a dev workspace and promoted to a production one. A production workspace shows the model as it is deployed, read only, with the notice "Models are written in a dev workspace and promoted to this one, so they are not changed here."

::screenshot{name=console/pipelines-model-editor alt="The model editor for revenue/daily_by_clinic: its name and status, its description under it, the thin read-only bar over the SQL, the Preview, Columns, Tests and Access tabs under the SQL, and the rail on the right that says how it updates and when it runs."}

## A new model

**New model** opens a dialog over the page you are on. It makes the model as a draft and opens it in the editor. It opens from **Model** and an empty pipeline's **New model** on [the Pipelines screen](pipelines), from **Model** on [a pipeline's page](pipeline-page), from **Model** on the workspace lineage, from **New model reading this** on a table's page, from a data source's **Create an extract**, and from **New model** where a model is not found. Opened from inside a pipeline, it starts in that pipeline and says so in its title, "New model in *pipeline*". The old address, `pipelines/new`, still opens it: `?folder=` chooses the pipeline (`~` for the top level), `?language=typescript` starts on Code, `?language=extract&source=` starts on Copy a table with the source chosen, and `?reads=` starts the SQL on a table. A reload does not keep the dialog open.

Three cards say what the model is. The first is chosen and has the focus. The arrow keys move between them, and Enter takes the one with the focus and moves to **Name**.

| Card | What the model starts as |
| --- | --- |
| **SQL** | "A SELECT over this workspace's tables." The editor opens on `select * from`, with the tables beside it. From a table's page, it starts as a select of that table's columns. |
| **Code** | "TypeScript that yields rows." The editor opens on TypeScript that declares its output and yields one row. Without `code:write` the card is grayed and says "Writing code here takes code:write". |
| **Copy a table** | "From a data source, so SQL can join it." See [Copy a table](#copy-a-table). |

| Control | What it does |
| --- | --- |
| **Name** | The model's name, after its pipeline, which is shown before the field. Its path, and its derived table's, is the pipeline and this name. A path takes lowercase letters, digits, `-` and `_`; any other gives "Lowercase letters, digits, - and _.". A path already in use says "*path* is taken. Try *name*_2." on the field. |
| The pipeline, at the foot | "In *pipeline* · change", or **Select a pipeline** when it opened outside one. Its menu has the workspace's pipelines, **Not in a pipeline**, and **New pipeline…**, which asks for **New pipeline**, its name. A name some pipeline has already says "There is a pipeline *name* already. Choose it instead." Creating with none picked says "Select a pipeline, or Not in a pipeline." |
| **Create draft and open** | Saves the draft and opens it. The console says "*path* is made as a draft." A refusal other than the name is said in the dialog, and nothing is made. |
| **Cancel**, Esc | Closes it. Nothing is made, and the focus goes back to what opened it. |

Under the cards, one sentence says what it builds: "Builds the table *path*…", and what the editor starts with.

### Copy a table

The list is the tables of a data source set up in this workspace, as a worker last read them, by name, each with "About *N* rows" or "Rows not counted yet", its key and its column that says when a row changed. A search field shows from 11 tables. The source starts as the one asked for, else the one the pipeline's last extract copies, else the first set up here; **change** chooses another (one declared but not set up here is grayed and says "Not set up in this workspace"). **read again** asks a worker to read its tables again. With no source set up it says "No data source is set up in this workspace. Set one up on Data sources." With no tables read yet it says "No worker has read the tables of *source* yet." and has **Read the tables**. A worker that does not answer, or cannot read the source, is said as on [the data source's page](../data/data-sources).

**Each run copies** is chosen from the table: **Only changed rows** for a table with a key and a column that says when a row changed, merging on the key and reading only the rows changed since the last run; **The whole table** otherwise, with the reason under it ("No column says when a row changed, so each run copies the whole table."). The name starts as the table's. The foot says which settings the model is made with, as "Writes extract · writeMode · mergeKey · incremental". Its columns and their names in the table are set in the editor, under [An extract](#an-extract).

Without `resource:write` the dialog says "Making a model takes resource:write." and makes nothing. In a production workspace it says "Models are written in a dev workspace and promoted to this one."

## Controls

### The header

The title is the model's pipeline and its name: the pipeline is a link to it. Beside them, its status, as [Pipelines](pipelines#health) words it, once its runs are read.

| Control | What it does |
| --- | --- |
| Pencil beside the name | Opens **Name and path of** *path*, with **Path** and **Title**. Saving it makes a draft that moves the model. Not shown to someone without `resource:write`, or while the repository owns the model. |
| The draft badge | **Draft, never deployed** for a model only a draft has, **Draft · N changes** for a draft over a deployed model, and **Removing** when a draft removes it. While a change is saved it says **Saving…**; a save that failed says **Not saved**, with **Retry**. With no draft it says **In the console** or **In the repository**: where the model is kept, which is where it was last deployed from. |
| Who is editing | A person who has the same draft open shows as "*name* is editing." |
| Undo, Redo | Take back and put back a change. The SQL has the editor's own undo. Not shown on a model that is read only, nor on a phone. |
| **Backfill…** | Only for a deployed model that reads only new rows, and not while a draft removes it. Opens [the backfill grid](#backfill), the same as **Backfill…** on [a pipeline's page](pipeline-page). It backfills the model as it is deployed, whatever the draft says. Disabled, with why, for someone without `model_run:write`. Not shown on a phone. |
| **Run** ▾ | **Run this model**, **Run what it reads, then it** and **Run it and what reads it**. A model that adds rows on each run also has **Run a full refresh…**. (**Run a full refresh…** and **Backfill…** for a model that reads only new rows are on [a pipeline's page](pipeline-page#run) and, for **Backfill…**, beside **Run** here.) Each opens a window that lists, in order, each model the run runs and what it rewrites: the rows of its window ("rewrites the rows whose *day* is from …"), every row, or that it is paused and skipped, and if a run of it is going, that it waits for that run, with a link to it. **Run** starts it, and the console says "Started a run of …" with **Open the run**. A run runs what is deployed: with a draft, the window says "A run runs what is deployed. Your draft runs once it is deployed." Disabled, with why, for a model that is not deployed and for someone without `model_run:write`. |
| **Deploy draft** | Only with a draft. Asks first, "Deploy *path*?", with the changes the draft makes, then deploys this model's draft alone: your other drafts stay drafts. The console says "Deployed *path* as version N." On a phone it is in ⋯. |
| ⋯ | **Delete draft** throws the draft away: the model goes back to how it was last deployed, and one that was never deployed is gone. **Delete** saves a draft that removes it; "Its derived table and its rows stay, as every table's do." **Keep this model** takes back a draft that removes it. Each asks first. |

A change is saved to the draft on its own, a moment after the last one: there is no **Save**. :kbd[⌘S] saves at once, and the console says "*path* is saved as a draft." A save that fails is tried again, waiting longer each time; after five tries it stops, and the badge says **Not saved** until the next change or **Retry**.

Under the name, the description: what the table holds, in a sentence. Press it to change it: :kbd[Enter] keeps it, :kbd[Shift+Enter] starts a new line, and :kbd[Esc] puts it back. With none it says "Say what this table holds". Read only, it is plain text, and nothing when there is none.

### The thin bar

A model the repository owns is read only. Over the SQL, one line says so: "Read-only. The repository owns this model; change it there, or take it over to change it here." with **Take over…** for someone with `resource:write` in a dev workspace. **Take over…** asks first, in three lines:

- "You can change it here. Your changes are a draft until you deploy."
- "Once deployed, the console owns it."
- "Repository deploys are then refused until `volvel pull` brings your change into the repository, or `--force` takes it back."

**Take over** saves the draft that takes it over, and the bar is gone. A model defined in code in the repository says "Read-only. The repository owns this model; change it there." and has no **Take over…**. Every editor that can take a resource over uses this bar and these words: see [Definitions in code](../../../../develop/explanation/cli/definitions-in-code).

### The SQL and the checks

| Control | What it does |
| --- | --- |
| **SQL**, **File** | **SQL** is the editor; for a code model it says **Code**, and for an extract **Extract**. **File** shows the model as it will be committed, read only, with its path, `platform/<path>.model.yaml`, beside the tabs: every setting of the rail is in it. A code model has two files, its YAML and its code, each a tab of its own. The view is in the address (`?view=file`). |
| The SQL editor | Completes from the workspace's tables, and offers the other models' names. :kbd[⌘↵] runs the preview for as many rows as **Limit** says, as the **Preview** button does. :kbd[Enter] on a column in the table browser puts its name at the cursor. |
| The check line | "Checking…" while the check runs, **Checks pass** when the checks a deploy runs pass, or **N problems** ("1 problem" for one) a deploy would refuse. If the checks could not run it says "The checks could not run:" and why. The check runs 400 ms after the last key. |
| **Problems** | One line for each problem, in the words of the CLI. A problem with a place has a button **Line N, column M** that shows it in the SQL, and a table name the SQL gets wrong can have **Use** *name* buttons that put the right name in. |

### The tabs under the SQL

| Tab | What it holds |
| --- | --- |
| **Preview** | **Preview** (or :kbd[⌘↵]) runs the `SELECT` on a sample, read only, as a query runs, for as many rows as **Limit** says: **100**, **1,000** or the most the check allows. It says "Rows you aren't allowed to see are left out of the preview; a run reads every row. A preview stops after N seconds." The tab then says how many rows and how long, "2 rows · 26 ms", and the answer names the tables it read, then shows the rows. For a merge it says whether each value of the key is on one row. If the SQL changed since the preview, a line says so. |
| **Columns** | With its count, and "4 of 5 described" at the strip's end. Each column is a row: **Column**, **Type**, **What it holds**, **Shown as**, **Look up fast**, **Tests** and **Access**. **Type** is the SQL's, read only (cast a column in the SQL to change it); a `uuid` column's type opens a menu that sets the table whose rows it holds the IDs of (`references`), not a derived table. **What it holds** is edited in its cell, up to 500 characters: :kbd[Enter] or leaving it keeps it in the draft, :kbd[Esc] puts it back, and emptying it takes the description out. Empty, it says "Say what one row of it holds". **Shown as** is one radio across the rows (the arrow keys move it) for the column that stands for a row; only text columns can be chosen, the others say "not text", and the **×** beside the heading goes back to the default (its name, else its title, else its first text column, in the heading's tooltip). **Look up fast** is a checkbox that makes a one-column index; the key's columns show a key, as the key is always indexed. An index of several columns in the file is shown once under the table, "Looked up fast together: day + clinic · set in the file", and is not changed here. **Tests** shows the column's tests (Not empty, Unique on the column alone, One of, Points to) as chips with their last result, the same tests as the Tests tab; a chip opens the test, and **+ Test** offers only the kinds that fit the column, with the column fixed. **Access** says **rule** when a rule uses the column, and opens the Access tab. A column the file names that the SQL no longer gives is struck through, with "Not in the SQL · Remove". Before a preview, the columns are the checked SQL's, or its table's as deployed, with "Preview to see its columns". A cell the draft changed has a dot. Read only, the same table has no inputs. On a phone each column is a card. The foot says "Volvel adds id, created_at and updated_at. Types come from the SQL; cast a column there to change it." and "Writes columns · display · indexes · tests". |
| **Tests** | With its count, "N pass" after a run whose tests passed, or "N failing". "Checked after a run writes and before its rows are kept. A failing test keeps the rows from before." Each test is a sentence ("`day` is never empty", "Each `day` + `clinic` appears once", "`clinic` is northside, riverside or hilltop", "`clinic` is a row of clinics", or a test in SQL's **Says**, else its name), with its kind (**Not empty**, **Unique**, **One of**, **Points to**, **SQL**) and its last result: "Passed at 21:00", "Failed at 21:00 · 3 rows broke it" with **Show the rows**, or "Not run yet". A test the draft adds or changes is marked **Draft**. A `unique` on exactly the key, or a `not_null` on a history's key column, says "the key already makes this true", and a test on one column says "also on the Columns tab". **+ Test** (up to 50) offers **Not empty**, **Unique**, **One of**, **Points to** and **SQL**, and opens the test in place: its column, from the columns that fit; for **One of**, the values of the preview with how many rows hold each, and **Add values**; for **Points to**, the table and **By its column**; for **SQL**, **Name**, **Says** and the SELECT of the rows that break it, from `this`. **Try it** runs that one test on the preview: "On the preview: 0 rows break it", "3 rows break it" with **Show them**, or Postgres's error, on its line. **Add test** does not wait for a try. **Run tests on the preview** tries every test and says each result under its last run's, and once that the preview reads the rows you can see, and the whole result. Each test's ⋯ has **Edit**, **Duplicate** and **Remove**, which a toast's **Undo** puts back. |
| **Access** | With its count of rules. Who sees the rows of the derived table, as three cards: **Anyone who can read data**, **Rules decide** or **Only the all-rows permission** (`rules: { type: rules, rules: [] }`). Each rule is one sentence with blanks: "A reader sees a row when its [clinic] is [one of] [their groups]", with ⋯ to duplicate or remove it; a column no rule can test is grayed with why. **+ Rule** and **or start from** add one, the second from examples built from the table's columns. **Check as** a person or a group says what they would see by the rules on screen: "sees 1 of 3 clinics, 1,204 of 3,566 rows". It needs `data_all:read`, and a model that has never run says to run it once. When an input has rules this table's would expose, a warning names it, with **Start from invoices' rules** (for an input named invoices) when they name columns this table has. The foot says "Writes rules". |

The tab you were on is kept for the next model you open.

### The rail

Each part is a sentence. A pencil beside it opens its settings in a sheet; **Columns ›**, **Tests ›** and **Access ›** open their tab. Read only, the pencil says **See** and the sheet's fields are read only. The foot of a sheet names the keys of the file it writes, as "Writes writeMode · mergeKey", and **Done** closes it.

| Part | What it says |
| --- | --- |
| Status | Its status and its last run, as a link that opens it in [Runs](../operate/runs): "Built at *time* from *what it reads*", with the rows it added and changed; the error of a failed run, with **Open the run**; "Running", since when; or **Never built**: "Deploy it, then run it to build its table." for a model that is not deployed. |
| Draft | Only with a draft: what it changes from what is deployed ("2 changes from what's deployed: its SQL and its description."), and that the deployed model keeps running until you deploy. **Compare with deployed** shows the two files side by side. Its ⋯ has **Delete draft**. |
| **How it updates** | One sentence, the one every page says of a model: "Rebuilds the whole table.", "Adds rows.", "Rewrites the last 2 days, by day, stored by month.", "Updates rows by day + clinic." or "Keeps every version by code." Under it, what each run reads: "Reads every row of its inputs each run. Not stored by date.", "The first run reads every row.", or the days of this month, in UTC, its next run rewrites; when those start before this month it says "Its next run rewrites rows from *day* on, in UTC." A draft that changes it says "Changed in your draft. Deployed, it …". The sentence and its pencil open the **How each run updates its table** popover (below). |
| **When it runs** | What starts it: its schedules in words ("Every hour at :00, Pacific") with its next three runs in the schedule's zone; "After vetbase/visits" for a model that reads another model, followed by "And whenever someone presses Run."; or "Only when someone presses Run". Paused, it says by what ("Paused by the pipeline"), with **Resume** where it can be resumed. "Stale after 2 hours without a good run", and where that alert goes: the workspace's alert setting, or "Nobody is alerted yet · Set where alerts go", each a link to **Alerts**; not set, "Stale after Not set", with **Set**. Whether a change to what it reads starts it. A code model adds its **Options**: its worker pool, its time limit, its memory, its retries and what it uses. Its pencil opens the **When it runs** popover (below). |
| **Lineage** | **Reads**: the tables the SQL names, as chips that link to the table or the model. A name that is not a table of the workspace is marked **not found** and shows its line in the SQL. "From the SQL." **Read by**: the models, tables and apps that read its table. A code model says what it declares it reads, with a pencil. |
| **Columns** | "5 columns, 4 described", then "Shown as clinic" when a column is chosen, with **Columns ›**. |
| **Tests** | "3 tests passed at 21:00", "1 of 3 tests failed at 21:00: its rows were not kept", "2 of 3 tests passed at 21:00, 1 not run yet", or "N tests, not run yet", with **Tests ›**. |
| **Who sees its rows** | One sentence: "A reader sees a row when its clinic is one of their groups.", with **Access ›**. |

The rail is a column of its own from 1280 px wide. Narrower, it is a **Settings** tab under the SQL. On a phone, the header keeps the name, the status and **Run**, and the rest is under ⋯.

### When it runs

The pencil of **When it runs** opens a popover beside the rail (on a phone, a sheet that fills the screen). It stays open across a reload, and **Back** from a page it links to opens it again.

| Part | What it does |
| --- | --- |
| The line on top | What starts it, in one sentence: "Runs every hour at :00 and weekdays at 06:30, Pacific. Anyone can also press Run." The zone is named once. Under it, **Next:** (while it is paused, **Once resumed:**) lists the next three runs, merged across the schedules, then "…" and the next run of each schedule not among them. A day is named only when it is not today. They change as a schedule is edited. When they cannot be worked out, they are not shown. Paused, it says by what, with **Resume**. A draft that changes what starts it says what is deployed. |
| **Schedules** | Each schedule is a row that reads as a sentence: "Every hour at :00" over "Every day of the week", "Weekdays at 06:30". A schedule the scheduler refuses says why on its row, in the words a deploy uses. Pressed, it opens in place: **Every** (**Hour**, **Day**, **Week**, **Month** or **Cron**), **On** with a button for each day and **Weekdays**, **At**, and its time zone. **Cron** takes the cron line, with what it reads as under it. Its **⋯** has **Duplicate** and **Remove**. **+ Schedule** adds one in the workspace's zone; a model has at most 10 ways to start. |
| **Also run when … change** | A switch, named with the tables the SQL reads. On, "After 1 minute without a change, or 10 minutes at most", each number a blank to change. A wait left at its default writes no key. An extract has none: a data source does not say when its tables change. |
| **If it falls behind** | "Call it stale after [2] [hours] without a good run", in hours or days; empty is not set. Set, it says where the workspace's alerts go, "and alerts go to ops-alerts (the workspace's alert setting) · Change", or "Nobody is alerted yet · Set where alerts go", each a link to **Alerts**. A model has no alert setting of its own. |
| **Runs on a worker** | A code model's worker pool, time limit, memory, retries and what it uses. |
| The footer | The keys it writes, "Writes triggers · freshness", and **Done**. |

By hand is not a setting: a person, the CLI or the API can always start a run, so the line on top says it once. A `{type: manual}` in a model's file is kept as written.

### How each run updates its table

The popover beside the rail's **How it updates** (a sheet below 1,280 px; the whole screen on a phone). Esc or **Done** closes it, and the focus goes back to the sentence.

| Part | What it shows |
| --- | --- |
| The live line | What the next run reads, from the values on screen and what its last run kept: "The next run rewrites **Dec 6 to now**: 2 days before the newest day it has, Dec 8. Older rows stay.", with the day strip for this month, in UTC. Stored by a month, it says the whole month that holds that day. A model no run has read by its column says "The first run reads every row." |
| **Rebuild the whole table** | "Every run replaces every row." `writeMode: replace`, no `incremental`. |
| **Add new rows** | "Adds the rows its SELECT gives to the rows it has. Never changes a row." `writeMode: append`; it never reads only new rows. |
| **Rewrite recent days** | "Replaces the rows of the last few days, for rows that arrive late or change." `writeMode: replace` with `incremental`: **By** (only date and time columns; the others are listed grayed, "needs a date") and **Look back** (a number and days or weeks, and hours or minutes for a time). **Store by**: **Nothing**, **Day**, **Week** or **Month** (`partition`, in UTC), and with one, **Delete *months* older than** (`keep`). |
| **Update rows by key** | "Adds new keys and changes rows whose key it has." `writeMode: merge` with **Key** (`mergeKey`), picked from the SELECT's columns as chips. **Each run reads**: **Every row** or **Only rows newer than…**, with **By** (a date, a time or a whole number) and **Look back**. **Store by** once it reads by a date or a time; before that it says "Pick Rewrite recent days or a By column first." |
| **Keep every version** | "When a key's row changes, closes the old one and adds the new one." `writeMode: history` with **Key**, **Each run reads**, **Opens a version when these change**, **Dated by** and **A key no longer given** (`history`). |
| **Set in the file** | A file whose keys none of the five says, such as a merge that looks back hours on a date column, is shown as the file has it, with no option picked. Picking one replaces it. |
| The footer | "Takes effect on the next run. Old rows aren't rewritten; Backfill does that.", the keys it writes ("Writes writeMode · mergeKey · history · incremental · partition · keep"), and **Done**. |

Moving to another option keeps what still applies (the key, from **Update rows by key** to **Keep every version**), says what it took out, and picking the option again puts it back. A model the repository owns shows the same popover read only, with **Take over…**.
## Backfill

**Backfill…** opens one side sheet, **Backfill *path***, from every place that offers it: this header, a model's panel and a pipeline's heading on [a pipeline's page](pipeline-page), and a cell of **Partitions** on [a derived table](../data/derived-table) or a [pipeline run](../operate/pipeline-run). It runs the model again over the months, weeks or days you pick, oldest first, in UTC. It is offered for a model that reads only new rows. A model that does not says so in the sheet, with a link to **How it updates**, instead of a grid.

::screenshot{name=console/backfill-months alt="The Backfill sheet of a model stored by month: a grid of months, a row for each year, with the picked one marked, and under it the numbered plan of what each run rewrites."}

| Part | What it does |
| --- | --- |
| The grid | A model stored by month shows a row of months for each year, one under another. A model stored by week shows a year of weeks, with **Previous** and **Next** for the years. A model stored by day, or not stored by a grain, shows a Monday-first calendar month, with **Previous** and **Next**. A legend says what a cell is: **Has rows**, **No rows**, **Picked**, **Last backfill**, and **Older than it keeps** when the model keeps only recent partitions. Each cell says whether it holds rows. The last backfill is ringed. A month older than what **Delete months older than** keeps is grayed, "Older than it keeps (24 months)", and a cell in the future, "Not yet". |
| Picking | A click toggles a cell, a drag picks a run of cells, and :kbd[Shift]-click picks a range. By keyboard, the arrow keys move, :kbd[Space] toggles and :kbd[Shift] with an arrow extends. **Clear** takes every pick back, and "*N* picked" counts them. |
| Quick picks | For months: **This month**, **Last 3 months**, **Every month with rows**. For weeks: **This week**, **Last 4 weeks**, **Every week with rows**. For days: **Today**, **Last 7 days**, and for a model stored by day **Every day with rows**. |
| **Each run reads** | For a model not stored by a grain: **A day**, **A week** or **A month**, which cuts the days picked into runs. |
| The sentence | Under the grid, what a pick means, always in UTC: "It's stored by month, so you pick whole months; click or drag. Months are in UTC." |
| **Rebuild what reads it, after** | A checkbox, with the models that read it listed beside it ("nothing reads it" when none does). Ticked, each of them gets a line in the plan, after the model. |
| **What it will do** | One numbered line for each run, oldest first, with "≈ N rows" from its partitions or "no rows yet", and ", so far" for the current period. Picks that are apart are separate backfills, "Backfill 1 of 2" and so on, started in order, each waiting for the one before. A refusal is shown on the plan, and a run going now holds the button, with **Open the run**. |
| The foot | "Last backfill: May 2023, 106 rows", **Cancel**, and **Backfill** (**Backfill 3 months** once something is picked), which says "Started a backfill of *path*, 3 months." Without `model_run:write` it is disabled, and says why. |

A model that has never run can be backfilled: that is how a new model's history is filled. The sheet says "No rows yet: run it first, or pick what to fill." The sheet is full screen on a phone.

## An extract

An extract copies a table of a [data source](../data/data-sources) into its derived table. It has no SQL: in its place the editor shows **Extract**, with its source, its table and its columns. The instance never reads the source itself. A worker of the pool the source names reads it, for the list of tables and for the preview as for a run.

| Control | What it does |
| --- | --- |
| **Data source** | The workspace's data sources. One declared but not set up here says so, with **Connect**, which opens the same form as **Connect** on Data sources (its fields per kind of database, and for SQL Server how it signs in); once connected, its tables can be read. One not reached when it was last checked says so, with a link to its page. |
| **Read the tables**, **Read the tables again** | Asks a worker to read the source's tables and their columns. "As a worker read them" and when; after a day it adds that they may have changed. While a worker has not taken it, it says which pool it waits on. After 30 seconds with no worker it says so in the words the data source's page uses, 'No worker of the "<pool>" pool answered in 30 seconds…', then 'Start one (see the "<pool>" pool on Workers), or try again.', with **Try again** and the tables still shown with their age. A source the worker could not read says 'A worker of the "<pool>" pool tried to read <source>, and could not', with its reason, a refused password among them, and a link to the source. The preview says the same. |
| The list of tables | The source's tables, as a worker read them, each with its count of columns. A search field shows from 8 tables. A table that is gone since says "The table … is gone from …, as a worker last read it." |
| **Its columns from the source** | A box for each column: each one ticked is copied. Each has its name in the table: `id`, `created_at` and `updated_at` start as *table*`_id`, `made_at` and `changed_at`, since Volvel adds columns of those names. A timestamp without a zone has **Time zone of** it (UTC when left empty). A column of a type a table cannot hold, such as `bytea`, is left out and says so. Under them, what the deploy review says of the types. |
| **Preview** | A worker reads the first 20 rows, as the extract reads them, with its names and its types. Nothing is written. While it waits it says which pool it asks and for how long. A change since says so. |

In the rail, **How it updates** says what it copies: "Copies changed rows, by *column*" or "Copies the whole table". **Lineage** shows the source's table as a chip that links to it. In the **How it updates** popover, **By** takes one of the columns it copies, by its name in the table, and under it is what a row deleted at the source becomes: "A row deleted at the source is not seen by a copy of only new rows: it stays here until a full refresh reads the whole table." **When it runs** has no **Also run when … change**: a data source does not say when its tables change.

On [a pipeline's page](pipeline-page) the source's table is a dashed card of its own under **From**, before the extract, with its source's name.

## States

| State | What you see |
| --- | --- |
| Loading | A placeholder while the model, its tables and the workspace's schema are read. The status is not said until its runs are read: the rail says "Reading its runs…". |
| No model at the path | "There is no model at *path*. It was discarded or removed, or the address is wrong." with **New model**. |
| Not loaded | The error state, with a retry. |
| Never built | **Never built**, and how to build it. |
| Waits in a copy | A model that adds rows on each run, in a clone or an imported tenant, when Volvel does not know if it had read the newest rows of its inputs: "This workspace is a copy. Volvel does not know if the model had read the newest rows of its inputs before the copy was made, so it does not start by itself for them." Under its status, with how to correct its table. |
| Waits after a rename | A model that adds rows on each run, when a table that it reads was renamed and the last good run is from a version before 0.15. Volvel does not know if that run had read the newest rows. Under its status: "A table that this model reads was renamed. Volvel does not know if the model had read its newest rows before the rename, so it does not start by itself for them." It then says how to correct its table. |
| Waits because its table has rows | A model that adds rows on each run and that was deleted and then made again. It has the rows of before, and a run adds them again. Under its status: "The table of this model had rows before the model's first run." It then says to use **Run a full refresh…**, in the model's **Run** menu. After that, the model starts by itself. |
| Not run here yet | The rows came with a clone or an import of the workspace: its status, "Not run here yet", and "Its rows came with the copy of this workspace." |
| Running | **Running**, since when, as a link to the run. |
| Failed | The error of its last run, with **Open the run**. |
| Paused | **Paused**, and by what: "Paused by its workspace: it runs only by hand". |
| Tests failed | "N of M tests failed at *time*: its rows were not kept" in the rail, and "Failed at *time* · N rows broke it" on the test's row. |
| Owned by the repository | The thin bar, with **Take over…**. The SQL and the settings are read only. See [The thin bar](#the-thin-bar). |
| Defined in code | The thin bar with no **Take over…**. Read only. |
| Removed in a draft | **Removing**: "Removed in your drafts. Nothing changes until that draft is deployed." Read only, with **Keep this model**. |
| Production workspace | Read only, with the notice about dev workspaces. |
| Read only | "You can read this model but not change it: that takes the permission to write resources (`resource:write`)." |
| Saving, not saved | **Saving…** while a change is saved; **Not saved**, with **Retry**, when it could not be. |
| Someone else saved first | The draft clash notice: the editor offers their version. |
| A proposal from the assistant | While the assistant's change to this draft is put in, a notice says so; the SQL change is one step of Undo, and it is saved as any change is. |
| No `sql:read` | The preview is disabled and a notice says that running the SQL takes `sql:read`. The checks still run. |

## Permissions

| Action | Needs |
| --- | --- |
| Open a model, and the checks | `resource:read` |
| Change it, the name and path, Discard draft, Remove, Take over, Create draft and open, Deploy draft | `resource:write`, in a dev workspace |
| Preview | `sql:read` |
| An extract's tables and its preview | `data_source:read` |
| Its status, its last run and its next runs | `model_run:read` |
| **Run**, **Backfill…** | `model_run:write` |

See the [permissions reference](../../../../administer/reference/permissions).

## Related

- [Pipelines](pipelines): the list of pipelines.
- [Lineage](lineage): every pipeline as a lane.
- [A pipeline's page](pipeline-page): its models in the order they run, and how to run them.
- [Derived tables](../data/derived-table): the page of the table a model builds.
- [Tables](../data/tables)
