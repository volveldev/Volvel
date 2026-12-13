---
type: how-to
---

Guides for models: a SELECT, code or a data source's table kept as a table, and the pipelines they make, with a file that says what each is for.

- [Write a model in the repository](write-a-model-in-the-repository): write two models as files, check them with `volvel build`, deploy them and run them.
- [Run models from the command line](run-models-from-the-cli): run one model, what reads it, or the models on the way to others, follow the run and read its exit code.
- [Copy a data source's table with an extract](copy-a-data-source-table): copy a table of a data source on the tenant's worker, only what changed, with its times in the right zone.
- [Land an API's JSON and flatten it](land-json-and-flatten-it): keep an API's answers whole with a code model, and flatten them in SQL.
- [Make a model read only new rows](make-a-model-incremental): read a window past the highest value kept, and run a full refresh when needed.
- [Keep each version of a row](keep-the-history-of-a-table): close a row's version when it changes, and look up what was true on a day.
- [Backfill a range of days](backfill-a-range): rebuild a range a slice at a time, with what reads the model.
- [Partition a model's table by day, week or month](partition-a-models-table): rewrite whole partitions, record each one's last run, and keep only recent ones.
- [Hold a model's rows to a rule](test-a-models-rows): write a SQL test of the rows that break a rule, so that a run whose rows break it keeps nothing.
- [Describe a pipeline in pipeline.yaml](describe-a-pipeline): say in a sentence what a pipeline is for, and see it on the list and the pipeline's page.
