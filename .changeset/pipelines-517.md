---
"@volvel/worker": minor
"@volvel/control-plane": minor
---

### For tenant developers

- **A code model runs on your worker, and Volvel writes its rows.** When a code model's turn
  comes in a run, its code goes to a worker of the model's pool (its `worker`, or the default
  pool). The worker checks each row against the model's `output` and hands the rows to Volvel,
  which writes them into the model's table the way it writes a SQL model's rows. A row that does
  not match is named, with its field: `Row 2 does not match the model's output: amount …`.
  Nothing of a failed run is written.
- **The run page follows the code.** It says **Waiting for a worker** until a worker takes the
  code. When no worker of the pool takes it in 10 minutes, the model fails, says so, and the
  models that read it are Blocked. The page shows what the code logged and which tables it read,
  how many rows it gave, and, when it fails, where in the code that happened. A model's code is
  not listed among the runs under **Runs**.
- **A model's code reads, and only what it declares.** `ctx.table(…)` reads the tables in the
  model's `reads` and nothing else. It does not insert, update or delete, publish events or keep
  files. Its connections, secrets, variables and data sources are the ones in its `uses`.
- **Retries start from nothing.** With `retries` set, an attempt that fails throws away what it
  had handed over, and the next attempt starts again. Canceling the run stops the code on its
  worker.
- **A production deploy checks a code model's `uses`.** A deploy to a production workspace is
  refused while a connection, secret, variable or data source the code uses is not set there, as
  it already is for a script.
- **The deploy review says what changes in a code model.** Before you deploy, it says when a
  model turns from SQL into code or back, when its code may read a new table or no longer reads
  one, when it uses a new connection, secret, variable or data source (and that a production
  deploy waits until it is set there), and when its pool, time limit, memory or retries change.
- **Preview a code model's draft through the API.** `POST …/model-previews` with `{ model }`
  runs the draft on a worker and returns at most 100 rows (1 MB), checked against its `output`,
  in at most 60 seconds. Nothing is written. Read the result and the log at
  `GET …/model-previews/:id`. A new preview of the same model cancels yours that is still going,
  and a preview no worker takes in 30 seconds is canceled. Each one is audited as
  `model.previewed`. The model editor's **Preview** button comes in a later release.

- **A log reads on a phone.** Where a log is narrow, as on a run's page on a phone, each line's
  message is on its own line under its number, time and level, rather than squeezed beside them.

### For operators

- **A worker runs a tenant's model code.** Workers that are older than this release take a code
  model's run and fail it. Update the worker image along with the control plane.
