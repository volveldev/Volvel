---
"@volvel/sdk": patch
---

### For tenant developers

- **Accents, emoji and other letters outside English are now right in a MySQL `json` column.** Before, `{"name": "ñ"}` showed as `{"name": "Ã±"}`, on the data source's page and in the tables that an extract writes. Other MySQL columns, such as `varchar` and `enum`, were right.
  The tables you already have keep the wrong letters until their rows are copied again. To find such a table, search the `json` columns of your MySQL extracts for `Ã`, `Â` or `ð`. Then compare with the source. If the source has another letter there, the table is one of them. For an extract that reads only new rows, run a full refresh: `volvel run <model> --full-refresh`. An extract that replaces or merges the whole table corrects it at its next run. A table that keeps history gets a new version of each corrected row, and its earlier versions keep the wrong letters. If the history has `history.at`, the run stops instead, and says that versions are written in time order. To correct such a table, leave the `json` columns out of `history.track`, deploy, and run a full refresh. Then set `history.track` as it was, and deploy again.
- **A copy of only new rows from SQL Server no longer leaves out the newest row.** This happened when the extract reads new rows by a `datetime` column and `ALLOW_SNAPSHOT_ISOLATION` is off in the database. It is off by default in SQL Server. The row stayed out until a newer row arrived.
  You do not have to run a full refresh. The next run copies the row.

### For operators

- **Update the workers that you host yourself, too.** The two corrections above are in the worker as well as in the instance. An older worker still copies the wrong letters and leaves out the row.
