---
"@volvel/sdk": patch
---

### For tenant developers

- **A new name for a table no longer starts the models that read it.** This is about models that run when their inputs change. Volvel kept what a model had read by the name of each table. After a rename it could take all the rows for new ones and run the model again. A model that adds rows on each run (`writeMode: append`) then added them a second time. If you renamed a table or moved its folder, look for rows that are twice in the tables of these models. To correct a table, use **Run a full refresh…** on its model, if the tables that it reads still hold all the rows.
- **After a rename, a model that adds rows can wait.** This happens only when its last good run is from before this update, and Volvel cannot tell if that run had read the newest rows. The model says **Stale** and why. If rows are missing in its table, use **Run a full refresh…**. The next change in a table that it reads starts it again.
- **A model that adds rows and is made again does not start by itself.** If you delete a model and then make it again at the same path, it gets its old table back with its rows. A run adds all the rows that the SELECT gives, also those that the table has already. So this model now waits and says why. To make its table again, use **Run a full refresh…**. After that, the model starts by itself again. If a model that it reads runs with all the models after it, this model is left out, and its run says why. The check before a run says it too, in the console and in `volvel run --check`.
- **The number of model runs in a check no longer counts paused models.** `volvel run --check`, the API and the card of the assistant counted a model that a pause holds, though the run skips it. Now they count only the models that run. The card also names the models that the run skips.
