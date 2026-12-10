---
"@volvel/sdk": patch
---

### For tenant developers

- **A new model starts from SQL, Code or Copy a table, and a name.** New model is a dialog over
  the page you are on. Opened from a pipeline, it starts in that pipeline, and its foot still
  offers the others, Not in a pipeline, and a new one. SQL starts in the editor on
  `select * from`, Code on TypeScript that yields one row, and how a model writes is set in the
  editor afterwards.
- **Copy a table lists the source's tables with their rows and picks the copy mode for you.** A
  table with a key and a column that says when a row changed copies only the changed rows, merged
  on its key; any other copies the whole table, and the dialog says why.
- **A query can be saved as a model.** On Queries, Save is a menu: Save query, or Save as a
  model…, which makes a model of the query's SQL in the pipeline that builds what it reads. The
  query stays as it is.
