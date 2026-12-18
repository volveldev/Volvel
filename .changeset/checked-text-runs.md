---
"@volvel/sdk": minor
---

### For tenant developers

- **A query runs as the text that Volvel checked.** Volvel checks a query, then writes its SQL again to run it. Volvel now reads that SQL again before it runs it. When the SQL does not give the same query, Volvel refuses the query.
- **Some names in a query are plain names.** Write these names with lower-case letters, digits and `_`, without quotes. They name a `WITH` query, a window in `WINDOW` and `OVER`, a join, and an argument before `=>`. Volvel refuses a name such as `"Recent loans"` there. Most such names failed at run time. A word of SQL in double quotes, such as `"select"`, is still a name there. Other names, such as a column's `AS` name, can still have spaces and capital letters in double quotes.
- **A type after `pg_catalog.` is written in lower case.** Volvel refuses `pg_catalog."INT4"`. Write `pg_catalog.int4` or `int`.
- **SQL that ends in a comment keeps a reader's filters.** For example, SQL can end with `-- by number`. A table's filters by column and its count of rows now work for that SQL. A model preview also counts the repeated keys of that SQL.
