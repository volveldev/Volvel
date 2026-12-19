---
"@volvel/sdk": minor
---

### For tenant developers

- **Volvel now runs a query only as the text that it checked.** Volvel checks a query, then writes
  its SQL again to run it. It now reads that SQL again before it runs it. If the SQL does not give
  the same query, Volvel refuses the query.
- **Some names in a query must now be plain names.** These are the name of a `WITH` query, a window
  in `WINDOW` and `OVER`, a join, and an argument before `=>`. Write them with lower-case letters,
  digits and `_`, without quotes. Volvel refuses a name such as `"Recent loans"` there.
- **Other quoted names still work.** A column's `AS` name, for example, can still have spaces and
  capital letters in double quotes. A word of SQL in double quotes, such as `"select"`, is still a
  name in the places above. Most of the names that Volvel now refuses already failed at run time.
- **Write a type after `pg_catalog.` in lower case.** Volvel refuses `pg_catalog."INT4"`. Write
  `pg_catalog.int4` or `int`.
- **Filters and row counts now work for SQL that ends in a comment.** An example is SQL that ends
  with `-- by number`. A table's filters by column and its count of rows now work for that SQL. A
  model preview also counts the repeated keys of that SQL.
