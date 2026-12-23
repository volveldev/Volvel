---
"@volvel/sdk": patch
---

### For tenant developers

- **A MySQL `float` keeps all its digits.** Volvel read only six digits of it, so `1234567` became `1234570` in a table and on the source's page. MySQL's `double` and `decimal` were always correct.
  Your table has this problem if an extract copies a MySQL column of type `float`. The source's page shows the type of each column. Run a full refresh of these tables: `volvel run <model> --full-refresh`. An incremental run corrects only the rows that it reads.
- **A SQL Server `real` is copied with its own digits.** The number `0.1` came as `0.10000000149011612`. It is now `0.1`, as from PostgreSQL and MySQL. The old number was not wrong, but a comparison with `0.1` did not find it. For the new form in all rows, run a full refresh of tables that copy a `real` column.
  For a MySQL `float` and a SQL Server `real`, a table that keeps history (`writeMode: history`) gets a new version of each row whose number is corrected, although nothing changed in the source. The earlier versions keep the old number. You do not have to do anything for this.
  If the history has `history.at`, the run stops instead, and says that versions are written in time order. The cause is that the corrected row has the same date as before. To correct such a table, set `history.track` to the columns that open a version, but leave out the `float` or `real` columns. Deploy, and run a full refresh. Then set `history.track` as it was, and deploy again. You can do the same for any history, if you do not want the new versions.
- **A MySQL source's page says correctly if a changed column stops an extract.** For some changes, such as `time` to `varchar`, the page said that the next run would fail, and the run was good. For a few changes, it was the opposite.

### For operators

- **Update the workers that you host yourself, too.** They read the numbers.
