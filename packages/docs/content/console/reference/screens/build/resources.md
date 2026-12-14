---
title: All resources
topic: build-resources
description: "Every control, state and permission of All resources: the workspace's folders and what is in each, a folder's page, and the actions on a folder."
since: "0.13.0"
moved_from:
  - build/resources
---

All resources shows the workspace's folders and what is in each. A folder is a part of a path: the flow `inventory/reorder` is in the folder `inventory`. There is one tree of folders for the workspace, across kinds. A folder is there while something is in it. All resources is in the **Build** area. F1 (**Help for this page**) opens the help topic `build-resources`.

## Addresses

| Address | What it shows |
| --- | --- |
| `resources` | The top of the workspace: its folders, then the resources that are in no folder. |
| `resources/f/{folder}` | One folder, such as `resources/f/inventory` or `resources/f/handbook/front-desk`. |
| `resources/new/{kind}` and `resources/edit/{kind}/{path}` | [The resource editor](resource-editor). |

The search is in the address as `?q=`, and the kind filter as `?kind=`, so a reload, Back or a shared link keeps them. If a folder was moved, its old address opens the folder at its new path while the old paths of what moved answer, for 90 days.

## A folder's page

The page shows the folder's heading, then its sub-folders, then its items.

::screenshot{name=console/folder-page alt="The page of the folder Inventory: its icon and title, its path inventory, Its folder.yaml is kept in the repository, its counts by kind, its description, then its items in one group for each kind, the six scripts among them."}

The heading has the folder's icon and its title. Without a title, the folder is called by the last part of its path. Under the title are its path in a monospaced font, where its `folder.yaml` is kept ("Its folder.yaml is kept in the repository", "in the console", or "It has no folder.yaml"), and how many resources it holds by kind, such as "1 flow, 6 scripts, 1 event". Its description is under them. A folder that is a pipeline says **Folder · pipeline**.

**Folders** lists its sub-folders, each with its icon, its title, its path, its description and how many resources it holds by kind. Press a sub-folder to open its page.

Its items come in one group for each kind, with the kind's name and count. The groups come in the order of the navigation: **Build**, then **Operate**, then **Data**, then **Configure**. Inside a group, the items follow the folder's `order`, then their titles. Each item shows its title, its path, where it is defined, its version and when it changed. Its title opens its page.

At the top of the workspace, the folders come first, then the resources that are in no folder. The breadcrumb names the folder by its title.

On a folder's page, the command palette (:kbd[Ctrl] :kbd[K]) offers **Pin to the palette**, which keeps the folder at the top of the palette. In a dev workspace, it also offers **New folder here**.

## Controls

| Control | What it does |
| --- | --- |
| **Find a resource**, or **Find in** and the folder's title (its box says "Find by title, path or kind") | Keeps the folders under this one, at any depth, whose title or path matches what you type. It also keeps the resources under this folder whose title, path, kind or folder title matches. A word matches as typed or spelled nearly so. "*N* of *M*" says how many show. If nothing matches, the page says "No resources match “*text*”" with **Clear**. |
| **Kind** chips | **All**, and one chip for each kind in the folder or under it, with its count. A chip keeps the groups of that kind, and the sub-folders that hold it. |
| **New** | A menu. **Folder** makes a folder in this one. The kinds that the console makes follow: **Flow**, **Script**, **Page**, **Connection**, **Connection group**, **Variable**, **Event**, **Schedule**, **Trigger** and **Data source**. A new resource, or a new page of documentation, starts in the open folder. Shown in a dev workspace, with `resource:write`. |
| **⋯** of a folder | The folder's actions. See [A folder's actions](#a-folders-actions). The page has one for its own folder, and each sub-folder has one. |
| **Rename** on an item | Gives the resource a new path, as a draft. See [the resource editor](resource-editor). Shown in a dev workspace. |

## A folder's actions

The **⋯** of a folder is the same on this page, in the folder tree of each kind's screen, such as **Flows** or **Scripts**, and in **Saved queries** on **Queries**. On a kind's screen, it starts with **Open folder**, which opens the folder's page here, and the kind's **New … here**, such as **New flow here**. In a dev workspace, with `resource:write`, it has these actions, in this order:

| Action | What it does |
| --- | --- |
| **Edit details…** | Changes the folder's **Title**, **Description**, **Icon** (**Select icon…**) and **Order**. To change the order, drag a name, or press :kbd[Alt] and :kbd[↑] or :kbd[↓] on it. **Save** saves a draft of the folder's `folder.yaml`. |
| **Edit icon…** | Opens a grid of the icons, each with its name, a search by name, and **No icon**. **Save** saves a draft of the folder's `folder.yaml`. The console shows the icon in the folder tree and on its folder page. |
| **Move…** and **Rename…** | Move the folder, with everything in it, to a new place or name, in one batch of drafts. **Move…** asks for **Put it in**, a folder or "The top of the workspace", and **Name**. **Rename…** asks for the **Name**. The dialog says the "New path:", then lists what moves, what is beside the folder and keeps its path, and what outside the folder names a moved path and is changed too. When the repository's code defines a resource in the folder, **Change the repository's code** says the `path:` and `key:` to write. **Move** and the number of resources saves the drafts: "Moved *N* resources from *old* to *new* in drafts. Deploy the drafts to make the move.", with **Open Deploy**. Not shown for a folder with nothing in it. See [Folders](../../../../start/explanation/folders#moving-a-folder). |
| **Open pipeline**, **Pause** or **Resume** | For a folder that is a pipeline. **Pause** and **Resume** need `trigger:write`. |
| **Remove title and description** | Deletes the folder's `folder.yaml` when you deploy. The folder is then called by its name, with no description, icon or order. What is in it stays. Shown when the folder has a file. |
| **Delete folder and everything in it…** | Lists every resource in the folder, at any depth, by kind. A resource that the repository's code defines stays, and the dialog names it: delete it in the repository. Type the folder's path, then **Delete** and the number of resources saves one batch of drafts that delete them. A batch has at most 500 drafts. |

Nothing changes until you deploy the drafts. On [the Deploy screen](../operate/releases), a folder that the drafts move is one group, **Moved folder**, and a folder that the drafts delete is one group, **Deleted folder**, with its resources under it. Its **Delete** button with the number of drafts deletes all the drafts of the group. Each resource then stays as it is deployed.

## New folder

**New folder** asks for a **Name**, the last part of its path, and an optional **Title**. **Create folder** saves a draft of the folder's `folder.yaml`. The folder shows at once, marked "Draft, never deployed", with "Empty. Add something to it before you deploy it." A deploy refuses a `folder.yaml` in a folder with nothing in it.

## States

| State | What the page shows |
| --- | --- |
| Loading | Gray lines where the folder's contents go. |
| A failure | "Could not load the folder *path*", what failed, and **Try again**. |
| A folder that is not there | "There is no folder *path*", with **Open All resources**. A person also sees this for a folder that holds nothing they can read. |
| An empty draft folder | "Nothing is in this folder", with "Empty. Add something to it before you deploy it." |
| No resources in the workspace | "No resources yet". |
| A draft | A folder or a resource that a draft makes is marked "Draft, never deployed". One that a draft changes is marked "Draft". One that a draft deletes is marked "Removing", with its title crossed out. A sub-folder or a resource that a draft moves out of the folder is marked "Moving to" and its new path, and its title opens it there. These are the words of the Deploy screen. A sub-folder that the drafts take away has no actions. |

In a production workspace the page shows what is deployed. **New** and the folder actions are not shown.

## Related

- [Folders](../../../../start/explanation/folders): what a folder is, its title and its file, and what a move does.
- [Organize a workspace in folders](../../../../develop/how-to/folders/organize-a-workspace): make a folder and put resources in it.
- [Move a folder that holds scripts from TypeScript](../../../../develop/how-to/folders/move-a-folder-with-code): move it in the console, then change the code.
- [The resource editor](resource-editor)
