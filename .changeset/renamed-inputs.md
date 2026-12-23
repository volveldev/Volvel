---
"@volvel/sdk": patch
---

### For tenant developers

- **A new name for a table no longer starts the models that read it.** This is about models that run when their inputs change. Volvel kept what a model had read by the name of each table. After a rename it could take all the rows for new ones and run the model again. A model that adds rows on each run (`writeMode: append`) then added them a second time. If you renamed a table or moved its folder, look for rows that are twice in the tables of these models. To correct a table, use **Run a full refresh…** on its model, if the tables that it reads still hold all the rows.
- **After a rename, a model that adds rows can wait.** This happens only when its last good run is from before this update, and Volvel cannot tell if that run had read the newest rows. The model says **Stale** and why. If rows are missing in its table, use **Run a full refresh…**. The next change in a table that it reads starts it again.
