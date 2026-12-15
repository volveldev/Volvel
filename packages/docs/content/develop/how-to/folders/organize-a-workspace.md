---
title: Organize a workspace in folders
description: Make a folder, give it a title, a description, an icon and an order, put resources in it, and deploy it, in the console or in the repository.
subjects: [workspaces, repository]
since: "0.13"
---

## Organize a workspace in folders

By the end, Fernhill's sandbox has a folder `money`, with the title Money, a sentence, an icon, and the folder `payments` in it. Every screen that lists resources shows Money with what it holds.

A folder is a part of a path, and it holds resources of every kind. See [Folders](../../../start/explanation/folders). You can do each step in the console or in the repository. Each tab below gives both ways. A folder's file, `folder.yaml`, is a resource like any other. The console saves it as a draft. The repository keeps it as a file.

## Before you start

- A dev workspace. This page uses Fernhill's `sandbox`. See [Set up the Fernhill example](../../../start/how-to/example/set-up-the-fernhill-example).
- In the console, `resource:write` on the whole workspace to make and move folders, and `deployment:write` to deploy. The built-in role Workspace admin holds both.
- In the repository, a clone with `volvel login` done, and `bundle:write` and `deployment:write` to deploy.

## Make the folder and describe it

:::tabs
::::tab{label=Console}
:::steps
1. Open **Build**, then **All resources**. This is the top of the workspace.
2. Press **New**, then **Folder**. In **Name**, write `money`. In **Title**, write `Money`.
3. Press **Create folder**. The console says "Created the folder money as a draft. Empty. Add something to it before you deploy it." The folder shows at once, marked "Draft, never deployed".
4. Open **Money**. Press **⋯** beside **New**, then **Edit folder…**. A panel opens at the side of the screen.
5. In **Description**, write `Money that comes in: the payments PayFern says went through.`. Press **Select icon…**, search for `credit`, select **credit-card**, and press **Save**.
6. Press **Save** at the foot of the panel. The console says "Saved the changes to money as a draft."
:::
::::
::::tab{label=Repository}
:::steps
1. Make the folder `platform/money/`.
2. Make its file, `platform/money/folder.yaml`:

   ```yaml title=platform/money/folder.yaml
   title: Money
   schemaVersion: 1
   body:
     description: "Money that comes in: the payments PayFern says went through."
     icon: credit-card
     order:
       - payments
   ```

   The fields are on [the folder kind](../../reference/kinds/folder). Do not build yet: a `folder.yaml` in a folder with nothing in it is refused. The next step puts something in it.
:::
::::
:::

## Put resources in the folder

A resource is in the folder when its path starts with the folder's path. You can make a new resource there, or move a folder that you have into it.

:::tabs
::::tab{label=Console}
:::steps
1. To make a new resource in the folder, open the folder's page and press **New**. Select a kind, such as **Flow** or **Script**. Its path starts with `money/`. Each kind's screen has the same choice on a folder's **⋯**, such as **New flow in Money**.
2. To move a folder into it, go back to **All resources**. Press the **⋯** of **Payments**, then **Move or rename…**.
3. In **Put it in**, select **Money (money)**. In **Name**, write `payments`. The dialog says "New path: money/payments" and "2 resources move: 1 folder and 1 trigger."
4. Press **Move 2 resources**. The console says "Moved 2 resources from payments to money/payments in drafts. Deploy the drafts to make the move."

   If a resource names a moved path, the move writes the new path in it, in the folder or outside it. For example, the flow `registrations/new-client` names the event `registrations/received` in its `tell` step. A move of `registrations` writes the new path of the event there. The dialog lists each resource outside the folder that it changes.
:::
::::
::::tab{label=Repository}
:::steps
1. To make a new resource in the folder, write its file under `platform/money/`, or give it a path that starts with `money/` in TypeScript.
2. To move a folder into it, move its files:

   ```bash
   git mv platform/payments platform/money/payments
   ```
3. In each moved resource's file, write `key:` with the path it had. The deploy then matches it to the resource there, which keeps its history:

   ```diff-yaml title=platform/money/payments/payfern.trigger.yaml
   +key: payments/payfern
    schemaVersion: 1
    body:
      type: webhook
   ```

   A folder's own `folder.yaml` needs no key.
4. If another resource names a moved path, change it to the new path. `volvel build` names each one that it cannot find. For a move of `registrations`, it says `/body/nodes/tell/with/events/0 refers to "registrations/received", which is not an event in this repository.` A resource that the code defines gets `path:` and `key:` together, as in [Move a folder that holds scripts from TypeScript](move-a-folder-with-code).
5. Build. The list has the folder's files and the moved resource at their new paths:

   ```text
   folder     money/folder
   folder     money/payments/folder
   trigger    money/payments/payfern
   ```
:::
::::
:::

On a kind's screen, such as **Flows**, a folder's **⋯** has **Open folder**, the kind's **New … in** and the folder's title, and the same actions on a folder as its page.

::screenshot{name=console/folder-tree alt="The Flows screen in the workspace's folders, with the ⋯ of the folder Inventory open: Open folder, New flow in Inventory, Edit folder…, Move or rename… and Delete folder…."}

## Set the order

A folder shows its sub-folders and items by title, unless its `order` lists them.

:::tabs
::::tab{label=Console}
:::steps
1. Open the folder's page. Press **⋯**, then **Edit folder…**.
2. Under **Order**, select **All**, or the tab of one kind, such as **Scripts**. A kind's tab orders only that kind. The other names keep their places.
3. Drag a name, or press :kbd[Alt] and :kbd[↑] or :kbd[↓] on it. **Sort A–Z** sorts the tab by name. What the order leaves out comes after it, by title.
4. Press **Save**.
:::
::::
::::tab{label=Repository}
List the names in `order` in the folder's `folder.yaml`. A sub-folder goes by its name, and anything else by the last part of its path.
::::
:::

## Deploy

:::tabs
::::tab{label=Console}
:::steps
1. Open **Deploy**. The move is one group, **Moved folder** `payments` to `money/payments`. The new folder's file is under **Folders**.
2. Press **Deploy** and the number of changes, such as **Deploy 3 changes**.
:::
::::
::::tab{label=Repository}
```bash
volvel deploy --tenant fernhill --workspace sandbox
```
::::
:::

## The result

**All resources** lists **Money** at the top of the workspace, with its icon and its sentence. Its page shows "money", "Its folder.yaml is kept in the console" (or "in the repository"), "1 trigger", and **Payments** under **Folders**. **Triggers** shows the trigger `money/payments/payfern` in **Money**, then **Payments**. The trigger kept its key, `payments/payfern`, and its old path answers for 90 days.

## If it does not work

- **`money has a folder.yaml and nothing in it. Add something to the folder, or remove the file.`** The deploy found the folder's file and nothing in the folder. Put a resource in the folder, then deploy again. In the console, the empty folder says "Empty. Add something to it before you deploy it."
- **`There is a folder file at money already.`** A folder of that name is there, as a draft or deployed. Open it, or give the new folder another name.
- **The Name field says "Use lowercase letters, digits, - and _, with / between parts."** A folder's name is in lowercase letters, digits, `-` and `_`. A title can have any words.
- **The move dialog says what is in the way.** Three things stop a move: something at the new path, a draft at the new path, and a draft that deletes something in the folder. The dialog names each one, and what to do. See [Move a folder that holds scripts from TypeScript](move-a-folder-with-code#if-it-does-not-work).
- **`This deploy would delete something that holds history or data, and create something of the same kind.`** A moved file has no `key:`, so the deploy reads the move as a delete and a create. It refuses this for a resource with runs, rows or access given by hand, such as a flow or a table. Write `key:` with the old path in the moved file.
