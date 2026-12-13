---
"@volvel/sdk": minor
---

### For tenant developers

- **The Fernhill example gives each of its folders a title.** Each folder of `examples/fernhill/platform/` has a `folder.yaml`, with a title, a description and an icon. Some also have an order. Folders that hold only scripts from `src/scripts.ts`, such as `agent/`, have one too. The example's README lists the folders with their titles.
- **Fernhill's revenue pipeline has a sub-pipeline.** The folder `revenue/forecast` holds the model `revenue/forecast/next_month`. It reads the daily figures of `revenue` and says what each clinic will bill next month. The new `revenue/outlook` in the parent reads the forecast. A run of `revenue` runs all four models, each after the models that it reads.
- **The documentation explains folders.** A new page, "Folders", says what a folder is, what `folder.yaml` holds, and how a folder of models makes a pipeline and its sub-pipelines. "Describe a pipeline in pipeline.yaml" is now "Describe a folder in folder.yaml", and its old address leads to it. The pages about pipelines say `folder.yaml` where they said `pipeline.yaml`.
