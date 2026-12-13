---
"@volvel/sdk": minor
---

### For tenant developers

- **A run of a whole pipeline is named by the pipeline, not by its first model.** The name is the
  title in the pipeline's `folder.yaml`, with the pipeline's path beside it, for example "Sales
  (sales)". A pipeline with no title is named by its path. A run of one model, or of models you
  select, keeps the name of its first model.
- **The same name is used in each place that names a run.** These places are the run's page, its
  breadcrumb, **Runs** and its panel, the **Runs** tab of a pipeline, the failure alerts, the
  assistant's card, `volvel run` and `volvel runs <id>`. A run keeps the title that its pipeline
  had at the start of the run. If you rename the pipeline later, the name of the earlier run does not
  change.
- **The search of Runs finds a run of a pipeline by the pipeline's title and path.** The API gives
  `pipelineTitle` on a pipeline run, and `pipeline` with `pipelineTitle` on each model run in
  `GET …/activity`.
