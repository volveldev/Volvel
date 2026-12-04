---
"@volvel/sdk": minor
---

### For tenant developers

- **A derived table's page says what built it and what reads it.** In Data › Tables, a table a model builds opens on a page that gives its status in the pipelines' words (Never built, Fresh, Stale, Failed, Tests failing…) with what readers see now, when its rows last changed, the model that builds it and whether that is kept in the console or in the repository, and the models, apps, dashboards and queries that read it. Its tabs are Rows (read only), Schema (its columns, the columns its model's SELECT dropped with when they left, and everything that reads it), History (each run that wrote it, with the rows it added, changed and removed) and Tests (each test with its last result and a few of the rows that failed it). Until the model has run, History and Tests say so.
- **A retired column says when it left**, on every table's definition.
- **A long name is never cut.** A page's heading, and the sentence that says which model builds a table, wrap a long path instead of running off the edge of a tablet's or a phone's window.
- The API's `GET …/tables/<path>` also answers `changedAt` (when a statement last wrote the table), `retiredAt` on each retired column, and, for a derived table, `model`: its write mode, merge key, tests and newest runs.
