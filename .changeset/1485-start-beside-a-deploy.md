---
"@volvel/sdk": patch
---

### For operators

- **A replica can start while a deploy changes a table.** Before, the start or the deploy could fail
  with `tuple concurrently updated`. A start now changes nothing in the database when nothing is
  missing, and otherwise it waits for the deploy to end.
