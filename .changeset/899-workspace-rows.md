---
"@volvel/sdk": minor
---

### For operators

- **The database keeps each workspace's rows to that workspace.** Each table's row policy now
  checks that a request is for the table's own workspace and tenant. Before this release, only the
  control plane checked it. A request that names another workspace, or no workspace, gets no rows
  and changes no rows.
- **The first start on this version changes the row policies of every table.** The instance does
  this one table at a time. Each table is locked for a moment. If another statement holds a table
  for more than about 30 seconds, the instance does not change that table. It writes a warning to
  its log and changes the table at the next start. The log line "row policies brought up to date"
  gives the number of tables and the time it took.
