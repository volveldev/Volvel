---
"@volvel/sdk": patch
---

### For operators

- **A deploy of many tables that refer to one another is faster.** Before, Volvel looked at each
  reference of the workspace again for each table that the deploy applied. Now it looks at them once,
  after the last table. A clone of such a workspace is faster for the same reason. The more tables
  and references a workspace has, the bigger the difference.
