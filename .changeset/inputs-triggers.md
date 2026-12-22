---
"@volvel/sdk": patch
---

### For operators

- **Some models run once more after this upgrade.** These are models that run when their inputs change. Volvel now counts changes in a more exact way, so it cannot tell if the last run before the upgrade read the newest rows. You do not need to do anything.

### For tenant developers

- **A model no longer misses rows that were being saved while it ran.** Before, a row saved at the wrong moment stayed out of the model's table until its input changed again. Now that row starts a new run.
- **A backfill of old days no longer hides new rows.** Before, a model that runs when its inputs change did not run for rows that arrived just before a backfill ended. A schedule was also skipped while a backfill waited. Now the model runs after the backfill. A backfill of old days also no longer makes a stale table count as fresh.
- **One change starts a failing model once.** Before, a model that runs when its inputs change started again every few seconds while it failed. Now it waits for a new change, for a new version of the model, or for a person to run it.
- **A renamed model keeps its runs.** Before, its status said that it had never run until the next run. Now its last run, its freshness and its list of runs stay with it.
