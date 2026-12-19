---
"@volvel/sdk": minor
---

### For operators

- **The database now keeps each workspace's rows to that workspace.** The row policy of each table
  checks that a request is for the table's own workspace and tenant. A request that names another
  workspace, or no workspace, reads no rows and changes no rows.
- **The first start on this version updates the row policies of every table.** Before it starts to
  answer requests, the instance updates the tables one at a time, for up to 15 seconds. Each table
  is locked for a moment.
- **The instance finishes the other tables in the background.** These are the tables that another
  statement holds, and the tables not reached in the 15 seconds. The instance tries again each
  minute until no table is left, and a deploy of a workspace also does the tables of that workspace.
  The log line "row policies brought up to date" gives the number of tables and the time it took.
- **A filter on an open table can use fewer indexes.** Postgres now uses an index only for a filter
  whose operator is safe to run before the row policy. This is because the workspace check is part
  of the row policy of each table. Equality and ranges on a column of the same type still use their
  index.
- **Some other filters on an open table now read the whole table.** Examples are `LIKE 'abc%'`,
  `lower(name) = …`, a JSON containment, and a comparison between two types, such as a date column
  and a timestamp. Tables with row rules already worked this way.
