---
"@volvel/sdk": minor
---

### For tenant developers

- **A source only workers reach shows its rows.** The page of a data source reached by workers
  only now browses its rows, sorted, filtered and paged as any source's, each read by a worker of
  its pool on the database's own network. A dashboard widget, a query input and the assistant read
  it the same way. It stays read-only: no row is added, changed or deleted (`409
  source_read_only`).
- **No worker online is said at once.** With no worker of the pool seen in the last minute, the
  page, a widget and the assistant say so at once, naming the pool (`503 no_worker`). Otherwise a
  read waits up to 30 seconds for a worker, and past a second the page says it is asking one.
- **Reads are shared and kept short.** Identical reads in the same 30 seconds share one worker's
  answer, after each person's access is checked. A worker gives at most 200 rows and 256 KB at a
  time, and cuts a value past 16 KB, saying so. The rows it read are erased 30 seconds after the
  read ends. Each read is in the audit log as `data_source.served`.
- **A column gone since the tables were read is named.** A read that names a column or table
  that is no longer in the database says so (`409 source_changed`), and the page offers **Read the
  tables again**.
