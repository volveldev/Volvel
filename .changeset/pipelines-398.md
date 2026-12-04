---
"@volvel/sdk": minor
---

### For tenant developers

- **A model: a table kept from a SELECT.** A new kind of resource, `model`, is one SELECT over the workspace's tables and how its rows are written into the table it builds, its derived table, at the model's own path. Write one as `<path>.model.yaml`, with the SQL as a block under `sql: |`, or with `defineModel` in code. It says how a run writes (`writeMode`: `replace`, `append`, or `merge` with a `mergeKey`), notes on its columns, who may read its rows (`rules`), its indexes, what starts it (`triggers`: a schedule, by hand, or when what it reads has changed), how old its table may be (`freshness`) and the tests its rows must pass. A folder of models is a pipeline. This release checks and deploys the definition; building the table and running the model come in the next changes of 0.10.
- **A model is checked the same way everywhere.** `volvel build` and `volvel deploy`, every deploy and a model saved in the console refuse the same things with the same words: SQL that is not one SELECT a query could run, a table that is not there (with the nearest names), a model reading its own table, models reading each other in a circle, a merge without a key, and a column the SELECT does not name or names twice. From a file, each problem names the file and the line, and for the SQL the column. The CLI now carries Postgres's own parser to do this, so it is about 2 MB larger.
- **What models read is a graph.** `GET …/models/graph` returns each model with the folder it is in, the tables its SQL reads and the order the models run in; with `drafts=true`, as it will be once the drafts are deployed. `POST …/models/check` checks a model as its deploy will, without saving it.
