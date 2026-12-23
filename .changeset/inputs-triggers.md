---
"@volvel/sdk": patch
---

### For operators

- **Some models run once more after this upgrade.** These are models that run when their inputs change. Volvel now counts changes in a more exact way, so it cannot tell if the last run before the upgrade read the newest rows. You do not need to do anything.
- **The upgrade waits for a new index of the model runs.** While Volvel builds it, nothing can read or write model runs. This takes about 2 seconds for 2 million runs, and longer if the database server has just started.

### For tenant developers

- **A model no longer misses rows that were being saved while it ran.** Before, a row saved at the wrong moment stayed out of the model's table until its input changed again. Now that row starts a new run.
- **A backfill of old days no longer hides new rows.** Before, a model that runs when its inputs change did not run for rows that arrived just before a backfill ended. A schedule was also skipped while a backfill waited. Now the model runs after the backfill. A backfill of old days also no longer makes a stale table count as fresh.
- **One change starts a failing model once.** Before, a model that runs when its inputs change started again every few seconds while it failed. Now it waits for a new change, for a new version of the model, or for a person to run it.
- **A model that the database stopped runs again by itself.** This is for a model that runs when its inputs change. The database can stop a run when it restarts or when its disk is full. Volvel first checks whether the rows were saved, so that they are not added twice. If they were not, it tries the model again after 30 seconds. After each new failure it waits longer, up to 30 minutes. The run's page now says what happened in plain words.
- **You can end a run whose database does not answer.** If the connection is lost while the rows are being saved, the run waits until the database says whether they were saved. After 5 minutes, Volvel sends the workspace's failure alert once. You can cancel the run. If Volvel still gets no answer, the run says that it does not know if the rows were saved. Look at the table before the model runs again. A person can start it, and so can its schedule or a new change in its inputs.
- **A renamed model keeps its runs.** Before, its status said that it had never run until the next run. Now its last run, its freshness and its list of runs stay with it.
