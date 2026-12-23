---
"@volvel/sdk": patch
---

### For tenant developers

- **A deploy of many tables that refer to one another is faster.** Before, Volvel looked at each
  reference of the workspace again for each table that the deploy applied. Now it looks at them once,
  after the last table. A clone of such a workspace is faster for the same reason. The more tables
  and references a workspace has, the bigger the difference.
- **A deploy that gives a table the name of one it removes is no longer refused by mistake.** This
  occurred when another table referred to the removed table, and the same deploy took that reference
  out. The refusal said that a column "cannot refer to" the table. Sometimes it named an internal
  table, such as `~swap/` with an ID. Now Volvel looks when every table has its new name.
