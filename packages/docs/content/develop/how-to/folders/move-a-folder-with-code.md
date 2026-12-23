---
title: Move a folder that holds scripts from TypeScript
description: Move or rename a folder in the console when the repository's TypeScript defines some of what is in it, deploy the move, then write the new paths and keys in the code with what volvel pull lists.
subjects: [repository, workspaces]
since: "0.13"
---

## Move a folder that holds scripts from TypeScript

By the end, Fernhill's folder `inventory` is the folder `stock`. Everything in it moved in one deploy, and each resource kept its key and its history. The six scripts that `src/scripts.ts` defines are still the repository's, and the code says their new paths.

The console moves the folder, and it cannot change your code. So the move has two halves. The console moves the resources. Then you change the lines of code that say the old paths. What a move does is in [Folders](../../../start/explanation/folders#moving-a-folder).

## Before you start

- A dev workspace and a clone of its repository. This page uses Fernhill's `sandbox` and `examples/fernhill`. See [Set up the Fernhill example](../../../start/how-to/example/set-up-the-fernhill-example).
- To move the folder, `resource:write` on the whole workspace. To deploy the drafts, `deployment:write`. The built-in role Workspace admin holds both, and Maya Brooks, Fernhill's tenant admin, has them.
- For the repository, `volvel login` to the instance, and `bundle:write` and `deployment:write` to deploy.
- No draft that deletes something in the folder, and no draft at a path the move needs. Either one stops the move.

## Move the folder in the console

:::steps
1. Open **Build**, then **All resources**, then **Inventory**. Its heading says "Its folder.yaml is kept in the repository", and its **Scripts** group lists six scripts, each **Code** under **Defined in**.
2. Press **⋯** beside **New**, then **Move or rename…**. To put the folder inside another one, also select the folder in **Put it in**.
3. In **Name**, write `stock`. Under it, the dialog says "New path: stock", then lists what the move does:

   - "11 resources move: 6 scripts, 1 event, 1 flow, 1 folder, 1 schedule and 1 variable", each with its new path. A script that the code defines says "defined in the repository".
   - "The table inventory is beside this folder, not in it. It keeps its path."
   - "4 resources outside the folder name what moves. Each is saved as a draft with the new path", with the field of each that changes, such as the resource of the binding `access/agent-reorder`.
   - **Change the repository's code**: for each script, what to write, such as `path: "stock/check", key: "inventory/check"`. Then the lines of code that say an old path, such as `src/scripts.ts:528`.
   - "15 drafts are saved. One move saves at most 500."

   ::screenshot{name=console/folder-move-review alt="Rename inventory, with stock typed as its name: the resources outside the folder that name what moves, then Change the repository's code, with the path and key to write for each of the six scripts."}
4. Press **Move 11 resources**. The console says "Moved 11 resources from inventory to stock in drafts. Deploy the drafts to make the move.", and opens the folder at its new path.
5. Open **Deploy**. The move is one group, **Moved folder** `inventory` to `stock`, with each resource under it as **Renamed**. Each script says "The repository's code defines this script. It moves with its folder, and stays the repository's."
6. Press **Deploy** and the number of changes. The workspace gets a new version. The old paths, such as `inventory/check`, answer for 90 days for the resources at the new paths.
:::

## Change the repository

:::steps
1. Pull what the console changed:

   ```bash
   volvel pull --tenant fernhill --workspace sandbox
   ```

   The pull writes the files of the folder at their new place, `platform/stock/`. Then it lists each line of your TypeScript that says a moved path, and what to write there. These are the lines that the move's review listed. Some name a script that the repository defines. Others name a resource of the console, such as the event `inventory/low`:

   ```text
   The console moved 9 resources that this repository defines or names. Change these lines to say the new paths:
     apps/front-desk/Stock.tsx:99  inventory/use  write "stock/use"
     src/apps.ts:209  inventory/reorder-line  write "stock/reorder-line"
     src/apps.ts:720  inventory/reorder  write "stock/reorder"
     src/operations.ts:262  inventory/reorder-line  write "stock/reorder-line"
     src/operations.ts:1587  inventory/reorder  write "stock/reorder"
     src/operations.ts:1613  inventory/reorder  write "stock/reorder"
     src/scripts.ts:528  inventory/check  write path: "stock/check", key: "inventory/check"
     src/scripts.ts:533  inventory/low  write "stock/low"
     src/scripts.ts:544  inventory/low  write "stock/low"
     src/scripts.ts:564  inventory/reorder-line  write path: "stock/reorder-line", key: "inventory/reorder-line"
     src/scripts.ts:570  inventory/low  write "stock/low"
     src/scripts.ts:582  inventory/low  write "stock/low"
     src/scripts.ts:595  inventory/quote  write path: "stock/quote", key: "inventory/quote"
     src/scripts.ts:609  inventory/approval-threshold  write "stock/approval-threshold"
     src/scripts.ts:618  inventory/approval-threshold  write "stock/approval-threshold"
     src/scripts.ts:630  inventory/place-order  write path: "stock/place-order", key: "inventory/place-order"
     src/scripts.ts:674  inventory/record-refused  write path: "stock/record-refused", key: "inventory/record-refused"
     src/scripts.ts:698  inventory/use  write path: "stock/use", key: "inventory/use"
   A deploy is refused until the repository says the new path and the key of each of the 6 resources that it defines.
   A line that names a resource of the console works while its old path answers: for 90 days after the move is deployed.
   ```

   If a pull did not write the files of the old folder, `platform/inventory/`, the pull keeps them. It lists each one under `files were not overwritten`, such as `platform/inventory/low.event.yaml: moved in the console to stock/low. Delete this file`, and exits 1. Delete these files, or run the pull again with `--force` to delete them.
2. Change each line as the list says. A line that defines a script gets the new path and the old path as its key:

   ```diff-ts title=src/scripts.ts
    export const checkStock = defineScript({
   -  path: "inventory/check",
   +  path: "stock/check", key: "inventory/check",
   ```

   The key is the path the script had. It keeps the script's runs and history. Another line that names the script gets the new path only:

   ```diff-ts title=apps/front-desk/Stock.tsx
   -    const result = await attempt<{ on_hand: number }>("inventory/use", { line: line.id, quantity });
   +    const result = await attempt<{ on_hand: number }>("stock/use", { line: line.id, quantity });
   ```
3. Build and deploy:

   ```bash
   volvel deploy --tenant fernhill --workspace sandbox
   ```

   A line that names a moved resource by its old path names it by its key. For such a line, the deploy gives a `Note:`, such as `stock/check (script): /body/uses/events/0 names "inventory/low" by its key. It is at "stock/low" now.` That line works, because the key finds the resource. The deploy then says `Deployed version 6 to sandbox (dev): 0 created, 17 updated, 0 deleted, 122 unchanged.` Your version number and counts can be different.
:::

## The result

The folder is `stock`, with the title Inventory that its `folder.yaml` gives it. Its six scripts are at `stock/…`, with the keys `inventory/…`, and their **Defined in** is still **Code**. The flow `stock/reorder` names the scripts at their new paths. The repository and the workspace say the same paths, so the next deploy from the repository is not refused.

## If it does not work

- **The review says what is in the way.** **Move** is grayed. "A folder cannot go inside itself." means that the new path is under the folder. "*path* is the path of a script. Move or rename it first, or choose another path." means that something is at a new path already. "There is a draft of a script at *path*. Deploy or delete that draft, then move the folder." and "A draft deletes *path*. Deploy it, or delete that draft, then move the folder." name a draft in the way. With more than one, it says "*N* things are in the way. Each is listed."
- **`This move needs 612 changes, and one move makes at most 500. Move the folders inside it one at a time.`** Move the sub-folders one at a time, then the folder.
- **`platform/stock/half-hourly.schedule.yaml: stock/half-hourly (schedule): script refers to "stock/check", which is not a script in this repository.`** You pulled, and the code still says the old paths. Change the lines that `volvel pull` lists, then build again.
- **`This deploy would delete 15 resources made in the console, because this repository has no file for them`**, with `stock/folder` and the other new paths in the list. You deployed without a pull. Run `volvel pull` first.
- **`The console moved resources of this repository with their folder, and this deploy would move them back.`** The code still says an old path. Write the path and the key that the message names, or that `volvel pull` lists. To put a resource back at its old path on purpose, deploy with `--allow-move <old path>`. See [the refusals](../../reference/releases/refusals).
- **You want to undo the move before it is deployed.** On **Deploy**, the group's **Delete** button with the number of drafts deletes the whole move. Deleting one draft of the move also deletes the whole move.
