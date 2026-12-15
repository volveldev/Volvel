---
title: Variables
topic: configure-variables
description: "Every control, state and permission of the Variables screen and of a variable's page: the value each workspace gives a variable, and the default from the code."
subjects: [variables]
moved_from:
  - configure/variables
---

A variable is a named setting a script or a trigger source reads at run time. Its name, what it is for and an optional default are declared in a `<path>.variable.yaml` file, or in code with `defineVariable`. Its value is set per workspace, here. A workspace that sets none uses the default. A variable is text: the console and the API hold only strings, up to 65,536 characters.

A variable is not secret. Anyone with `variable:read` sees its value, and the audit log keeps the value each time it is set (`variable.set`). Put a key or a password in a [secret](secrets).

A flow does not read a variable. A flow step that runs a script gives it what the step lists, and the script reads the variable itself. See [Connections in scripts](../../../../develop/reference/configure/connections-in-scripts).

The screen is reached from **Configure**, then **Variables**. F1 (**Help for this page**) opens the help topic `configure-variables`.

::screenshot{name=console/configure-variables alt="The Variables screen: a table of variables with what reads each, what it is for, and its value here, which is a set value, Empty, or the default followed by the word default."}

## The list

The list fills the work area, as [Scripts](../build/scripts) does. Above it are a **Set variable** button, a search box and the chips **All**, **Set here** and **Uses default**, each with its count. **Set here** keeps the variables with a value in this workspace, and **Uses default** keeps those without one. The choice is in the address (`show`). The ⓘ beside the title has the description "Settings a script reads at run time. Each workspace can set its own value. Without one, the default from the repository applies." The list is a table.

| Column | What it shows |
| --- | --- |
| **Variable** | The path, as a link to the variable's page. A variable that is a draft and never deployed links to its editor and has **Draft, never deployed**. **Draft** and **Removing** mark a change that waits for a deploy. **Arrives with the next promotion** marks one a linked dev workspace declares and this workspace does not have yet: it has no page. |
| **Read by** | Up to three scripts and trigger sources that read it, then "and N more". "Nothing deployed uses it", "Could not be read" or "Reading…" when there is nothing to say. |
| **For** | What it is for, from its description. |
| **Value here** | The value set in this workspace; **Empty** for a set value of no characters; the default and the word "default" after it when no value is set here; "Not set" when there is no value and no default. A value of several lines shows its first line and "…". The whole value is the tooltip, and the **Set** sheet shows it. |

### Controls

| Control | What it does |
| --- | --- |
| **Set variable** | Opens a dialog with **Variable**, a list of the variables here (and of those a promotion brings), each with its description as a hint, and **Value**, optional: "Leave it empty to give the variable an empty value." The message afterward is "Set X in this workspace." or "Set X to an empty value in this workspace." |
| **Set** or **Change** (row) | Stays in view on each row. It opens a sheet titled **Set X** or **Change X**. Its description is the variable's. **Value** is a field of several lines that starts with the value held now. Its hint is "The default is X. It applies when no value is set here." or "No default is declared, so a script reading it without a value here gets nothing." **Cancel** and **Save**. The message afterward is "X is set in this workspace." |
| **Open** (row) | Opens the variable's page, or the editor of one that is a draft and never deployed. It shows when you point at the row or move the focus to it. A variable that arrives with the next promotion has none. |
| **Use default** (row, in the **⋯**) | Asks "Clear the value of X in this workspace?" and removes the value. The default applies again. Shown for a variable that has a value here. The **⋯** shows when you point at the row or move the focus to it. |

A variable that is a draft and never deployed, or is being removed, has no **Set** or **Change**. The actions of a row are not Tab stops: move to a row with the arrow keys, then along its actions with :kbd[→] and :kbd[←].

Select a row to open its inspector beside the list (`?item=`). On a phone, it opens as a sheet. The inspector is headed **Variable** and titled with the variable's path. It shows the description, **Value here**, **Default** and **Read by**. Its button, **Open variable**, opens the variable's page. For a variable that is a draft and never deployed, the button is **Open editor**. For one that arrives with the next promotion, it is **Set** or **Change**, which opens the sheet.

The address `?setup=<path>` opens **Set variable** with that variable chosen. A refused deploy or promotion links here that way.

An empty value is a value. A script that reads a variable set to nothing gets an empty text, not the default. A script that reads a variable with no value here and no default fails: the instance answers 404, "The variable X was not found."

### Folders

The list shows the variables in the workspace's folders. A folder is a part of a path: the variable `inventory/reorder-level` is in the folder `inventory`. Each folder is a row with its icon, its title, its path and the number of variables in it. A folder without a title shows the last part of its path. A folder that holds no variables is not in the list. The variables that are in no folder come last.

The folders are open at first. Press a folder's row to close it or open it. With :kbd[Alt], a click also opens or closes the folders in it. With the keyboard, :kbd[→] opens a folder, and :kbd[←] closes it or goes to the folder above it. The list keeps the closed folders for this browser tab, so a reload keeps them closed. Over the list, **Your order** and **A–Z** set the order of the variables in each folder. **A–Z** changes your view only. **Expand all** or **Collapse all** opens or closes every folder. A search shows the variables that match in their folders, and it finds a variable by the title of its folder too. A folder's **⋯** has **Open folder**, which opens the folder's page on [All resources](../build/resources#a-folders-page), and **New variable in** and the folder's title, in a dev workspace. In a dev workspace, with `resource:write`, it then has the actions on a folder: **Edit folder…**, **Move or rename…** and **Delete folder…**. See [A folder's actions](../build/resources#a-folders-actions). A folder in the breadcrumb of a page opens this list at that folder (`?folder=`): the folders above it open, and its row is marked and scrolled to.

### States of the list

| State | What you see |
| --- | --- |
| Empty | "No variables yet". |
| Loading | A loading line. |
| Not loaded | The reason in a notice, with **Try again**. |
| Read only | "You can see this workspace's variables, not change it. It needs `variable:write`." and whom to ask. **Set variable** is off with the tooltip "It needs variable:write." followed by whom to ask, and so are the buttons of the rows. |

## A variable's page

The page opens from the path in the list. Its title is the path.

| Control | What it does |
| --- | --- |
| **Change value** or **Set value** | Opens the same sheet as the row. **Change value** when a value is set here. Not shown without `variable:write`. |

The meta shows **What it is for**, **Value here** (the value; **Empty**; "The default: X"; or **Not set**), **Default** (when the code declares one) and **Last set** (when a value was last set). One tab, **Used by**, lists everything that reads the variable, each with "reads it". A path with no variable shows a page that says so, with "Go to the variables".

## Where a variable comes from

The console does not make a variable. It is declared by a `.variable.yaml` file or `defineVariable` in the repository, or as a draft in the console's resource editor; the link on a **Draft, never deployed** variable opens that. The default and the description come from the declaration.

## Permissions

| Action | Needs |
| --- | --- |
| See the list and a variable's page, with its value | `variable:read` |
| **Set variable**, **Set**, **Change**, **Use default**, **Change value** | `variable:write` |

A Developer and a Workspace admin have `variable:write`. A Viewer has `variable:read`. See [Who can change what in Configure](../../../../administer/reference/configure/who-can-change-what).

## Related

- [Connections](connections), [Secrets](secrets).
- [Connections in scripts](../../../../develop/reference/configure/connections-in-scripts) for `uses` and `ctx.variable`.
- [How a connection gets set up](../../../explanation/configure/how-a-connection-gets-set-up): why a deploy to production asks for what is missing.
