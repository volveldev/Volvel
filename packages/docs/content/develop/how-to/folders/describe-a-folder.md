---
title: Describe a folder in folder.yaml
description: Write a folder.yaml that gives a folder a title, a description, an icon and an order, build it, deploy it, rename an old pipeline.yaml, and read what is refused.
subjects: [repository, pipelines]
since: "0.13"
moved_from:
  - develop/how-to/pipelines/describe-a-pipeline
---

## Describe a folder in folder.yaml

By the end, the folder `revenue` has a title, a sentence that says what it holds, an icon and an order. All of it is kept in your repository. The folder `revenue` holds models, so it is a pipeline, and the console shows the sentence under the pipeline's name.

A folder is a part of a resource's path: `revenue/daily_by_clinic` is in the folder `revenue`. The same file names a folder of any kind, such as a folder of flows and scripts. See [Folders](../../../start/explanation/folders).

## Before you start

- A tenant repository with resources in a folder, such as Fernhill's two models in `platform/revenue/`. See [Write a model in the repository](../pipelines/write-a-model-in-the-repository).
- A dev workspace to deploy to. This page uses the tenant `fernhill` and its dev workspace `sandbox`. See [Set up the Fernhill example](../../../start/how-to/example/set-up-the-fernhill-example).
- To deploy, `bundle:write` and `deployment:write`. The built-in role Workspace admin holds both. To see the result, `resource:read`.
- No `platform/revenue/folder.yaml` yet. Fernhill's own repository already holds one in `examples/fernhill/platform/revenue/`. To write it yourself, start from a repository without it.

## Write the file

The file is named `folder.yaml`, and it is kept in the folder it names: `platform/revenue/folder.yaml` names the folder `revenue`. Its resource path is `revenue/folder`. Its fields are on [the folder kind](../../reference/kinds/folder).

A folder that holds only pages keeps its file beside its pages, under the docs root. For example, `platform/docs/guide/folder.yaml` names the folder of pages `guide`. The console writes the file there too.

:::steps
1. Make the file `platform/revenue/folder.yaml`:

   ```yaml title=platform/revenue/folder.yaml
   title: Revenue
   schemaVersion: 1
   body:
     description: Adds up each clinic's invoices by day, every hour and each weekday morning, then each clinic's days to date.
     icon: banknote
     order:
       - daily_by_clinic
       - clinic_summary
   ```

   - `title` is the name a person reads in place of the path.
   - `description` says what the folder holds, in one sentence, at most 500 characters. It is not a place for a schedule or a setting. Each model keeps its own.
   - `icon` is the name of an icon, in lowercase letters, digits, `-` and `_`.
   - `order` lists the names in the folder, in the order to show them. A sub-folder goes by its name, and anything else by the last part of its path. What the list leaves out comes after it, by title. The order of a run does not change: a model still runs after the models it reads.
2. Build:

   ```bash
   volvel build
   ```

   The list of what was built has a line for the file, after the models:

   ```text
   model      revenue/clinic_summary
   model      revenue/daily_by_clinic
   folder     revenue/folder
   ```
3. Deploy it to the dev workspace:

   ```bash
   volvel deploy --tenant fernhill --workspace sandbox
   ```

   The file is a resource like a model. A deploy, `volvel pull`, a rollback, a clone and an export carry it. A production workspace gets it by promotion from the dev workspace, as it gets a model.
:::

## See it in the console

:::steps
1. Open **Build**, then **Pipelines**. The row of `revenue` has the sentence under its name.
2. Press the pipeline's name. On [its page](../../../console/reference/screens/build/pipeline-page), the sentence is under the title. On the **Settings** tab it is **Description**, with "Writes folder.yaml · description" beside it.
3. The pipeline says **In the repository**, and **Description** is read only: "Read-only. The repository owns this pipeline; change it there, or take it over to change it here." To change the sentence, edit the file and deploy again.
:::

The title shows where one folder is shown inside another. Fernhill's `revenue` has a sub-pipeline, `revenue/forecast`, with the title Forecast. On the page of `revenue`, the sub-pipeline is a group called **Forecast**. The run's confirmation and the run's page group the models under **Revenue** and **Forecast**.

## Rename a pipeline.yaml

Before 0.13, a pipeline's file was `pipeline.yaml`, with `description` alone. For one minor release, `volvel build` and `volvel deploy` still read it as the folder's `folder.yaml`, and they warn:

```text
Warning: platform/revenue/pipeline.yaml is now platform/revenue/folder.yaml. Run volvel upgrade to rename it.
```

A pull in [Git sync](../../../console/reference/screens/operate/git-sync#warnings-about-old-files) reads the file too, and gives the same warning. While the branch has the file, the Git sync screen shows the warning in a notice. A docs folder's `index.md` that still says `pages:` gets a warning in the same way, from the command line and from a pull. `volvel upgrade` moves its order into the folder's `folder.yaml`.

:::steps
1. List the files that the command renames, and change nothing:

   ```bash
   volvel upgrade --dry-run
   ```

   It says "1 pipeline.yaml file would be renamed to folder.yaml (nothing was changed)", and lists each file.
2. Rename the files:

   ```bash
   volvel upgrade
   ```

   It says "Renamed 1 pipeline.yaml file to folder.yaml", and lists each file. The body stays the same.
3. If you want a title, add `title:` to each renamed file. Then run `volvel build` again. The warning is gone.
:::

Before 0.13.0, the console wrote the file of a folder of pages in the resource folder, as `platform/guide/folder.yaml`. That file still works. `volvel upgrade` also moves it beside its pages, to `platform/docs/guide/folder.yaml`, with the same text. It says "Moved the folder.yaml of 1 docs folder beside its pages", and lists each move. If you do not run the command, the next push from Git sync moves the file.

## The result

`volvel build` and every deploy check the file. The title and the sentence are in the workspace, and the console shows them. A folder with no `folder.yaml` is still a folder, with no title. Where a person can change the pipeline, the console says "Say what this pipeline is for". It saves the sentence they write as a draft of the file.

## If it does not work

- **`lab has a folder.yaml and nothing in it. Add something to the folder, or remove the file.`** A folder exists because something is in it. A resource in a folder under it counts. Add something to the folder, or remove the file. The console's **New pipeline** saves a draft of the file before the folder holds anything. The deploy refuses that draft in the same words. Add the pipeline's first model before you deploy.
- **`platform/folder.yaml: the top of a folder of resources is not a folder, so it has no folder.yaml. Keep it in the folder it names, as <folder>/folder.yaml.`** The top of `platform/` is not a folder. Put the file in the folder it names.
- **`platform/revenue/folder.yaml: revenue/folder (folder): /body must NOT have additional properties (schedule)`.** The body holds `description`, `icon` and `order`. Remove the other key. A schedule belongs to a model's `triggers`.
- **`platform/revenue/folder.yaml: revenue/folder (folder): /body/description must NOT have more than 500 characters`.** Make the sentence shorter.
- **`platform/revenue/folder.yaml: revenue/folder (folder): /body/icon must match pattern "^[a-z0-9][a-z0-9_-]*$"`.** Write the icon's name in lowercase, with `-` between words: `chart-column`, not `Chart Column`.
- **`platform/revenue.folder.yaml: a folder's file is platform/revenue/folder.yaml, in the folder it names.`** The file is not named as the other kinds are. Move it into the folder, and name it `folder.yaml`.
- **`platform/reports/folder.query.yaml: reports/folder (query): reports/folder is the path of a folder's file. Give the query another name.`** No other kind can have `folder` as the last part of its path. Rename the resource.
- **`platform/revenue/pipeline.yaml: platform/revenue has a folder.yaml too. Keep folder.yaml, which replaces pipeline.yaml, and remove pipeline.yaml.`** Remove `pipeline.yaml`. If its `description` differs, copy it into `folder.yaml` first.
