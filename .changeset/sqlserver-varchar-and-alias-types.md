---
"@volvel/sdk": patch
---

### For tenant developers

- **Next shows every row of a SQL Server table whose key is a `varchar` or a `char`.** Before, it left out some rows, or showed a row two times, and nothing said so. A table sorted by such a column had the same fault.
  It happened when the column's collation has a name that starts with `SQL_`. A collation is the set of rules that compares text, and the default of SQL Server is one of these.
  An API client that reads page by page missed the same rows. So did a script with its own filter, such as "`code` more than the last code". If a script or a client of yours copied such a table, run it again.
  The tables that an extract writes have all their rows. They do not need a full refresh.
- **A SQL Server column of an alias type is no longer left out.** An alias type is a type that somebody made in the database with `create type … from …`. Before, the column was missing from the data source's page and from copies when the source's user can only read tables, as with `db_datareader`.
  To find these columns, open the extract and select **Read the tables again**. Volvel then says "New column" and its name. If the extract lists its `columns`, add the column to the list. Deploy the extract again, then run a full refresh: `volvel run <model> --full-refresh`.

### For operators

- **Update the workers that you host yourself, too.** An older worker still leaves out the columns of an alias type.
  For a source that only workers reach, select **Read the tables again** after the update. Until then **Next** gives every row, but pages far into a large table are slow.
