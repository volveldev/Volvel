---
"@volvel/sdk": patch
---

### For tenant developers

- **Fernhill shows the redesigned pipelines.** Its `vetbase`, `revenue`, `practice` and `supplies`
  pipelines each have a `pipeline.yaml` that says what they are for. `revenue/daily_by_clinic`
  has every setting the model editor writes: a description, two schedules, stale after two hours,
  described columns, how a row is shown, an SQL test and a row rule. The seed takes `supplies`
  over in the console, so the list shows pipelines kept in both places.
- **The assistant says pipeline.** It no longer calls a pipeline a folder, and the Auto list in
  the assistant's settings says "Pipeline reports (2 models)". A link it gives to a model's
  columns, tests or row rules opens the model editor on that tab: the editor takes `?tab=columns`,
  `tests` or `access` in its address.
- **The documentation follows the redesign.** The model editor, a pipeline's page, Lineage and
  Backfill have new reference pages and pictures, and the how-to guides walk the console's
  popovers and tabs.
