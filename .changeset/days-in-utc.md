---
"@volvel/sdk": patch
---

### For operators

- **Days are always days in UTC, whatever time zone your Postgres is set to.** Before, this was not true if the server or the database had another time zone. The partitions page of a model could count a row under the day before or after. A backfill of an extract could read some hours too early or too late. You do not need to change your database. Did you backfill an extract while your database was not set to UTC? Then run that backfill again.
- **Only if your Postgres is not set to UTC: a timestamp column that you change to text now gets its text in UTC.** Before, the text was in the time zone of the server. For example, 03:00 UTC on a server set to Los Angeles was stored as `2026-03-03 19:00:00-08`. Now it is stored as `2026-03-04 03:00:00+00`. Text that is already stored does not change.

### For tenant developers

- **A merge model whose only columns are its key no longer says that it updated rows.** Such a run has nothing to update. Before, it counted every row that it met as updated. Now it counts zero.
