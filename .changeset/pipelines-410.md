---
"@volvel/sdk": minor
---

### For tenant developers

- **Pipelines are documented.** The documentation explains what models, derived tables and pipelines are for, how each write mode treats the rows, what a test that fails keeps, how fresh a table must be, and what starts a model and the models that read it. It shows how to write a model in the console and in a repository, schedule one and run it with what reads it, find out why a run failed, and take over a model kept in the repository. The reference covers the model file and `defineModel`, `volvel run`, the routes, the settings and the `platform/table-changed` event, and the screens: Build › Pipelines, the pipeline graph, the model editor, a derived table's page and a pipeline run's page, with its retry choices and the workspace's **Model runs at once**.
- **Fernhill has a pipeline.** The example's `revenue` folder holds two models: `revenue/daily_by_clinic` merges each clinic's invoices for each day, on the hour, with tests that its clinics are the three; `revenue/clinic_summary` reads it and gives each clinic's totals. The seed deploys them with the rest and runs them once, so a fresh Fernhill shows a pipeline with rows.
