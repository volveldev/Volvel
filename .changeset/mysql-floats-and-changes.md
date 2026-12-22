---
"@volvel/sdk": patch
---

### For tenant developers

- **A MySQL `float` keeps all its digits.** Volvel read only six digits of it, so `1234567` became `1234570` in a table and on the source's page. MySQL's `double` and `decimal` were always correct.
  Your table has this problem if an extract copies a MySQL column of type `float`. The source's page shows the type of each column. Run a full refresh of these tables: `volvel run <model> --full-refresh`. An incremental run corrects only the rows that it reads.
- **A SQL Server `real` is copied with its own digits.** The number `0.1` came as `0.10000000149011612`. It is now `0.1`, as from PostgreSQL and MySQL. The old number was not wrong, but a comparison with `0.1` did not find it. For the new form in all rows, run a full refresh of tables that copy a `real` column.
- **A MySQL source's page says correctly if a changed column stops an extract.** For some changes, such as `time` to `varchar`, the page said that the next run would fail, and the run was good. For a few changes, it was the opposite.

### For operators

- **Update the workers that you host yourself, too.** They read the numbers.
