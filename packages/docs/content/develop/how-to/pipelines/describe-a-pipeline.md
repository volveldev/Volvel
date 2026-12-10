---
title: Describe a pipeline in pipeline.yaml
description: Write a pipeline.yaml beside a pipeline's models, build it, deploy it, see the sentence under the pipeline's name in the console, and see which files are refused.
subjects: [pipelines, models]
since: "0.12.2"
---

## Describe a pipeline in pipeline.yaml

By the end the pipeline `revenue` has a sentence that says what it is for, kept in your repository. The console shows it under the pipeline's name on the Pipelines screen and on the pipeline's page.

## Before you start

- A tenant repository with the models of a pipeline in it, such as Fernhill's two models in `platform/revenue/`. See [Write a model in the repository](write-a-model-in-the-repository). A pipeline is the models that sit directly in one folder; the file you write here is the folder's `pipeline.yaml`.
- A dev workspace to deploy to. This page uses the tenant `fernhill` and its dev workspace `sandbox`; see [Set up the Fernhill example](../../../start/how-to/example/set-up-the-fernhill-example).
- To deploy: `bundle:write` and `deployment:write`. The built-in role Workspace admin holds both. To see the result: `resource:read`.
- No `platform/revenue/pipeline.yaml` yet. Fernhill's own repository already holds the file below in `examples/fernhill/platform/revenue/`; start from a repository without it to write it yourself.

## Write the file

The file is named `pipeline.yaml`, and its folder is the pipeline: `platform/revenue/pipeline.yaml` describes the pipeline `revenue`. It has one key, `description`: plain text, at most 500 characters. The pipeline kind's own page, [the pipeline kind](../../reference/kinds/pipeline), lists it.

:::steps
1. Make the file `platform/revenue/pipeline.yaml`:

   ```yaml title=platform/revenue/pipeline.yaml
   schemaVersion: 1
   body:
     description: Adds up each clinic's invoices by day, every hour and each weekday morning, then each clinic's days to date.
   ```

   Say what the models do together, in a sentence a person reads beside the pipeline's name. It is not a place for a schedule or a setting: each model keeps its own.
2. Build:

   ```bash
   volvel build
   ```

   The list of what was built has a line for the file, beside the models of the pipeline:

   ```text
   model      revenue/clinic_summary
   model      revenue/daily_by_clinic
   pipeline   revenue
   ```
3. Deploy it to the dev workspace:

   ```bash
   volvel deploy --tenant fernhill --workspace sandbox
   ```

   The file is a resource like a model: a deploy, `volvel pull`, a rollback, a clone and an export carry it. A production workspace gets it by promotion from the dev workspace, as a model does.
:::

## See it in the console

:::steps
1. Open **Build** › **Pipelines**. The row of `revenue` has the sentence under its name, "Adds up each clinic's invoices by day, every hour and each weekday morning, then each clinic's days to date." On lineage, the same sentence is under the pipeline's name on its lane.
2. Press the pipeline's name. On [its page](../../../console/reference/screens/build/pipeline-page) the sentence is under the title, and on the **Settings** tab it is **Description**, with "Writes pipeline.yaml · description" under it.
3. The pipeline says **In the repository**, and **Description** is read only: "Read-only. The repository owns this pipeline; change it there, or take it over to change it here." To change the sentence, edit the file and deploy again.
:::

## The result

`volvel build` and every deploy check the file. The sentence is on the list, on lineage and on the pipeline's page. A pipeline with no `pipeline.yaml` is a pipeline still, with no sentence: the console says "Say what this pipeline is for" where a person who may change it can write one, as a draft of the file.

## If it does not work

- **`vetbase has a pipeline.yaml and no models. Add a model, or remove the file.`** A `pipeline.yaml` in a folder with no model of its own is refused, by `volvel build` and by the deploy. Models in a folder inside it do not count. Add a model there, or remove the file. The console's **New pipeline** saves a draft of the file before there is a model, and the draft is refused the same way when it is deployed: add its first model before you deploy.
- **`platform/lab/pipeline.yaml: the path lab is already used by platform/lab.data_source.yaml.`** A pipeline's file takes its folder's path, and a path belongs to one resource of any kind in a workspace. A data source `lab` has the path `lab`, so the pipeline `lab` cannot have a file. That is why Fernhill's `lab` and `vetsupply` pipelines have no `pipeline.yaml`. The models still make a pipeline, with no sentence. Rename the folder if you want one.
- **`revenue (pipeline): /body must NOT have additional properties (schedule)`.** Only `description` is allowed. Take the other key out; a schedule belongs to a model's `triggers`.
- **`revenue (pipeline): /body/description must NOT have more than 500 characters`.** Shorten the sentence.
- **`platform/revenue.pipeline.yaml: a pipeline's file is platform/revenue/pipeline.yaml, in the folder of its models.`** The file is not named as the other kinds are. Move it into the folder and name it `pipeline.yaml`.
- **`platform/pipeline.yaml: a pipeline.yaml is kept in the folder of its models, as <folder>/pipeline.yaml. The models at the top are in no pipeline.`** A `pipeline.yaml` at the top of `platform/` has no pipeline to describe. Put it in the folder of the models it describes.
