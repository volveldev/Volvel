---
"@volvel/sdk": minor
---

### For tenant developers

- **A model's run writes its derived table in each write mode, in one transaction.** `replace` puts the SELECT's rows in place of all the rows there were; `append` adds them; `merge` adds a row whose `mergeKey` is new and changes a row that has it, only where a value changed, keeping the row's ID. Every row added gets an ID and a time; a merge moves a row's `updated_at` only when the row changed. People and apps reading the table see the rows there were until the run is done, never an empty table.
- **A model's tests can hold its rows back.** `not_null`, `unique`, `accepted_values` and `references` run in the run's own transaction, on the rows it wrote (for `unique`, on the whole table). When one fails, nothing the run wrote is kept: the run ends as *Tests failing*, apart from *Failed*, and keeps a few of the rows that broke each test.
- **A merge whose key the SELECT repeats writes nothing**, and says which key, how many keys repeat and in how many rows, with a few of them.
- **A run that changed its table sends one `platform/table-changed` event**, with the table, the model, the run, the write mode and how many rows were added, changed and taken away. A flow or a script can start on it. A run sends no `platform/row-changed`, and a run that changed nothing sends nothing.
- **Only a model's own run can write its derived table, in the database too.** A script, a page action or a person that reached the table past the API's refusal is refused by the table's own write rules.

### For operators

- **Model runs have a pool of their own**, so a run that takes minutes never holds a connection a page or a query needs. Three settings bound them: `MODEL_POOL_SIZE` (connections for each database that holds tenants' tables and each replica, default 2), `MODEL_STATEMENT_TIMEOUT_MS` (one statement of a run, default 300000, at most 3600000) and `MODEL_ROWS_MOST` (rows one run may write, default 1000000). A run past either limit fails, says which, and leaves the table as it was. Count `MODEL_POOL_SIZE` in each replica's connections.
