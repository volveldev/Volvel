---
title: Scripts
topic: build-scripts
description: "Every control, state and permission of the Scripts list and of a script's page: its runs, triggers, users, settings and source."
subjects: [scripts, runs]
moved_from:
  - build/scripts
---

A script is a function the workspace runs: on a schedule, from a trigger, as a step of a flow, from an app, or by hand. The **Scripts** screen lists the scripts of one workspace and what each one reaches. Opening a script shows its page, with five tabs.

A script is **Managed in** the repository or the console. A script written with `defineScript` in the tenant's repository changes when a version is deployed. A script written in the console is a draft until it is deployed. See [Write a script in the editor](script-editor) for the editor, and [Script settings](script-settings) for what a script runs with.

A script has no schedule or trigger option of its own. A schedule is a separate resource that names the script; add one on the script's **Triggers** tab.

The screen is reached from **Build**, then **Scripts**, or with :kbd[g] then :kbd[s]. F1 (**Help for this page**) opens the help topic `build-scripts`.

## The Scripts list

The list has a description line ("Code this workspace runs. Each script declares what it reaches, so a run can reach only that."), a search box, the **Show** filter, and a table.

::screenshot{name=console/scripts-list alt="The Scripts list with a search box and the chips All, Failing, Never run and Drafted above a table of scripts, and the inspector of the selected script showing its timeout and retries, with the Open editor, Run, Add to a flow and Offer to an agent buttons."}

### Controls

| Control | What it does |
| --- | --- |
| **New script** | Opens the editor on a new script. Shown in a dev workspace only. |
| **Find a script** (its box says "Find by path or description") | Keeps the scripts whose path or description matches each word you type. A word matches as typed or spelled nearly so: `invoce` finds `invoices/export`. The list keeps its order. "*N* of *M*" says how many scripts show. :kbd[/] puts the cursor in the box, and :kbd[Esc] empties it. The text is in the address (`?q=`). If nothing matches, the list says "No scripts match “*text*”" with **Clear**. |
| **Show** | Chips that filter the list: **All**, **Failing** (the last run failed), **Never run** and **Drafted** (the script has a draft). Each carries a count. The choice is in the address (`?filter=`). |
| A row | Chooses the script and opens its inspector (`?item=`). The script's path is a link to its page. |

### Columns

| Column | What it shows |
| --- | --- |
| **Script** | The script's own name in its folder, such as `check`, a **Draft** pill (**Draft, never deployed** when nothing is deployed yet), and the description or "No description". |
| **Uses** | The connections the script uses and its tables (as "table name"), or "Nothing outside". |
| **Last run** | The state of the last run and when it was. From two failures in a row it adds "N in a row"; the streak counts each script's latest 20 finished runs. "Never run" when there is none. The cell links to the run. |
| **Source** | **Platform** for a script whose path starts with `core/`, **Console**, or **Repository**. |

A narrow window drops **Uses** first, then **Last run**.

### Folders

The list shows the scripts in the workspace's folders. A folder is a part of a path: the script `inventory/check` is in the folder `inventory`. Each folder is a row with its icon, its title, its path and the number of scripts in it. A folder without a title shows the last part of its path. A folder that holds no scripts is not in the list. The scripts that are in no folder come last.

The folders are open at first. Press a folder's row to close it or open it. With :kbd[Alt], a click also opens or closes the folders in it. With the keyboard, :kbd[→] opens a folder, and :kbd[←] closes it or goes to the folder above it. The list keeps the closed folders for this browser tab, so a reload keeps them closed. Over the list, **Your order** and **A–Z** set the order of the scripts in each folder. **A–Z** changes your view only. **Expand all** or **Collapse all** opens or closes every folder. A search shows the scripts that match in their folders, and it finds a script by the title of its folder too. A folder's **⋯** has **Open folder**, which opens the folder's page on [All resources](resources#a-folders-page), and **New script in** and the folder's title. In a dev workspace, with `resource:write`, it then has the actions on a folder: **Edit folder…**, **Move or rename…** and **Delete folder…**. See [A folder's actions](resources#a-folders-actions). A folder in the breadcrumb of a page opens this list at that folder (`?folder=`): the folders above it open, and its row is marked and scrolled to.

### The inspector

Choosing a row opens the inspector, titled with the path and headed **Script**. Its footer has three buttons:

| Button | What it does | Needs |
| --- | --- | --- |
| **Open editor** | Opens the [script editor](script-editor). | `resource:write` |
| **Run** | Opens the run dialog. See below. | `run:write` |
| **Offer to an agent…** | Opens the offer dialog. Not drawn for a script that is only a draft. | `binding:write` |

A button the person may not use is grayed out, and a notice in the body names the first permission that is missing. `run:write` and `binding:write` count when granted on this script alone. The body shows, from the top: a failure notice when the last run failed ("Failed N times in a row." or "Its last run failed.", then the error); the description or "No description."; **Timeout**, **Retries** and **Managed in** (**The console** or **The repository**); the connections, tables, secrets and variables it uses, each a link; and the links **Its page: runs, triggers, used by** and **Open the last run**.

The inspector has no **Remove**. A script is removed in its editor.

### The run dialog

**Run** opens "Run {path}", or "Run {path}, as deployed" when the script has a draft, because a run starts the deployed version, never the draft. A script that is only a draft shows "Not deployed yet. Deploy it to run it, or try the draft from its editor." in place of the button.

| Field | What it takes |
| --- | --- |
| The input | A form drawn from the script's input schema, with **Fields** and **JSON** beside it for the same input. A script with no schema takes JSON. |
| **Start** | **Now**, or **Later**. |
| **Starts at** | With **Later**: a date and time. It must not have passed ("Choose a time that has not passed.") and must be set ("Choose when it starts, or start it now."). |
| **Priority** | A whole number from -100 to 100. Empty is 0. Anything else is refused: "Priority is a whole number from -100 to 100." |

A run set for later is listed as waiting until its time. A higher priority goes first when runs wait for a worker. **Run** starts it and opens the run. See [Run a script now or later](../../../how-to/scripts/run-a-script).

A guest of an app, someone who is not signed in, cannot start a script. A guest the app's access lets start it is refused with "Sign in to start a script." and a request with no sign-in at all with "Sign in or send an API key."

### States of the list

| State | What you see |
| --- | --- |
| Empty, dev workspace | "No scripts yet", with "Write one here, or deploy them from the tenant's repository with `volvel deploy`." and **New script**. |
| Empty, production workspace | "No scripts yet", with "Scripts reach production when a dev workspace is promoted here, or with `volvel deploy` from the tenant's repository." |
| A filter finds none | "No script matches", with "Show every script instead." |
| Not allowed | A notice names `resource:write` and says what it is for ("this workspace's scripts"). |
| Not loaded | The error state, with a retry. |

## A script's page

The page is at `scripts/{path}`. Its header shows the path, then "Last run" with the state and when (a link to the run) or "Not run yet", then the description and the documentation pages attached to the script. Its buttons:

| Button | What it does | Needs |
| --- | --- | --- |
| **Run** | The run dialog above. Grayed out, with the reason, without `run:write`. | `run:write` |
| **Open the code** | Opens the editor. | |

The command palette adds **Open the code** and **See its runs** for the script.

### Runs

The latest 20 runs of the script, tests and real ones together: **State**, **Started** (a test run says "· test") and **Took**. A row opens the run. With none: "No runs yet".

### Triggers

What starts the script on its own.

| Control | What it does |
| --- | --- |
| **Add a schedule** | Opens a sheet that makes a schedule for this script. Dev workspaces only. Needs `resource:write`. |
| A row | **Trigger**, **Kind** and **State**, with a schedule's cron line and time zone. Opens the trigger. |
| **Run it now** | On a schedule that is neither paused nor held: runs it once now. |
| **Pause…**, **Resume** | Pause or resume the trigger. A pause by the workspace or the instance is said on the row. |

In a production workspace the tab says "Triggers change in a dev workspace and reach production by promotion." and has no **Add a schedule**. With none, the tab says "Nothing starts it on its own" and "It runs when started by hand." See [Triggers](../operate/triggers).

### Used by

The flows, schedules and other resources that name the script, one line each: the kind, the path, how it uses the script, and "in a draft" when only a draft does. With none: "Nothing uses it, deployed or in a draft."

### Settings

::screenshot{name=console/script-settings-tab alt="A script's page on its Settings tab: a notice that the script has a draft, then the sections What it does, Input, What it can reach, How it runs, If it fails and In flows, each a sentence with a pencil beside it."}

The settings the script runs with, in six sections: **What it does**, **Input**, **What it can reach**, **How it runs**, **If it fails** and **In flows**. Each section reads as a sentence, such as "Gives up after 90 s, then tried again 2 times, 0 s apart". Its pencil opens it in place, and **Done** closes it. They are the same sections as the **Settings** tab of the [script editor](script-editor). Every field is in [Script settings](script-settings).

When the script has a draft, the tab shows the draft's settings and says so, with **Open the draft**. A script that is only a draft says "This script is only a draft and is not deployed yet. These are the draft's settings."

A change is saved to the draft a moment after you make it. The tab then says "Saved to the draft. It runs this way once it is deployed." Nothing that runs changes until the draft is deployed.

The sections are read only in a production workspace ("Settings change in a dev workspace and reach production by promotion."), for a script the repository holds ("The repository holds this script: change its settings there."), and without `resource:write`, with the reason. A script the repository holds has its settings in `defineScript`: see [Scripts in code](../../../../develop/reference/scripts/define-script).

### Source

The code, read only. With no run chosen it is the code as deployed now. `?run=` shows the code as that run ran it, at that version, with the failing line selected; the run page's version link opens it this way. **Open the code to change it** leads to the editor. A version that carries no source says "This version does not carry its source. A repository build that includes it shows it here." Reading the source needs `bundle:read`.

## Permissions

| Action | Needs |
| --- | --- |
| See the list | `script:read` |
| Open the editor, save a draft, change settings | `resource:write`, and for code `code:write` |
| Run a script | `run:write`, in the workspace or on the script |
| Offer a script to an agent | `binding:write`, in the workspace or on the script |
| Add a schedule | `resource:write` |
| Read the source | `bundle:read` |

See the [permissions reference](../../../../administer/reference/permissions). A workspace admin holds all of these.

## Related

- [The script editor](script-editor)
- [Script settings](script-settings)
- [Test a script before you deploy it](../../../how-to/scripts/test-a-script)
- [Run a script now or later](../../../how-to/scripts/run-a-script)
- [Offer a script to an agent](../../../how-to/scripts/offer-a-script)
- [How scripts run](../../../../develop/explanation/scripts/how-scripts-run)
- [The script kind](../../../../develop/reference/kinds/script)
