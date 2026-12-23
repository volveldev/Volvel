# Decision 0014: models run in order on a runner of their own, and a table says when it last changed

Status: **accepted**, 2026-12-03. From the spike #397, for 0.10.0 (#412).
Date: 2026-12-03.
Supersedes: nothing. Builds on decision 0012 (a model's write, #395), which says what one model run writes and on which pool. This record says when runs start, in what order, how many at a time, and how they are recorded.

## Summary

A model is one checked SELECT and how its result is written. Models read tables that other models build, so they must run in order, and a model whose input failed must not run on stale rows as if all were well.

- Model runs have **records of their own**: a `pipeline_run` for each start, and a `model_run` for each model in it. They are not flow runs, and no flow is compiled for them.
- The **control plane runs them**, on the existing job queue (`packages/db/src/queue.ts`) and a new step of its background loop (`kernel/execution/background.ts`). No worker is involved: the work is SQL in Postgres.
- A model runs when the models it reads, **in the same pipeline run**, have succeeded. When one of them fails, the models that read it are **Blocked**; the others go on.
- **One run of a model at a time**, and at most a set number of model runs at a time in a workspace.
- **Every workspace table keeps a table-level change mark**, set by a statement trigger in Postgres, so that every way of writing a table sets it. "Inputs changed" reads these marks, debounced. Models do not listen for `platform/row-changed`.
- **Schedules are triggers** like any other (`kernel/execution/triggers.ts`): cron, time zone, pauses, overlap and backlog work unchanged.
- **Model runs join the run log** as a third kind, `model`, beside scripts and flows.

## Context

- The flow engine runs flows written by hand. `advance()` loads the flow from its bundle by path (`kernel/flows/engine.ts:468-470`), moves a run inside one transaction under a lock per flow run (`engine.ts:456-499`), and ends the whole run as failed at the first step that fails unhandled (`engine.ts:627-641`). A flow has at most 200 nodes (`packages/manifest/src/kinds.ts:743`).
- The job queue is pg-boss. It has claim, heartbeat, retries with backoff, a dead-letter queue, supervision of silent claimers, and a concurrency limit per group (`queue.ts:21-32`). Script runs use it with a `run` row as the record (`kernel/execution/runs.ts:427-445`).
- The background loop runs each step in a loop of its own, on every replica, and each step must be safe to run concurrently (`background.ts:24-30`, `startStepLoops`).
- The only change signal is one `platform/row-changed` event per row (`routes/data.ts:211-237`). Each one is a query, even when nothing listens (`kernel/flows/events.ts:227-239`). It is sent by the row API, scripts' table writes (`routes/worker.ts:1104`) and page actions (`kernel/pages/act.ts:643`). Other writes send nothing: an app's docs feedback row (`kernel/apps/front.ts:1405`), workspace import and clone (`kernel/tenancy/`).
- The run log is one SQL union of script runs and flow runs (`routes/operations.ts:140-198`), read by `apps/console/src/screens/Runs.tsx`, whose kind is `"script" | "flow"` throughout.

## Decision

### 1. Records

Two platform tables, in the platform database.

- **`pipeline_run`**: one start. Workspace, bundle, status (`running`, `succeeded`, `failed`, `cancelled`), what was asked (`models`, and `downstream` or `to`), the trigger (`manual`, `schedule`, `inputs`, `retry`), the trigger's detail, who started it, where from (`console`, `cli`, `api`, `assistant`), an idempotency key, `retry_of`, tags, the error summary, the trace, and the times.
- **`model_run`**: one model in one pipeline run. The model's path and key, its derived table, its place in the order, its status, the queue job, the statement that ran, the write mode, the rows (below), the test results, the input marks it read (section 5), the error, and the times.
- A run of one model is a pipeline run of one model. There is one code path, and the run log lists one row per start, as it does for a flow run and its steps.

A model run's status is one of `waiting`, `queued`, `running`, `succeeded`, `failed`, `tests_failed`, `blocked`, `skipped` and `cancelled`. The words people see are #402's.

**What a run records**:

- **Rows written, by kind**: inserted, updated, deleted. Measured: `EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON)` around the write executes it and gives `Tuples Inserted` and `Conflicting Tuples` for a merge. `RETURNING (xmax = 0)` gives the same split without it.
- **Rows read, per input**: the actual rows of each scan node of the same plan, by relation, mapped back to the input's path. Measured on a merge of 200,000 orders joined to 2,000 customers: the plan named both scans with their exact row counts, at 48 ms against 39 ms without the plan. A run records the plan's figures, never the plan itself.
- **The statement that ran**: the text the platform built (decision 0012), with the model's SQL as written kept on the bundle.
- The duration, the tests, the trigger, and where it came from. "Where from" needs one addition: the CLI says it is the CLI in a header. Today it sends no mark, and the console is known by its session (`Principal.memberSessionId`).

### 2. Order

- The graph is the one inferred at deploy from the tables each SELECT names (#398), kept with the bundle. A pipeline run uses the graph of the bundle it started on.
- **What runs**: `run` is the model asked for. `run + downstream` adds every model that reads it, directly or not. `run from here to …` is the models on a path from the one asked for to any of the ones named: what is downstream of the first and upstream of the others.
- Every model run of the selection is inserted as `waiting` when the pipeline run starts.
- A waiting model run is **ready** when each of its inputs that another model of this pipeline run builds has succeeded. An input outside the selection is read as it is.
- It is **Blocked** when one of those inputs ended `failed`, `tests_failed`, `blocked` or `cancelled`. Blocked is final, and passes on downstream.
- The rest of the pipeline run goes on. It ends when no model run is waiting, queued or running. It is `failed` when any model run failed, failed its tests or was blocked, and `succeeded` otherwise.
- The pipeline run is moved on in a short transaction under an advisory lock per pipeline run, as a flow run is. Nothing runs inside that transaction.

### 3. Running

- A ready model run is put on one queue, `models`, with the workspace's ID as its group and the workspace's model limit as the group's limit (`queue.ts` `group`). It becomes `queued`.
- A background step, **models**, claims jobs from that queue while this replica has free slots, starts each run without waiting for it, and returns. A model can take minutes, and a background step is meant to return in seconds (`STEP_LIMIT_MS`).
- While it runs, the replica sends the job's heartbeat. A replica that dies loses its job when the heartbeats stop. Its transaction ends with its connection, so nothing it wrote is kept. The dead-letter path records the failure, as it does for scripts (`reapDeadRuns`).
- The write is decision 0012's: one transaction, on the model pool, with the tests inside it. When the run ends, its record is updated, the job is completed, and the pipeline run is moved on, in the platform database.
- **A tenant with a dedicated database**: the write commits there, and the record in the platform database after it. So that a crash between the two cannot leave a run whose write is unknown, the write's transaction also inserts a row naming the model run in a small table beside the catalog, and the dead-letter path reads it to say whether the write was kept.
- **Cancel** cancels the running statement (`pg_cancel_backend` of the connection running it, recorded on the model run), so its transaction rolls back. Waiting and queued runs are cancelled in place.
  - *Amended 2026-12-22 (#1064).* A cancel can find no statement to stop: the connection is not recorded yet, or it is between two statements. So the run reads its pipeline run's status once its connection is recorded, and again as the last thing before the commit. After that the commit decides. A pipeline run whose model runs all succeeded ends `succeeded` even when it was canceled, and its error says that the cancel came too late.

### 4. Concurrency

- **Per workspace**: at most the workspace's model limit at a time (default 2), held by the queue's group limit across all replicas.
- **Per replica**: at most a set number of model statements at a time (default 2), so that the model pool cannot be exhausted by one replica.
- **Per model: one run at a time.** A model run is put on the queue only when no other run of that model is queued or running. Otherwise it stays `waiting` behind it, and the record says which run it waits for. As a second guard, the write's transaction takes an advisory lock on the derived table, and a run that cannot have it fails with words saying so.
- **Overlap**: a start that is automatic (a schedule, inputs changed) is **skipped**, and says why on the trigger as a schedule's skip does today, when the same model already has a run waiting that has not started. That run will read the newest rows anyway. A start by a person, the CLI or the API always runs.

### 5. "An input changed": a table-level change mark

- Every workspace table gets a **statement trigger** after insert, update, delete and truncate. It appends one row to a change log beside the catalog, in the same database as the table: the table's catalog ID and the time. The function is `security definer`, owned by the owner role. The rows role can fire it and cannot write the log itself.
- A background step **folds** the log into one mark per table: it deletes the rows it read and adds their count to the table's sequence number, and sets the time of the last change. One replica folds a database at a time, under an advisory lock. Only the folder writes a mark, so writers never wait for each other.
- A model run records the sequence number of each input when it starts. A model whose trigger is **inputs changed** is due when an input's sequence is past the one its last successful run read, and the input has been **quiet** for the model's wait (default 60 seconds), or has kept changing for longer than the most it waits (default 10 minutes).
- A model run's own write adds its row to the log in its transaction, so a derived table is marked once per run, whatever the write did.
- The fold, the due check and the start of the pipeline run happen in the control plane, for each data store that has models with this trigger. Pauses apply as they do to every trigger.
- Downstream models that a pipeline run already ran read their inputs after those were written, so the marks they recorded are current and they are not started a second time.
- **Measured** on Postgres, 3,000 single-row inserts and updates each, the rows role writing through row-level security: no trigger 999 to 1,068 µs a statement, the appended row 1,008 µs, an upserted mark 1,031 to 1,038 µs. The difference is within the noise. A bulk insert of 50,000 rows and a truncate added two log rows. A rolled-back write added none.
- **Measured**: with an upserted mark, a second writer to the same table waits for the first one's transaction to end (it hit a 500 ms lock timeout). With the appended row it went on. So the trigger appends, and only the fold upserts.
- A write that changes no row (an update matching none) still marks the table. The cost is at most one extra run, after the wait.
- `platform/row-changed` stays as it is for flows that listen for a row. A model's write never sends it: it sends one table-level event per run (#395, #400).

### 6. Triggers

- A model's `triggers` (#398) register rows in `trigger_state`, as a schedule resource's and a flow's trigger nodes do (`triggers.ts:378-483`), with a new target kind `model` and a new trigger type `inputs`.
- **Schedules** fire in `fireDueSchedules` unchanged: the instance's pause, the workspace's pause, a trigger's own pause, the backlog limit, overlap and refusals all hold. `startTarget` gains a branch for a model, which starts a pipeline run of that model and its downstream. `stillGoing` reads model runs for a model target.
- **Inputs changed** fires from the fold step (section 5), under the same pauses.
- **Manual** is the API route and the CLI command, with `--downstream` and `--to`.
- **Pausing a folder** adds one rule: a pause whose path is a folder holds every model in it. Today a pause names one path exactly (`notPausedAlone`, `triggers.ts:58-63`).

### 7. The run log

- `GET …/activity` gains a third part of its union: kind `model`, one row per pipeline run, with the model asked for as its target and the bundle's version, as the other two kinds have. Filters for a folder and for a derived table match any model run of the pipeline run.
- The console's `Runs.tsx` gains the kind (an icon, an option in the Kind filter, cancel and retry routed to the pipeline run's routes). The search, live updates, retention and the failure alerts learn it too, as they know script runs and flow runs today.
- Reading model runs needs `model_run:read`, and starting, cancelling and retrying them `model_run:write`, given to the roles that hold `flow_run:read` and `flow_run:write`.

## Amendment: what a run read, and what starts it (2026-12-22)

From #1063, #1071, #1073 and #1074. These rules replace what sections 4 and 5 say of the same.

- **What a mark counts.** A mark is the number of writing statements that a reader's snapshot sees: the folded ones and those still in the log, read in one statement (`changeMarks`). A write's row in the log commits with its rows, so a write that is still open is not counted, however long ago it wrote. A run takes the marks before it reads its inputs. Another number later is a change that the run did not have to see. Times are not compared: the log's time is when a statement wrote, not when it committed. A write that commits between the marks and the read starts one run more than is needed.
- **One change starts a model once.** The trigger compares the inputs with the last good run and with the last run of this version of the model that failed, was blocked or was canceled (`model_run.model_version`). A run that the instance stopped (its replica or worker was lost, no worker took it, or a lock kept it out) tried nothing, so it is not counted. The run a trigger starts is marked as it is made, so one that ends before it reads anything counts too.
- **A run that tried nothing is started again, after a wait.** These are the runs above, and a run that the database ended for a reason of its own (`interrupted`): a database that was away (`isDatabaseAway`: a lost connection, no free one, an address that is not found, or a server that takes no writes in a failover), a deadlock (40), or no room on its disk, in its memory or in its connections (53). The wait is 30 seconds after the first such run, twice as long after each one in a row, and at most 30 minutes. A database that is full for 12 hours is asked about 30 times, not every few seconds, and the model runs at most 30 minutes after there is room again. An error that no code explains (`internal`), and a statement that spills over its limit (`temp_files`), count as tried.
- **A commit whose answer is lost is a question, never a guess.** The rows may be there, and an append run again would add them twice. So the run stays `running`, with the error code `asking`, and its database is asked whether the write's own row is there (`data_model_write`, which commits with the rows). It is there: the run succeeded (`record_lost`). It is not: nothing was written (`interrupted`). The database is away, or is a standby: asked again by any replica, because the record holds the question, after 5 seconds, then twice as long after each ask, and at most 5 minutes. Databases are asked side by side, and one that is away is asked about one of its runs, not each. An answer is waited for 10 seconds. Until the answer, no other run of the model starts, a person's included, and its landed rows stay staged. The write holds an advisory lock of its run, so whoever asks waits for a commit that is still going. A run whose replica stopped is asked about in the same way: it is marked in the transaction that takes its dead job.
- **A person can always end the question.** A cancel asks once more, for at most 10 seconds for all its models together. If nothing was written, the run ends canceled, and its trigger does not start it again for the same change. With no answer, the run ends canceled with `not_known`: Volvel does not know if the rows were saved. It counts as tried, so the same change does not add the rows again. A schedule or a new change of an input still starts the model. A tenant whose database is given up on (`tablesLeftBehind`) is deleted without that cancel. After 5 minutes with no answer, the workspace's failure alert goes out at most once: it is marked as sent first, so a stop of Volvel at that moment loses it.
- **A slice of a backfill read only its own days.** It is not a last good run, it does not make an automatic start skip, and it makes no table fresh, unless the model has no other good run.
- **A model is its resource.** Its runs, its place in the queue and the time its table went stale are found by `resource_id`. `model_path` is the path a run had, for people.
- **After the upgrade**, a model with this trigger whose last run read an input within a few seconds of a write runs once more: the older mark did not count that write.

## Amendment: a mark belongs to a table, not to its name (2026-12-23)

From #1335.

- **A run records its marks by the ID of each input's table** (`model_run.table_marks`), which a rename, a rename back and a swap of two names keep. `input_marks` holds the same counts by the names of then, for people and for the API. A table that takes the name of a deleted or renamed one has another ID, so all its rows are new.
- **A run from before this column has names alone.** A name is matched only when one table has or had it, deleted tables included, except one whose rows and record were deleted for good. When it cannot be matched, the times are compared, with 10 minutes for clocks that differ. The input was last written well before the run started: the run read it all. It was written well after: that is a change. Between the two, nothing is known: an append model does not start by itself and says so (`heldAfterRename`), because a run too many adds its rows twice. The other modes run once more.
- **The trigger reads the models again before it starts one**, in the transaction that starts it, with the workspace's row held (`for share skip locked`). A deploy holds that row until both databases have its changes. So a name that a deploy gives to another table between the two reads starts nothing. The next step looks at the model again.
- **Two versions must not run side by side.** A replica of the version before writes `input_marks` alone, also for a run that a new replica started. Then `table_marks` is too low, and the model can run once more.
- **An append model with no good run whose table has rows is held** (`heldForRows`, #1340). A model that is deleted and made again is a new resource with no runs, and it gets its old table back. No count says what is in the table, so no change of an input starts it, and a run of what it reads leaves it out (`skipped`, code `table_has_rows`). A person, a schedule or a run of its pipeline still runs it, and a full refresh makes its table again. The other write modes run.

## Consequences

- Two new platform tables, one queue, two background steps (models; fold and inputs), and one trigger and one log per workspace table in every data store, added to existing tables by a migration and to a dedicated database's catalog.
- The flow engine, the flow manifest and its editor are unchanged.
- The control plane runs tenants' SQL writes. The model pool and its limits (decision 0012) are what keep one tenant's models from slowing the control plane.
- Code models (0.11.0) will be model runs whose work goes to a worker's queue instead of the `models` queue. Order, records, triggers and the run log stay as they are.
- A last-changed time for every table is available to other uses: a table's page, freshness, and caches.

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| Compile a cascade into a hidden flow for the flow engine | The engine loads a flow from its bundle by path, but a cascade's shape depends on the request (`--downstream`, `--to`). Its first unhandled failure ends the whole run, where a model's failure must block only what reads it. Its steps run inside the advance transaction, so a model step would need a record and a runner of its own anyway. A model step type would reach the flow validator, the schemas and the editor, or fork them. And a flow holds at most 200 nodes |
| Model runs as their own queue (`for update skip locked` on `model_run`, with a lease) | It works, but it builds again what pg-boss already gives and phase 35 hardened: heartbeats, supervision, retries, a dead-letter path and a group limit |
| Run models on workers | The work is SQL in the tenant's Postgres. A worker adds a hop and a protocol for nothing. Code models in 0.11.0 do need one |
| Listen for `platform/row-changed` | One event and one query per row. Imports, clones and an app's feedback rows send none |
| Set a mark in each write path's code | It misses the paths that do not announce today, and every path added later |
| A trigger that upserts the mark | Writers to the same table wait for each other until commit (measured) |
| Postgres's own counters (`pg_stat_user_tables`) | Not transactional, late, counted for rolled-back writes, and lost when statistics are reset |
| `LISTEN`/`NOTIFY` | Lost when nobody is listening. A durable mark is needed anyway |

## Open for the owner

1. **Does a model's schedule run what reads it too?** Recommended: yes, by default. Otherwise each step down waits for its own schedule or for the inputs-changed wait.
2. **A schedule for a whole folder.** A folder has no file today. Recommended: not in 0.10.0. A folder runs when its first models are scheduled, and the rest follow downstream.
3. **Overlap.** Recommended as in section 4: automatic starts skip when a run of the model is already waiting, and starts by people always run.
4. **Defaults.** Recommended: 2 model runs at a time per workspace, which a workspace admin can change in the workspace's settings; 2 per replica; an inputs wait of 60 seconds and at most 10 minutes, which a model may change.
5. **Permissions.** Recommended: `model_run:read` and `model_run:write`, given where `flow_run:read` and `flow_run:write` are.

## Amendment: what a copy knows of what was read (2026-12-23)

From #1182. A copy of a workspace, by an import or a clone with data, counts the writes of its tables from the start again, so no count of the original is compared in it.

- **What was read travels as names, not as counts.** `inputsReadIn` says, for each model, which inputs its last good run had read in full. An export carries it in its list (`modelInputs`), and a clone asks its source. `markCopied` writes it as counts of the copy, once the copy has its rows, into `model_copied`. `modelInputsChanged` reads those beside the counts of the runs. The runs that an import brings have no counts.
- **Not known starts no append.** An append model that was running as the copy was made may have saved its rows or not, and so may one whose run ended as `not_known`. A clone copies table after table, and the export of a tenant with a database of its own has two snapshots, a moment apart. So a model whose table or, in a clone, whose input was written in between is not known either. The counts of the tables say so (`writtenBetween`): what the model says of itself can be the same before and after. An append model whose table has no rows waits for nothing. Such an append model does not start for that change. Every other model does: a run too many leaves the same rows. A run that failed wrote nothing, so its change is tried once more in the copy.
- **Who ends it.** The next write to that input, because the count then differs. A good run that a person or a schedule starts, or one of a model it reads that goes downstream; one that fails does not. A new version of the model does not end it, and nor does a rollback: neither says anything of the rows. Until then its status is Stale, and the model, its pipeline and its table say why (`heldSinceCopy`).
- **A person is told where the copy ends.** The report of a clone and of an import names these models (`heldModels`). A plain run adds every row that the SELECT gives, so the advice is a full refresh, which the console offers for an append model for this reason.
- **Copies older than this record.** Its migration finds them by `workspace_clone`, and by the entry `tenant.imported` of the audit log. Their append models with no good run since start for nothing that is there at the update. The background step takes the counts (`settleCopied`), because a migration cannot read a tenant's own database. An import whose entry is deleted is not found.
- **The counts are kept by the ID of the input's table.** A renamed input keeps its count. One that is deleted and made again counts from the start, and its count is never taken for the old one.
- **A copy of a copy** takes over what the first one knew and did not know. Deleting the model, the workspace or the tenant deletes the record.
- **It is a table, not a part of the trigger.** A model can get its trigger after the copy was made, and it must not repeat its rows then.
- **Retention keeps the runs that say how a model stands.** The last good run of a model says what it read, so it is not deleted with old runs, and nor is the last run that ended.
