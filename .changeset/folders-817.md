---
"@volvel/sdk": minor
---

### For tenant developers

- **A group of a pipeline counts its own models, and counts its sub-pipelines apart.** Before, the
  group of a parent pipeline also counted the models of its sub-pipelines. For example, `revenue`
  said "4 models" and its sub-pipeline `revenue/forecast` said "1 model", in a run of 4 models.
  Now `revenue` says "3 models and 1 sub-pipeline", and the groups add up to the run. The same
  words show in the run's confirmation, the run's page and its graph, and the backfill sheet. They
  also show on the sub-pipeline groups of a parent's page. The run's total, such as **Run 4
  models**, still counts every model.
