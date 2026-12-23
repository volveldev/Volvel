---
"@volvel/sdk": patch
---

### For tenant developers

- **The list of runs keeps the runs of a renamed script, flow or model.** Before, the list that you open from a script or a flow showed only the runs since the rename.
- **A pipeline's page says what a run wrote, by kind.** For example, "4 new and 40 changed". Before, it added the numbers, so a table of 2 rows could say "Rewrote 3 rows".
- **A preview that waits behind busy workers says so.** Before, it said that no worker is running.
- **A data source whose name cannot be looked up for a moment says that it could not be reached.** This is also true for a network that cannot be reached. Before, these two faults had no words of their own.
