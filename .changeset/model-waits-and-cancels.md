---
"@volvel/sdk": patch
---

### For tenant developers

- **A model that waits for a busy worker no longer fails.** Before, a model written in code, or a model that copies a table from a data source, failed after 10 minutes in the queue. It failed even when a worker was connected and busy with other work. Now it waits for its turn. It fails only when, for 10 minutes, no connected worker can take it.
- **A canceled model run no longer writes rows.** Before, if you canceled a run just as it started, it could still write its rows. Its page said that it was canceled. Now a canceled run writes nothing.
- **A cancel that comes too late says so.** If the rows are already being saved, the run finishes and its rows stay. The run's page then says "Succeeded", and it says that the cancel came too late. `volvel run` waits for that end too. Before, it could print "Canceled" for a run that then succeeded.
