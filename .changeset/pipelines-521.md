---
"@volvel/sdk": minor
---

### For tenant developers

- **Extract models run.** A run of an extract model asks the tenant's worker to read the source
  table: a worker of the pool the data source's `worker:` names reads it in one snapshot and hands
  the rows to Volvel, which writes and tests them as it writes any model's rows. Readers of the
  table see the rows it had until the write commits, and SQL models that read it run after it.
- **An incremental extract reads only what changed.** With `incremental: { by, lookback }`, a run
  reads the rows from the table's highest `by` less the lookback to the highest value in the
  source's snapshot, and merges them (or replaces that window, or keeps them as history). Its first
  run, and a full refresh (`volvel run <model> --full-refresh`), read every row. Rows deleted at the
  source are not seen by an incremental read: a full refresh now and then takes them out.
- **An extract is backfilled in slices**, as an incremental SQL model is: each slice reads only
  its own days from the source. A table too big to copy in one run is loaded a slice at a time.
- **What went wrong at the source is said on the run**, and the table keeps the rows it had: a
  source that cannot be reached (with its host and port), a refused password, a table or column
  gone since the last deploy, a source too slow to answer, a read longer than a model's run may
  take, and a value that does not fit its column, with the column and the row's key.
- **A run waits for a worker.** Until one takes the read, the run is Queued and its page says it
  waits for a worker; after 10 minutes with none, it fails and says to start one.
- **The run's page, `volvel run` and `GET …/pipeline-runs/{id}` show the snapshot**: the source
  table, the moment of the source it read, and the rows it gave, beside the window an incremental
  read covered.

### For operators

- An extract's read is a worker task with the time a model's run has
  (`MODEL_STATEMENT_TIMEOUT_MS`) and 512 MB, not the 30 seconds and 256 MB of other tasks. Workers
  of this release take extract tasks; older workers leave them for one that does.
