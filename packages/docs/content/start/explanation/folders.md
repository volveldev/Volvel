---
title: Folders
description: "What a folder is, what its title and its folder.yaml are, why one folder holds resources of every kind, what the top of the workspace is, how a folder of models makes a pipeline and its sub-pipelines, and what a move of a folder does."
subjects: [workspaces, repository, pipelines]
since: "0.13"
---

A workspace keeps its resources in folders. A folder is the same thing in the console and in a repository: the same place, the same name and the same title. This page explains what a folder is, and why it works this way.

## A folder is a part of a path

Every resource has a path, such as `inventory/reorder`. The parts of the path before the last one are its folders. The flow `inventory/reorder` is in the folder `inventory`. The page `handbook/front-desk/booking` is in the folder `handbook/front-desk`, and that folder is in the folder `handbook`.

So a folder is not a thing that you make first and fill later. A folder exists because something is in it, directly or in a folder under it. When the last resource leaves a folder, the folder is gone.

In a repository, the path is where the file is kept under `platform/`. The file `platform/inventory/reorder.flow.yaml` is the flow `inventory/reorder`. A resource that TypeScript defines says its path in the code, such as `path: "inventory/check"` for a script. It is in the folder `inventory` too.

## One folder holds every kind

A folder is not a folder of flows or a folder of scripts. It holds resources of every kind. Fernhill's `inventory` holds the flow `inventory/reorder`, the event `inventory/low`, the schedule `inventory/half-hourly` and the variable `inventory/approval-threshold`. It also holds six scripts that `src/scripts.ts` defines, such as `inventory/check`. That is one folder, with one title.

Pages of documentation are in the same folders. A page's path comes from its place under the folder of pages: `docs/handbook/front-desk/booking.md` is the page `handbook/front-desk/booking`. Fernhill's handbook pages and its docs app `handbook` share the name `handbook`. The pages are in the folder `handbook`, and the app is at the top of the workspace.

A resource at a folder's own path is beside the folder, not in it. Fernhill has the table `inventory` and the folder `inventory`. The table's path is `inventory`, so it is at the top of the workspace. The flow `inventory/reorder` is in the folder.

## The top of the workspace

The top of the workspace is not a folder. It has no file, no title and no order. Fernhill's tables, data sources, connections and apps are at the top. Nothing asks you to move them into a folder, and nothing forces a folder on a resource.

## A folder's title and its file

A path is short and exact, and it is the resource's identity. A person looks for "Inventory", not for `inventory`. So a folder can have a file, `folder.yaml`, that says how to show it:

```yaml title=platform/inventory/folder.yaml
title: Inventory
schemaVersion: 1
body:
  description: Stock levels at each clinic, and the orders that refill them.
  icon: package
  order:
    - reorder
    - low
    - half-hourly
```

- `title` is the name that a person reads in place of the path.
- `description` says what the folder holds, in one sentence.
- `icon` is the name of an icon.
- `order` lists names in the folder, in the order to show them. What the list leaves out comes after it, by title.

The file is optional. A folder without it is still a folder, with no title. A title does not change a path. A link, a flow's step and a model's SQL still name a resource by its path.

The file is a resource of the kind `folder`, and it is treated as the other kinds are. It is a draft until it is deployed. A deploy, `volvel pull`, git sync, a clone, a promotion and an export carry it. So a title written in the repository and a title written in the console are the same title.

### Why the file's path ends in folder

The file's resource path is `<folder>/folder`. The file `platform/inventory/folder.yaml` is the resource `inventory/folder`. In a workspace, one path names one resource of any kind. The folder's own path is often taken: the table `inventory` has the path `inventory`. A path that ends in `folder` keeps the two apart. For the same reason, no other resource can have `folder` as the last part of its path.

A folder of pages keeps its `folder.yaml` beside its pages, under the folder of pages: `platform/docs/handbook/folder.yaml` names the folder `handbook`. The file's `order` is the order of the pages in the documentation's navigation.

## A folder of models is a pipeline

A folder that holds models, directly or in a folder under it, is a :term[pipeline]{id=volvel-pipeline}. Its `folder.yaml` gives the pipeline its title and its description. A folder of models inside a pipeline is a sub-pipeline.

Fernhill's `revenue` is a pipeline, and `revenue/forecast` is its sub-pipeline:

- `revenue/daily_by_clinic` reads the invoices, and builds each clinic's figures for each day.
- `revenue/clinic_summary` reads the daily figures, and builds each clinic's totals.
- `revenue/forecast/next_month`, in the sub-pipeline, reads the daily figures, and says what each clinic will bill next month.
- `revenue/outlook`, back in the parent, reads the forecast, beside the totals.

A run of `revenue` runs all four models, sub-pipeline included. The folders do not set the order. Each model runs after the models it reads. So the parent's daily figures run first, and the parent's outlook runs last. A pause of `revenue` holds its sub-pipeline too. See [How pipelines work](../../console/explanation/pipelines/how-pipelines-work#sub-pipelines).

::screenshot{name=console/pipeline-sub-pipeline alt="The page of the Revenue pipeline with its sub-pipeline Forecast open in a dashed frame: revenue/forecast/next_month inside it, and revenue/outlook after it, back in the parent."}

## Moving a folder

A move or a rename of a folder takes everything in it to the new path. That is every resource of every kind, its sub-folders and their resources, and its `folder.yaml`. The folder `inventory` renamed to `stock` makes the flow `inventory/reorder` the flow `stock/reorder`. A resource at the folder's own path is beside the folder, so it stays: the table `inventory` keeps its path.

In the console, a move is one batch of drafts, and one deploy makes the move. Before anything is saved, the console lists what moves, what stays beside the folder, and what outside the folder names a moved path. One move saves at most 500 drafts.

A moved resource keeps its key. The key is the resource's identity, and its path is its address. So a moved table keeps its rows, and a moved flow keeps its runs and its history. Each old path answers for 90 days, for the resource at its new path. A pause of the folder moves with it.

What outside the folder names a moved path is changed in the same batch, where the console can write it:

- a field that names a resource, such as a flow step's script or a binding's resource;
- a table's name in the SQL of a model or a query;
- a link in a page of documentation.

The words of a page are not changed. A path in a sentence keeps the old path.

### What the repository's code defines

A folder can hold resources that the repository's TypeScript defines, such as Fernhill's six scripts in `inventory`. These move with the folder, and they stay the repository's. The console cannot change code. So the console's review lists, for each one, the `path:` and the `key:` to write in the code: `path: "stock/check", key: "inventory/check"`. After the deploy, `volvel pull` lists each line of the code that says an old path.

Until the code says the new paths, a deploy from the repository is refused, so that it does not move these resources back. The refusal is `moved_back`. A pull in **Git sync** does not move them back either, because Git sync does not build the repository's code. See [Git sync](../../console/reference/screens/operate/git-sync#after-the-console-moves-a-folder). See [Move a folder that holds scripts from TypeScript](../../develop/how-to/folders/move-a-folder-with-code).

In the repository, a move is a move of the files. Each moved file gets `key:` with its old path, so that the deploy matches it to what is there. See [Names and moves](../../develop/explanation/cli/code-or-files#names-and-moves).

## What a folder does not do

A folder does not give permissions. A role is bound to the tenant, to a workspace or to one resource, not to a folder. A folder also gives nothing to what is in it, such as a worker pool or a schedule: each resource says its own settings.

## Related

- [Organize a workspace in folders](../../develop/how-to/folders/organize-a-workspace): make a folder, describe it and put resources in it, in the console or in the repository.
- [Describe a folder in folder.yaml](../../develop/how-to/folders/describe-a-folder): write the file, deploy it, and rename an old `pipeline.yaml`.
- [Move a folder that holds scripts from TypeScript](../../develop/how-to/folders/move-a-folder-with-code): move it in the console, then change the code.
- [All resources](../../console/reference/screens/build/resources): the folder page, and the actions on a folder.
- [The folder kind](../../develop/reference/kinds/folder): the fields of the file.
- [Concepts](concepts): the words every screen uses.
