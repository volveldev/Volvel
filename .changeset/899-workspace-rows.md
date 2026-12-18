---
"@volvel/sdk": minor
---

### For operators

- **The database keeps each workspace's rows to that workspace.** Each table's row policy checks
  that a request is for the table's own workspace and tenant. A request that names another
  workspace, or no workspace, gets no rows and changes no rows.
- **The first start on this version changes the row policies of every table.** The instance does
  this one table at a time, for up to 15 seconds before it starts to answer requests. Each table
  is locked for a moment. A table that another statement holds, and any table not reached in that
  time, is done in the background: the instance tries again each minute until no table is left. A
  deploy of a workspace also does that workspace's tables. The log line "row policies brought up
  to date" gives the number of tables and the time it took.
- **A filter on an open table can use fewer indexes.** The workspace check is part of each table's
  row policy. If a filter's operator is safe to run before the policy, Postgres uses an index for
  the filter. Equality and ranges on a column of the same type still use their index. Some other
  filters read the whole table instead: `LIKE 'abc%'`, `lower(name) = …`, a JSON containment, and
  a comparison between two types, such as a date column and a timestamp. Tables with row rules
  already worked this way.
