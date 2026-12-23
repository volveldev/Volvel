---
"@volvel/sdk": patch
---

### For tenant developers

- **A PostgreSQL source that writes dates in another style is read correctly.** A PostgreSQL server has a setting for how it writes dates, `DateStyle`. When it was `SQL` or `German`, an extract stopped with "date/time field value out of range", and times were empty on the data source's page. The extract wrote no wrong date, so no table needs a full refresh for this.
- **Decimal numbers from an old PostgreSQL source keep all their digits.** PostgreSQL before version 12 rounds `real` and `double precision` numbers when it writes them. For example, `1234567` in a `real` column became `1234570`. A newer server does the same if its setting `extra_float_digits` is 0 or less.
  The tables you already have keep the rounded numbers until their rows are copied again. To find out if your source is one of them, run `SELECT version()` and `SHOW extra_float_digits` on it. If the version is below 12, or the setting is 0 or less, look for `real` and `double precision` columns in your extracts of this source. For each such extract that reads only new rows, run a full refresh: `volvel run <model> --full-refresh`. An extract that replaces or merges the whole table corrects it at its next run.
  A table that keeps history (`writeMode: history`) gets a new version of each row whose number is corrected, although nothing changed in the source. The earlier versions keep the rounded number. You do not have to do anything for this.
  If the history has `history.at`, the run stops instead, and says that versions are written in time order. The cause is that the corrected row has the same date as before. To correct such a table, set `history.track` to the columns that open a version, but leave out the `real` and `double precision` columns. Deploy, and run a full refresh. Then set `history.track` as it was, and deploy again. You can do the same for any history, if you do not want the new versions.

### For operators

- **The instance can read a PostgreSQL source behind a connection pooler such as PgBouncer.** Before, the pooler refused the instance's connection, because the connection asked for settings as it started. The pooler must give each connection its own server connection (`pool_mode = session`). Extracts by a worker also work with `pool_mode = transaction`.
- **Update the workers that you host yourself, too.** The corrections for dates and numbers are also in the worker.
