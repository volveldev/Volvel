---
title: Queries
topic: data-queries
description: "Every control, state and permission of the Queries screen: the SQL editor, a query's parameters and rows, saving it as a draft, renaming and removing it."
subjects: [queries, sql]
moved_from:
  - data/queries
---

The **Queries** screen is where a question about a workspace's tables is written in SQL, run, and kept by name. A query only reads. It names a table by its path, and each table's rules for who sees which rows apply to whoever runs it. A query that is kept is a :term[resource]{id=resource} of the workspace: a draft until it is deployed, then versioned, deployed and promoted with the rest of the workspace.

The screen is reached from **Data**, then **Queries**. F1 (**Help for this page**) opens the help topic `data-queries`. An address can name the query to open: `queries?query=<path>`.

::screenshot{name=console/queries-editor alt="The Queries screen as a workbench: the table browser on the left, a query with a date field for its parameter in the middle, and a result of three rows in the Rows tab under it."}

## Layout

The screen is a workbench that fills the window: the table browser on the left, the open query in the middle, and its rows under the SQL. The line between the browser and the SQL, and the one between the SQL and the rows, can be dragged, and are kept. From 768 to 1,023 pixels wide the browser folds to a rail with **Show the tables** and **Find a table or column**, which open it over the SQL; :kbd[Esc] closes it. Narrower than that the browser sits above the query.

### The table browser

The same browser is beside a model's SQL in the [model editor](../build/model-editor). **Find a table or column** keeps the tables and columns whose names hold what you type; :kbd[/] puts the cursor in it, and :kbd[Esc] clears it. "No table or column matches “x”." when nothing does. It has four lists:

| List | What it shows |
| --- | --- |
| **Workspace tables** | The tables you may read, with about how many rows each holds when you may read the workspace's tables (exact under 10,000). Each opens to its columns with their types, and a reference column shows `→` and the table it points to. A table whose path is over 63 bytes is left out: it can be put on a page and cannot be written in SQL. "No tables yet. Make one in Data › Tables." when there are none. |
| **Built by pipelines** | The tables models build, marked **model**. |
| **Data sources** | The workspace's data sources, marked **read only**. Each opens to the tables it offers. |
| **Saved queries** | Every query of the workspace, by title when it has one, with "Renamed from X, once deployed." for a query a draft renames. A query that has a draft is in the list too. Choosing one opens it. "None yet. A query that is saved can be run by name, by anyone who may read its tables." when there are none. |

A click on a table opens or closes it. :kbd[Enter] on a table, and a click or :kbd[Enter] on a column, puts its name in the SQL at the cursor, in double quotes when it needs them. A table or a column can also be dragged into the SQL. The tables you opened are kept through a reload.

### Folders of saved queries

**Saved queries** shows the queries in the workspace's folders, in the folder list that every kind's screen uses. A folder is a part of a path: the query `reports/fees` is in the folder `reports`. Each folder has its icon, its title, its path and the number of queries in it. A folder without a title shows the last part of its path. In its folder, a query shows its own title or name, with its path under a title. The queries that are in no folder come last. The folders are open at first. A click, or :kbd[→] and :kbd[←], opens and closes one. With :kbd[Alt], a click also opens or closes the folders in it. The list keeps the closed folders for this browser tab, so a reload keeps them closed. Over the list, **Your order** and **A–Z** set the order of the queries in each folder, and **Expand all** or **Collapse all** opens or closes every folder. A search finds a query by the title of its folder too, and opens the folders that hold what it finds. Each list is one stop of :kbd[Tab]. In it, :kbd[↑] and :kbd[↓] move between rows, and :kbd[Shift] :kbd[F10], or the menu key, opens a folder's **⋯**. A folder's **⋯** has **Open folder**, which opens the folder's page on [All resources](../build/resources#a-folders-page). In a dev workspace, with `resource:write`, it then has the actions on a folder: **Edit folder…**, **Move or rename…** and **Delete folder…**. See [A folder's actions](../build/resources#a-folders-actions).

## Controls

The header's first line is the query's title, else its path, or "A new query" for one that has no name yet. Then, left to right:

| Control | What it does |
| --- | --- |
| State pill | **Draft, never deployed** for a query that exists only as a draft, **Draft** for a deployed query with a draft that changes it, **Removing** for one a draft removes. "Not saved" when the text has changes you have not saved. |
| **Name and path** (the pencil) | Opens "Name and path of …". See below. Shown when a query is open. |
| **Limit** | How many rows a run asks for: **100**, **1,000** or the most a run may give (10,000). It starts at 1,000. Its name is "Limit N rows to return". Shown to someone who may run SQL. |
| **More** (⋯) | **New query**, which opens an empty editor and asks "Leave without saving?" first when what you typed is not saved; and **Delete draft** or **Delete**. **Delete draft** is offered for a query that has a draft, and asks "Delete this draft?": "The query goes back to its deployed version. One that was never deployed is not created. A copy of the draft stays in its history." **Delete** is offered for a deployed query with no draft, and asks "Delete this query?": "This saves a draft that deletes it. Nothing changes until that draft is deployed." A query managed in the repository says "Managed in the repository: the query is removed there." in place of either. |
| **Keep this query** | On the notice of a query a draft removes. It asks "Keep this query?": "This throws away the draft that removes it. The query stays as it was last deployed." |
| **Save** ▾ | A menu of two. **Save query…** (for a query that has no name) opens "Save this query", with the field **Name, such as reports/fees**; **Save query** (for an open query) saves its text, description and parameters as a draft on the revision you opened. **Save as a model…** opens [Save as a model](#save-as-a-model). Each says under it what it does, or why it cannot now: "Write the query first.", "It is removed in your drafts.", "The repository owns it: take it over first.", or for a model "A model's SQL takes no parameters, and this query has *N* parameters." Not shown when you may not keep queries. |
| **Run** | Runs the query once and shows the result under it. See [Run](#run). Not shown to someone who may not write SQL and has no deployed query to run by name. |

Saving says "<path> is saved as a draft. It can be run by name once it is deployed." with the link **Review and deploy**, which opens the **Deploy** screen of a dev workspace. Nothing is deployed by saving.

### Save as a model

"Save as a model" makes a [model](../build/model-editor) whose SQL is a copy of the query's, as a draft, and opens it in the editor. The query stays as it is. The dialog shows the SQL, read only, and asks:

| Field | What it takes |
| --- | --- |
| **Pipeline** | Where the model goes. It starts on the pipeline that builds the first model the query reads, said as "*pipeline* · where the table it reads is built". A query that reads no model starts on **Select a pipeline**. **Not in a pipeline** and **New pipeline…** are offered too. |
| **Name** | The model's name, after its pipeline. It starts as the query's name. |

A sentence says what it builds and what it runs after: "The query stays as it is. The model is a copy of its SQL that builds *path* and runs after *model*." **Create draft and open** makes it; a path in use is said on **Name**.

### Name and path

"Name and path of <path>" says "It stays the same query: its history, its data and what is bound to it come along, and <path> keeps answering for 90 days. Nothing changes until the draft is deployed."

| Field | What it takes |
| --- | --- |
| **Key** | Shown, not editable. What the resource is, whatever it is called. It never changes. |
| **Path** | Where the query is found, up to 255 characters. |
| **Title** | What people read in lists, up to 200 characters. Empty is none. |

**Save as a draft** is the one action. When the path changes, the dialog lists the dashboards that name the query: "These dashboards are saved as drafts with the new path" ("This dashboard is saved as a draft with the new path:" for one) for dashboards kept by the console, and "These dashboards are the repository's, so they are not changed here" for the repository's, which find the query by its key until the path is changed in the repository. After **Save as a draft** the screen moves to the query at its new path. See [Rename or remove a query](../../../how-to/queries/rename-or-remove-a-query).

The button is off, with its reason as a tooltip, for a query defined in the repository's code ("It is defined in the repository's code. Change its path or title there, and give it key: …"), for one being removed, and while the editor has changes you have not saved ("Save the draft first.").

## The editor

The editor is labeled **The query**. It completes tables, columns and functions from what the workspace has. Keys:

| Key | What it does |
| --- | --- |
| :kbd[Ctrl+Enter] (:kbd[⌘↵]) | Runs the query. |
| :kbd[Ctrl+S] (:kbd[⌘S]) | Saves it, as **Save query** does. It does nothing on an empty editor. |
| :kbd[Ctrl+K] (:kbd[⌘K]) | Opens the console's search and jump list. |
| F1 | Opens help for the page. |
| :kbd[Ctrl+M] | Monaco's own key: :kbd[Tab] then moves focus on instead of indenting, until you press :kbd[Ctrl+M] again. In the editor :kbd[Tab] indents and :kbd[Esc] does not leave it. While the editor has focus a line says "Tab indents. Press Ctrl+M, then Tab, to move on." |

The editor is read-only for a query being removed and for someone who may not write SQL. The SQL it takes, and what it refuses, is in the [SQL reference](../../../../develop/reference/queries/sql-reference).

## Under the SQL

Under the SQL are tabs, and the one you chose is kept through a reload. Beside them: "Rows you aren't allowed to see are left out."

| Tab | What it shows |
| --- | --- |
| **Rows** | The result of the last run, with how many rows and how long it took. See [Run](#run). A run moves to this tab. |
| **Columns** | The columns the last run gave, with their types. "Run the query to see the columns it gives." before a run. |
| **Details** | Shown for a saved query, and for one with parameters. **What it is for** takes a description of up to 500 characters, saved with the query. Each parameter's fields, under its `$n` (see [Parameters](#parameters)). **Used by**: what uses the query, deployed or in a draft, each as a link with its kind and how; "Nothing uses it, deployed or in a draft." when nothing does, and "What uses it could not be read: …" with **Try again** when the read fails. |

## Parameters

A query has one parameter for each `$1`, `$2`, … in its text. Counting skips strings, comments and dollar-quoted text, and stops at 20.

- A **field** for each parameter is shown under the editor. Its label is the parameter's label, else its name, else `$1`. A parameter you did not name is saved as `p1`, `p2`, so a saved query's field reads **p1**. A **Yes or no** parameter is a menu with **Not set**, **Yes** and **No**. A **date** is a date field. Others are text, with the type as a hint. A value that does not fit is said as you type, for example "Must be a whole number.", and **Run** sends nothing until it does. A parameter marked needed and left empty says "A value is needed." A field you leave empty starts as the parameter's default.
- The **Details** tab, shown when the query has parameters, has a group for each one, headed by its `$n`, with **Name of parameter n**, **Type of parameter n**, **Label of parameter n**, **Default of parameter n** and **Parameter n is needed**. They are saved with the query. A save is refused while a name or default is wrong, and says so on the field.

The fields, types and limits are in [Query parameters](../../queries/query-parameters).

## Run

**Run** asks for the query's rows and shows:

- on the **Rows** tab, "N rows · N ms"; over the table, "Read" with the tables the query read, and that the result was cut short when more rows than **Limit** or more than 5 MB of JSON were left out;
- a read-only table of the result. The columns keep their order and a column keeps its place when two have the same name. A whole number too large for a number to hold exactly (above 2^53) comes back as text. A day or month taken from a time in SQL is in UTC.
- for a query that ran and gave nothing: "The query ran and gave no rows." The column names are still returned by the API.

A refusal is shown in a red notice: "Line n, column n:" as a button that shows the place, with the text of the reason; the place is marked in the SQL and the editor scrolls to it. A run stopped by the time limit also says "Stopped by the time limit." A query that the database cannot run, such as a division by zero, says "The query cannot be run." with the database's own words. The result is a table only: there is no chart, export or builder on this screen. To chart a query, put it on a [dashboard](dashboards).

Without `sql:read`, **Run** runs a deployed query by name. See Permissions.

## States

| State | What you see |
| --- | --- |
| Loading, or failed | The page's loading state, or the error with a retry. |
| A query not there | "There is no query at X." and a notice: "There is no saved query at X. It was discarded or removed, or the address is wrong. This is a new query." |
| Removing | "This query is removed in your drafts. Nothing changes until that draft is deployed. The text shown is what is deployed now. Keep this query to take the removal back." The editor is read-only. |
| Managed in the repository | The thin bar: "Read-only. The repository owns this query; change it there, or take it over to change it here." Its text can still be run; **Save** waits for **Take over…**, which asks first in three lines. |
| Someone saved first | "Someone else saved this query after you opened it. Nothing of theirs was overwritten, and what you changed is still here, unsaved." with **Copy what I wrote** (puts your text on the clipboard) and **Load their version** (asks "Load their version?" and replaces what you changed). |
| Someone deployed or deleted the draft | "Someone else deployed this query after you opened it." or "Someone else deleted the draft of this query after you opened it." with **Copy what I wrote** and **Load what is deployed**. A query that was never deployed has nothing to load. |
| Cannot keep queries | "You can run queries here but not keep them: that takes the permission to write resources (`resource:write`). Ask whoever manages roles in this tenant." |
| Production workspace | "Queries are written in a dev workspace and promoted to this one, so they are not saved here. They can be run by name once they are promoted." **Save** is off. |
| Cannot write SQL | "Writing and running SQL takes the permission to read with SQL (`sql:read`)." It goes on to say whether the open query can be run by name. It is said in place of the notice about keeping queries. |
| Nothing run yet | "Nothing has run." on the **Rows** tab. |

## Permissions

| Action | Needs |
| --- | --- |
| See the list of saved queries | `resource:read` |
| Write and run SQL | `sql:read`. A wildcard does not give it. The built-in roles `tenant_admin`, `workspace_admin` and `developer` hold it. |
| Run a deployed query by name, with no draft and no unsaved change | `data:read` on each table it reads, at the workspace or the table. A query that reads no table needs `data:read` at the workspace. |
| **Save query**, **Save as a model…**, **Name and path**, **Delete**, **Delete draft** | `resource:write`, in a dev workspace. Saving SQL, or changing it, also needs `sql:read`. |
| See a table's columns in the browser | `data:read` on the table. A person with no standing in the tenant is told nothing. |
| See the tables' row counts | `table:read` on the workspace. Without it the counts are not shown. |

Each table the query reads needs `data:read`, and each table's rules for who sees which rows apply to the person who runs it. `data_all:read` sees every row. A run of SQL from here is written to the audit log as `sql.run` with the SQL, its hash, the tables and the number of rows, and never the result. A deployed query run by name is not recorded. See [SQL and data source permissions](../../../../administer/reference/queries/sql-and-source-permissions) for the whole list.

## Limits

| Limit | Value |
| --- | --- |
| SQL text | 20,000 characters |
| Parameters of a saved query | 20 |
| Rows returned | 1,000 by default, 10,000 at most |
| Result size | 5 MB of JSON, then the result is cut short |
| Time for one run | 15 seconds by default (the operator sets it, from 1 second to 10 minutes) |
| Description | 500 characters |

## Related

- [Write and run a query](../../../how-to/queries/write-and-run-a-query)
- [Query parameters](../../queries/query-parameters)
- [SQL reference](../../../../develop/reference/queries/sql-reference)
- [Dashboards](dashboards): where a query's answer is drawn.
- [How a query is answered](../../../explanation/queries/how-a-query-is-answered)
