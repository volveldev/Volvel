---
title: App Builder
topic: build-screens
description: "Every control, state and permission of the App Builder list: the apps made in the console, how to make, rename, discard the edits of and remove one, and what each state means."
subjects: [app-builder, apps]
moved_from:
  - build/app-builder
---

The **App Builder** screen lists the apps that are made in the console in one workspace. An app made here is two resources that go together: an **interface**, which holds its pages, and an **app**, which serves that interface at an address. The list shows them as one row. Opening a row opens [the workbench](app-builder-editor), where the pages are built.

A change made in the workbench is saved as a draft that the workspace's builders share. People who use the app see it only when it is published. [How an app is made](../../../explanation/app-builder/how-an-app-is-made) explains the draft, the publish and the two resources. The **Apps** screen, under **Build**, is the other list: it shows every app a workspace serves, whoever made it, and who may open it. See [Apps](published-apps).

The screen is reached from **Build**, then **App Builder**. F1 (**Help for this page**) opens the help topic `build-screens`. The workbench and the preview have a help topic of their own, `build-screens-editor`.

::screenshot{name=console/app-builder-list alt="The App Builder list: a Create app button and a table of apps with their pages, state and address."}

## The list

The screen has a description line, a **Create app** button and a table named **Apps**. In a production workspace the screen has a notice instead of the button: "Apps are built in a dev workspace and promoted. Here they can be opened." There the rows have no actions, and the name of an app is plain text, not a link to the workbench.

| Column | What it shows |
| --- | --- |
| **App** | The app's own name in its folder, such as `operations`, as a link to the workbench, with its whole path as the tooltip. Its title is under it. A **Draft** mark follows the name when the app has edits that are not published, or is not published at all. The tooltip of the mark says which, and when the draft was last saved. **Removing** follows it when a draft removes the app. The link is not drawn in a production workspace. |
| **Pages** | How many pages the app has, then the tables its widgets read: "1 page · reads appointments" for one table, "4 pages · 4 tables" for more, with the tables in the tooltip. |
| **State** | The version that is published, such as `v1`, or **Not published**. |
| **Address** | The address the app is served at, short: its host, `apps`, "…" and the app's own part, such as `fly.volvel.dev/apps/…/my-account`. It is a link that opens in a new tab, and the whole address is its tooltip. Before it is published it reads "Once it is published". An interface with no app that serves it reads "No app serves it". |
| (no heading) | The row's actions. See below. |

### Row actions

In a dev workspace, a row's actions show when you point at the row or move the focus to it. On a touch screen they show all the time. They are **Open**, which opens the workbench, **Rename**, and a **⋯** menu. Pressing the row opens the workbench too.

The **⋯** has **Delete draft**, in red, for an app with edits that are not published: it deletes the edits and keeps the published app. It then has **Delete** for an app that is published, **Delete draft** for one that never was, or **Keep this app** for one that a draft removes. For an app the repository manages, **Rename** is off, and its tooltip says to change the path or the title in the code. **Delete** is off in the menu, with "Managed in the repository: the app is removed there."

The actions are not Tab stops. Move to a row with the arrow keys, then to its actions with :kbd[End] or :kbd[→]. :kbd[→] and :kbd[←] move from one action to the next. :kbd[Shift+F10] opens the **⋯**.

### Folders

The list shows the apps in the workspace's folders. A folder is a part of a path: the app `screens/front-desk` is in the folder `screens`. Each folder is a row with its icon, its title, its path and the number of apps in it. A folder without a title shows the last part of its path. A folder that holds no apps is not in the list. The apps that are in no folder come last.

The folders are open at first. Press a folder's row to close it or open it. With :kbd[Alt], a click also opens or closes the folders in it. With the keyboard, :kbd[→] opens a folder, and :kbd[←] closes it or goes to the folder above it. The list keeps the closed folders for this browser tab, so a reload keeps them closed. Over the list, **Your order** and **A–Z** set the order of the apps in each folder. **A–Z** changes your view only. **Expand all** or **Collapse all** opens or closes every folder. A search shows the apps that match in their folders, and it finds an app by the title of its folder too. A folder's **⋯** has **Open folder**, which opens the folder's page on [All resources](resources#a-folders-page). In a dev workspace, with `resource:write`, it then has the actions on a folder: **Edit folder…**, **Move or rename…** and **Delete folder…**. See [A folder's actions](resources#a-folders-actions). A folder in the breadcrumb of a page opens this list at that folder (`?folder=`): the folders above it open, and its row is marked and scrolled to.

### States of an app

| State | What it means |
| --- | --- |
| `v1` in **State** | The app is deployed in this workspace, at this version. Its tooltip reads "Published: deployed here". |
| **Not published** in **State** | The app is not deployed here yet. |
| **Draft** beside the name | The app has a draft. Its tooltip says "Edits not published" for an app that is deployed, or "Not published yet", and when the draft was last saved. |
| **Removing** beside the name | A draft that removes the app is waiting to be deployed. |

## Make an app

**Create app** opens a dialog of the same name. It says: "It starts with one empty page. Other builders of this workspace see the draft; people who use the app see nothing until you publish it." The button needs `resource:write` or `interface:write` in the workspace. Without it the button is disabled, its tooltip says what is needed, and a line under the description says you can see the apps and not change them. It is not drawn in a production workspace.

| Field | What it takes |
| --- | --- |
| **Name** | The app's title, required, 100 characters at most. A counter shows "n of 100". The field lets you type past 100; it then says "Use at most 100 characters. This is N.", and **Create app** is refused with the manifest's own message. |
| **Address** | Required. It is filled in from the name: lower-case letters, digits and dashes, 40 characters at most. Typing in it changes it, and the name no longer fills it in. The hint reads "The app's address ends with this. Lower-case letters, digits and dashes." |

**Create app** is off while the address is empty. It saves two drafts, an interface at `screens/<address>` with one empty page named after the app, and an app at `<address>` that serves it, then opens the workbench on the new interface. The address does not change when the app is renamed later.

If the address is already used by another resource or draft, the **Address** field says "Something already exists at this path. Choose another, or open that one." and nothing is made. If the app cannot be made after the interface was, the interface's draft is removed again. Any other refusal is shown in the dialog.

## Rename

**Rename** opens "Rename" and the app's name. It says: "Only its name changes. Its address does not, so links to it keep working. Nothing changes for people until you publish." The field takes the same 100 characters as **Name** above, and under it the dialog says "The address stays" and the app's path.

**Save as a draft** is off until the name differs and is not empty. It changes the title of the interface and of the app that serves it, in one step, and shows "A draft renames X to Y." with the action **Review and deploy**, which opens the **Deploy** screen. **Rename** is disabled for an app managed in the repository, with the tooltip "It is defined in the repository's code. Change its path or title there, and give it key: "…"." (the path or key of the app follows). Renaming does not change the address, and it does not change a page's title.

## Remove, Discard draft and Keep this app

The items of a row's **⋯** depend on where the app stands. Each one asks first and says what it will do.

| The row | The item | What it does |
| --- | --- | --- |
| Deployed, with edits not published | **Delete draft**, above **Delete** | Asks "Delete this draft?": "The app goes back to its deployed version. One that was never deployed is not created. A copy of the draft stays in its history." Press **Delete draft**. The edits are thrown away and the deployed app is untouched. |
| Deployed | **Delete** | Asks "Delete this app?": "This saves a draft that deletes it. Nothing changes until that draft is deployed. The app's address stops serving it once that is deployed." If the app also has edits not published the text goes on: "The edits not published are replaced by the removal; to delete only them, use Delete draft." Press **Delete**. The interface and its app are drafted for removal together, and the row shows **Removing**. |
| Never published | **Delete draft** | Asks the same question as above. Because nothing was ever deployed, the app is gone from the list. |
| **Removing** | **Keep this app** | Asks "Keep this app?": "This throws away the draft that removes it. The app stays as it was last deployed." Press **Keep this app**. The draft that removed the app is deleted, and so is any draft of its edits that the removal had replaced: the row goes back to the published version with no **Draft** mark. |
| Managed in the repository | **Delete**, off, with "Managed in the repository: the app is removed there." | Nothing: the console does not remove an app the repository manages. |

A removal is a draft like any other. The app is served until the draft is deployed from the **Deploy** screen, and it can be taken back with **Keep this app** until then.

## States of the screen

| State | What you see |
| --- | --- |
| Empty | "No apps made here yet", with the text "Make one over a table of this workspace. Tables are under Data." and **Create app**. A production workspace with no apps shows the same text without the button. |
| Not loaded | The list's error state, with a retry. |
| Read only | A line says "You can see this workspace's apps, not change it. It needs resource:write, or interface:write alone." and whom to ask. **Create app** and the actions of the rows are disabled. |
| Production | The notice "Apps are built in a dev workspace and promoted. Here they can be opened." No buttons that change an app. |

## Permissions

| Action | Needs |
| --- | --- |
| See the list | `resource:read` in the workspace, or `interface:read` alone. |
| **Create app**, **Rename**, **Delete**, **Delete draft**, **Keep this app** | `resource:write` in the workspace, or `interface:write` alone. Without it, the screen disables them. |
| Open the workbench | The list's permission to read. To change anything there you need the write permission above, in a dev workspace. See [the workbench](app-builder-editor). |

The built-in role App maintainer holds `interface:*`, `workspace:read`, `table:read`, `data:read`, `data:write`, `app:read`, `dashboard:read` and `dashboard:write`. It has `interface:write` and not `resource:write`, so it makes, publishes and removes these apps, and nothing else of the workspace. See the [permissions reference](../../../../administer/reference/permissions).

## Related

- [The workbench](app-builder-editor): the screen an app opens in.
- [Make an app](../../../how-to/app-builder/make-an-app): the steps, from a table to a first page.
- [Apps](published-apps): where each app is served and who may open it.
- [How an app is made](../../../explanation/app-builder/how-an-app-is-made).
