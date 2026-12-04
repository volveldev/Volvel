---
"@volvel/sdk": minor
---

### For tenant developers

- **Write a model in the console.** A model opens in its own editor (`…/pipelines/edit/<path>`): the SQL on the left, every other setting of the model in the drawer on the right, and a preview below. The drawer has what the model reads and what reads its table, how it writes and its merge key, what starts it, how fresh it must be, its tests, notes on its columns, its index and who sees its rows. Every setting is in the file, and the Source view shows the whole file as it is committed to the repository.
- **Checked as you type.** The editor runs the checks every deploy runs, in the words `volvel build` uses. A problem in the SQL is marked on its line; a table that is not there is marked as well, with the nearest names to use in its place. The tables it reads appear as you type, and the editor completes tables, columns and the functions a query may call.
- **A preview before it runs.** Preview runs the SELECT on a sample, read-only and as you (your access to rows applies), with a row limit, and says how long it may take. It lists the columns the model's table will have and, for a merge, whether the key picks out one row each. `POST …/models/preview` does the same from the API, and needs `sql:read`. `POST …/models/check` now also returns the tables the SQL reads and the columns it gives.
- **Saving keeps a draft,** as every editor does; it is checked again when it is deployed. A model kept in the repository's code is shown read-only. New model asks for the pipeline (a folder), the name, how it writes and the table it reads first, and starts as a model that passes the checks. A table's page has **New model reading this**. Renaming a model lists the models, apps and dashboards that read its table first.
- **What reads a table now includes models.** `GET …/references` lists a model as a reader of each table its SQL names.
