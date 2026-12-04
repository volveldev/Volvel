---
"@volvel/sdk": minor
"@volvel/cli": minor
---

### For tenant developers

- **Models run by themselves, in order.** A model's `triggers` now start it: a `schedule` (cron and time zone, as any schedule) or `inputs`, which runs it once a table it reads has changed and then been quiet for `quietSeconds` (default 60), or has kept changing for `longestWaitSeconds` (default 600). A burst of writes starts one run, not one for each write. A schedule and inputs changed run what reads the model too.
- **Each start is a pipeline run, and each model in it waits for the models it reads.** A model whose input's model failed, or failed its tests, is *Blocked* and keeps the rows it had; the other models of the run go on. One run of a model runs at a time: a second waits behind the first and says so. A workspace runs at most two model runs at once.
- **Run a model by hand, from the console, the CLI or the API.** `volvel run <model> --tenant … --workspace …` runs it and follows the run until it ends; `--downstream` runs what reads it as well, and `--to <model>` runs only the models on the way to the ones named. The console's pipeline graph runs a model, with what reads it, or to chosen models, after showing what the run would change. `POST …/models/run` does the same. A run records where it was asked from: the console, the CLI or the API.
- **Pause a model, or a whole folder.** A pause holds its schedule and inputs changed, and the runs a model it reads would start after it; a person's Run still runs it. On the graph's drawer, or `PUT …/models/pauses/<path>`.
- **Model runs are in the run log.** Operate › Runs lists each pipeline run as a *Model* run beside scripts and flows, with filters for a pipeline (folder) and a derived table, cancel and run again. Its failures send the workspace's failure alert, as a flow's do, and the search finds a run by its ID.
- **A model's `freshness` is watched.** When its last successful run is older than `withinSeconds`, the model shows as stale and the failure alert is sent once, until a run succeeds again.
- **Live updates for model runs.** The workspace's event stream sends `pipeline_run` and `model_run` events, so the graph, the model editor and Runs change as runs go.
- **Reading and running model runs needs `model_run:read` and `model_run:write`.** The built-in roles that start and cancel flow runs (Workspace admin, Developer) can run models; every role that reads everything reads them.

### For operators

- **Model runs run in the control plane, on a `models` queue.** Three settings bound them: `MODEL_RUNS_AT_ONCE` (model runs a workspace runs at once across every replica, default 2), `MODEL_RUNS_PER_REPLICA` (model runs one replica runs at once, default 2; keep it at most `MODEL_POOL_SIZE`) and `MODEL_TEMP_FILE_LIMIT_MB` (the most disk one statement of a model may spill to temporary files, default 1024, 0 for none). The limit on temporary files is set on the model connections where Postgres allows it (Postgres 15 and later, when the owner role may grant it); otherwise the log says so once, and the server's own `temp_file_limit` is what holds.
- **A model run whose replica stops is closed by what its write left.** Each write names its run beside the table, in the same transaction, so a run whose replica stopped before recording its end is said to have kept its rows, or to have written nothing.
- **A workspace or a tenant is not deleted while a model run is under way**, as for runs and flow runs.
