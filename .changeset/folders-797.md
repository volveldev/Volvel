---
"@volvel/sdk": minor
---

### For tenant developers

- **A backfill of a pipeline now covers its sub-pipelines, as a run of it does.** A sub-pipeline is
  a folder of models inside a pipeline's folder. The backfill is one pipeline run, cut into the
  slices of its range. Each model that reads by a timestamp or a date runs each slice. Each other
  model runs once, after the last slice of what it reads. A model of a paused sub-pipeline is
  skipped.
- **`POST …/models/run` takes `pipeline` with `range`.** Before 0.13, a pipeline with a range was
  refused. A pipeline with no model that reads by a timestamp or a date is still refused, in
  words. A retry of the backfill keeps its range.
- **`volvel run --pipeline <path> --from <day> --until <day>` backfills a pipeline.** Its output
  names the sub-pipelines that the run covers, as the output of `volvel run --pipeline` now does.
  `--check` names them too.
- **Backfill… on a pipeline's page backfills the whole pipeline.** Before 0.13, it backfilled the
  first model of the pipeline and the models that read it. Now **What it will do** lists every
  model, grouped by pipeline and sub-pipeline, with a count for each, and says which models a
  pause skips. The run's page says "Asked for a backfill of the pipeline revenue and its
  sub-pipelines", with the range.
- **The assistant can backfill a pipeline.** Its card names the sub-pipelines, the slices, the
  models that a pause skips, and the models of each pipeline.
