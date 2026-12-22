---
"@volvel/sdk": patch
---

### For tenant developers

- **One row with a future date no longer stops an incremental model.** Before, a first run, a full refresh or a backfill could read a row dated next year. Every later run then read nothing until next year. Now a row waits until its date, and the first run after that date reads it. This applies to SQL models and to extracts.
- **A model that stopped starts again at its next run.** That run reads the rows that the model missed. You do not need a full refresh. There is one exception: the future date passed while you used an older release. The model then started again from that date and skipped the rows before it. To get those rows, run a full refresh or backfill the missing days.
- **Rows with a future date can leave a table at its first run after this update.** This applies to an incremental model that replaces its rows. It also applies to an incremental history that takes the date of each change (`history.at`) from the column in `incremental.by`. The run's page counts these rows as deleted. Each row comes back at the first run after its date, if the SELECT still gives it. If you need future rows in the table now, remove `incremental` from the model. A model that merges keeps its future rows until a full refresh.
- **An extract reads up to the time you start it.** If the clock of the source is one hour ahead, its newest rows arrive one hour later than before. A wrong time zone in `zones` also delays rows in this way. In a run's `window`, `to` is now the time that the read started.
