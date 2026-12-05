# Decision 0016: a worker lands a model run's rows in a staging table, and the platform writes them in one transaction

Status: **proposed**, 2026-12-05. For the owner to accept.
Date: 2026-12-05.
Prompted by: #508, part of 0.11.0 (#413). Code models (#509, decision 0017) and extracts on workers (#510, decision 0018) both land their rows this way. Built by #515.
Builds on: decision 0012 (a model's write), decision 0014 (model runs and their records). Changes neither.

## Summary

A code model or an extract runs on the tenant's worker and gives rows: thousands for a small extract, up to `MODEL_ROWS_MOST` (1,000,000) for a first load. The platform must write them as it writes a SQL model's result: one transaction, the write mode, the tests inside it, one change mark and one event, and the previous rows kept when anything fails.

1. **A landing session** is opened for one attempt of one model run. It is bound to the run, the attempt, the derived table and the columns the table has when it opens. It ends in a **commit**, which hands the rows to the write, or is dropped: by an abort, a failed chunk, or the attempt ending.
2. **Chunks wait in an unlogged staging table** in the database the derived table is in, one table for each session, typed by the derived table's columns. The control plane copies each chunk into it with `COPY … FROM STDIN` as it arrives, in a transaction of its own.
3. **A chunk is gzipped CSV with a header row**, at most 10,000 rows or 4 MB before compression, as the worker SDK makes it. Postgres checks every value against its column as the chunk is copied, and a value that will not fit fails the chunk with its line and column.
4. **A chunk is `(session, sequence)`, and is taken once.** A chunk sent again is answered "already taken". A retried attempt starts a new session; the old one is dropped.
5. **The write is decision 0012's write**, on the model pool, with `vx_m` reading the staging table in place of a checked SELECT. The same claim, lock, modes, tests, counts, change mark and `platform/table-changed` event.
6. **Commit returns at once.** The write is put on the `models` queue and run by the control plane, as a SQL model's run is (decision 0014 §3). The worker's attempt is then done.
7. **Clean-up** is a background step that drops every staging table whose session is over, on every data store.

## Context

| Fact | Evidence |
| --- | --- |
| The one way a worker writes rows today is `POST /worker/runs/:id/data`: 1,000 rows and 8 MB a call | `routes/worker.ts:943-1010` (`DATA_BODY_LIMIT` `:134`, "Insert between 1 and 1,000 rows at a time." `:1009`) |
| Each call is its own transaction | `withData`, `kernel/data/rows.ts:230-272` |
| The object store puts and gets whole buffers: no streams, no multipart | `apps/control-plane/src/storage.ts:12-22` |
| A model's write is one transaction on the model pool: claim with `build`, timeouts, `pg_try_advisory_xact_lock` on the table, the insert from `vx_m`, the tests, then a row in `data_model_write` | `kernel/data/model-run.ts:338-345` (`vx_m`), `:429-540` (`write`), `:647` (`runTest`) |
| The data role may not create tables in a workspace schema; the owner role creates every table | `packages/db/src/datastore.ts:395-430` |
| Postgres refuses `COPY FROM` into a table with row-level security for anyone it applies to (`0A000`, "COPY FROM not supported with row-level security") | measured, below |
| `temp_file_limit` (`MODEL_TEMP_FILE_LIMIT_MB`) bounds sorts and hashes, and not temporary tables | Postgres documentation, `temp_file_limit` |
| Workers reach the control plane and never the tenant's database or the object store | `deploy/image/volvel-worker-host:6-11` |
| A worker's script calls the control plane through its worker process, as JSON messages | `packages/worker/src/runner.ts:23-41`, `context.ts:290-319` (`allowedCall`) |

### What was measured

On the dev Postgres (18.6, `shared_buffers` 128 MB, `max_wal_size` 1 GB) in a database of its own, with the platform's layout copied: the `vx` schema, `vx.uuid7()` as `datastore.ts` makes it, a login role standing for the data role, a derived table of 12 declared columns (bigint, three texts, numeric, integer, timestamptz, date, boolean, a text with commas and quotes, double, jsonb) with its primary key, one index, write rules that let in only the claim whose `build` is the table, and the change trigger. The table held 1,000,000 previous rows; each run replaced them with 1,000,000 new ones. A stand-in control plane (Node 24, `pg` and `pg-copy-streams`) took chunks over HTTP from a stand-in worker and wrote them as `write()` does: as the data role, the claim set, the advisory lock, `delete`, then `insert … select vx.uuid7(), vx_m.<c>::<type> … from (… limit 1000001) as vx_m`, a not-null and a unique test, and the `data_model_write` row. The object store was the dev SeaweedFS. WAL was counted per connection (`pg_stat_get_backend_wal`), so other databases on the same server did not count.

The machine was shared with other work, so times varied by up to two to one between runs of the same thing. Every figure is given as the range seen.

1,000,000 rows were 155 MB as CSV and 19.6 MB gzipped (100 chunks of 10,000 rows, 196 KB each).

| | Staging table (way 1) | Files in the object store (way 2) |
| --- | --- | --- |
| Landing, first chunk to last, one chunk at a time | 3.6 to 8.0 s | 0.8 to 1.7 s |
| Landing, four chunks at a time | 1.8 s | 1.3 s |
| `COPY` of the 100 chunks inside the write's transaction | none | 4.3 to 6.9 s |
| The write's transaction (delete, insert, tests, commit) | 15 to 46 s | 40 to 50 s |
| Insert of 1,000,000 rows from the staged rows | 15 to 40 s | 28 to 37 s |
| WAL while landing | 0.03 to 0.06 MB (the table's creation and the chunk ledger) | none |
| WAL of the write | 663 to 673 MB | 663 to 664 MB |
| Data store disk while landing | 182 MB (the staging table) | none |
| Data store disk during the write | 182 MB staging, plus the derived table's new rows | 182 MB temporary table, plus the derived table's new rows |
| Object store | none | 19.6 MB, 100 objects |
| Control plane, largest resident size (Node's own is about 85 MB) | 123 to 132 MB | 101 to 133 MB |
| What a reader of the derived table saw, every 250 ms | the 1,000,000 previous rows, until commit | the same |

- **The write's cost is the insert, and it is the same both ways.** About 660 MB of WAL for 1,000,000 rows of 12 columns and two indexes, whichever way the rows waited. A SQL model writing the same rows pays the same.
- **The files way moves the `COPY` into the write's transaction**: 4 to 7 s more holding a model connection, the table's lock and the deleted rows.
- **Readers never saw a half-written table**, nor an empty one, in either way: 64 to 190 reads per run, all of the previous rows until commit. Readers slowed while the write ran (worst read 0.6 to 3.6 s), from the machine's load; no reader waited on a lock.
- **Chunk size.** 1,000-row chunks (1,000 calls) took 19.4 s to land; 10,000-row chunks 3.6 to 8.0 s; 50,000-row chunks 8.0 s. Past 10,000 rows a chunk gains nothing and holds more memory.
- **JSON lines** in place of CSV, staged as one `jsonb` column and taken apart in the write: 273 MB before compression and 23 MB after, 19.5 s to land, and a staging table of 409 MB, more than twice the CSV's.
- **Today's path**, for comparison (1,000 rows a call as JSON, one `insert … values` with parameters and one transaction each, into an empty table of the same columns): 116 s for 1,000,000 rows, 155 MB sent uncompressed, the control plane at 256 MB resident. Every call commits as it goes, so a failure halfway leaves half a table.
- **A test that fails** (forced, after the insert) rolled the write back: readers saw the 1,000,000 previous rows throughout and after. The rolled-back insert left 1,000,000 dead rows in the derived table until vacuum, as a SQL model's failed write does.

**What Postgres says to a bad value**, copying into a typed staging table with `header match`:

- `22P02: invalid input syntax for type bigint: "abc"`, where `COPY …, line 3, column c_order_no: "abc"`.
- `22003: numeric field overflow`, where `line 2, column c_amount: "99999999999.5"`.
- `22P02: invalid input syntax for type json`, where `line 2, column c_meta: "{nope"`.
- A header in another order: `22P04: column name mismatch in header line field 1: got "c_amount", expected "c_order_no"`.
- A row with one value too many: `22P04: extra data after last expected column`.
- The data role copying into a table with row-level security: `0A000: COPY FROM not supported with row-level security`.

**What a crash leaves.** The stand-in control plane was killed (`SIGKILL`) halfway through landing and 1.5 s into the write, each way:

| Killed | Staging table (way 1) | Files (way 2) |
| --- | --- | --- |
| Halfway through landing | The staging table with 49 of 100 chunks, and their 49 ledger rows. The derived table as it was | 49 of 100 objects. The derived table as it was |
| During the write | The staging table, whole. The write rolled back when its connection closed: the derived table as it was | All 100 objects. The temporary table went with the connection. The derived table as it was |

In both ways the derived table was never touched until the write committed. What is left is the session's staged rows, in one place: a table in the data store, or objects in the bucket. Either needs a sweep.

## Decision

### 1. A landing session

- **Opened** by the worker when its attempt starts to give rows: `POST …/landing` with the attempt. One session for each attempt; asked again, the same one is returned. The control plane makes a `landing_session` row in the platform database: the model run, the attempt, the data store, the derived table's catalog ID, the columns as they are now (name, physical name, Postgres type), its status (`open`, `committed`, `failed`, `dropped`), and its counts.
- **Bound to** one model run, one attempt and one derived table. A chunk or a commit for an attempt that is no longer running is refused (`409`), as every worker call of an ended attempt is (`activeRun`, `kernel/execution/runs.ts:725`).
- **Ended** by:
  - a **commit**, which checks that chunks 1 to *n* are all taken and that the rows the worker counted are the rows staged, and hands the session to the write (section 5);
  - an **abort** from the worker (its code threw), or a **cancel** of the model run;
  - a **chunk that failed** (a value that will not fit, a wrong header): the session fails, with the chunk, the line and the column, and the model run fails with them;
  - the **attempt ending** another way: its lease lapsed, the worker died, the job was given to another worker.

### 2. Where chunks wait: an unlogged staging table

- One table for each session, `vx_landing.s_<session>`, in the database the derived table is in: the platform database for a tenant on the shared store, the tenant's own for a dedicated one. The write must read it in its own transaction, so it cannot be anywhere else.
- **Unlogged**, so landing writes no WAL. Its columns are the derived table's, with their Postgres types, in their order, so Postgres checks each value as it is copied.
- The schema `vx_landing` is made by the data store's set-up (`datastore.ts`, beside `vx`), owned by the owner role, with `usage` for the data role and nothing for `public`.
- **The owner role creates the table and copies into it.** `COPY FROM` is refused to a role that row-level security applies to, and the data role may not create tables. Only the platform writes into it, from the chunks it was sent; no SQL a tenant wrote reaches it.
- **Only the run's claim reads it.** The table has row-level security with one rule, for the data role, for reading: `(select vx.claim()) ->> 'build' = '<derived table ID>'`. The data role is granted `select` on it and nothing else. A script, a person or another model's run, all on the same data role in the shared store, read nothing from it.
- A **ledger** of the chunks taken, `vx_landing.chunk (session, sequence, rows, bytes)`, sits beside the staging tables, also unlogged. A chunk's ledger row and its rows are written in one transaction, so a chunk is either wholly staged and counted or not at all.
- **An unlogged table is emptied when Postgres restarts after a crash**, and is empty on a standby promoted after a failover. The ledger empties with it. The commit compares the ledger with the session's counts in the platform database, and a difference fails the run: *"The rows landed for this run were lost when the database restarted. Nothing was written. Run it again."* The run's retry policy (decision 0017) may try it again.

### 3. A chunk

- **Gzipped CSV** (`Content-Type: text/csv`, `Content-Encoding: gzip`), Postgres's CSV: `,` between values, `"` to quote, an unquoted empty value for null and `""` for an empty text. The first line is the header, the derived table's column names, and Postgres checks it (`header match`, Postgres 15 and later).
- **Values** are written as Postgres reads them: numbers as text (a `bigint` past 2⁵³ as its digits), `true` and `false`, dates and times in ISO 8601 with their offset, `jsonb` as JSON text. The worker SDK writes them from the declared columns; the code never writes CSV.
- **At most 10,000 rows, or 4 MB before compression**, whichever comes first: the SDK cuts chunks there. The control plane takes a body of at most 8 MB (`DATA_BODY_LIMIT`, as the data route) and stops a chunk that inflates past 32 MB.
- **Who checks values.** Postgres, as it copies the chunk into the typed staging table: the same casts as 0.10's `::type`, earlier. A value that will not fit fails the chunk with Postgres's words, its column, and the row's number in the run (the rows of the chunks before it, plus its line). The worker may check rows against its declared schema first, for better words (decision 0017's to say), but Postgres is the one that decides.
- Not NDJSON: Postgres cannot copy it into typed columns, so it is staged as `jsonb` and taken apart in the write. That measured twice the disk and five times the landing time, and its errors come at the write, without a line. JSON that is landed to be flattened later is a `jsonb` column of a derived table (#518), written as CSV like any other value.
- Not Postgres's binary `COPY`: the worker would encode each type in Postgres's own format, a bad value would not be found until Postgres read it, and gzipped CSV is already an eighth of its size.

### 4. Taking a chunk once, and a retried attempt

- **A chunk is `PUT …/landing/<session>/chunks/<sequence>`**, with sequences 1, 2, 3 and so on, in any order and up to four at a time.
- **A chunk sent again is taken once.** Its ledger row is inserted with `on conflict do nothing` in the transaction that copies it; when the row was already there, the body is read and dropped, and the answer is `200 {"taken": false}`. Measured: a chunk sent again was not staged twice.
- **The SDK sends a chunk again** after a network failure, a `5xx` or a `429`, with the same sequence, so a chunk whose answer was lost is never staged twice.
- **A retried attempt starts a new session.** A code model's rows are not the same on every attempt (an API's answer changes, a clock moves), so the rows of two attempts must never be mixed. The old session is dropped when its attempt ends. The model run records each attempt's session, its chunks and rows, and why it ended.

### 5. The write from staging

The write is `write()` in `kernel/data/model-run.ts`, with one change: what `vx_m` reads.

- `prepare` takes the session instead of a SELECT: no `checkQuery` (there is no tenant SQL), the columns from the session, the source `(select * from vx_landing.s_<session> limit <most + 1>) as vx_m`. The casts to each column's type stay; they are free when the types are the same.
- **The same claim** (`build` is the derived table), **the same lock** (`pg_try_advisory_xact_lock` on the table), the same timeouts, `delete` for a replace, `on conflict` for a merge, the same tests in the same transaction, the same counts, the same `data_model_write` row, change mark and one `platform/table-changed` event after commit. A key that a merge's rows repeat is found by the same `repeatedKeys`, over the staging table.
- **Rows given** are the rows staged. **Rows read** are none: a code model's inputs are counted by what its code read (decision 0017).
- **The columns changed between the session and the write** (a deploy came between): the write fails with "columns_changed", in the words a SQL model's run uses, and nothing is written.
- **Commit answers `202` at once**, and the write is put on the `models` queue as a SQL model's run is (decision 0014 §3), under the workspace's model limit, on the model pool. The worker is then free. A write of 1,000,000 rows took 15 to 46 s here, and may take up to `MODEL_STATEMENT_TIMEOUT_MS`; a worker must not hold a request open for it.
- After the write commits or rolls back, the staging table is dropped. A write that failed its tests is not tried again from the same rows: the run ended as `tests_failed`, as a SQL model's does.

### 6. Limits and back-pressure

| Setting | Default | What it bounds |
| --- | --- | --- |
| `MODEL_ROWS_MOST` (exists) | 1,000,000 | Rows one session may stage. Counted from each `COPY`'s own count, as chunks arrive. The chunk that passes it fails the session, naming the setting, before anything is written |
| `LANDING_SESSION_MB_MOST` | 2,048 | Megabytes of CSV one session may stage, before compression. A row cap alone would let a million wide rows fill the data store's disk |
| `LANDING_POOL_SIZE` | 2 | Owner connections for copying chunks, per data store and per replica, made lazily, as the model pool is. Chunks never take a connection a row request or a deploy needs |
| (fixed) | 8 MB a body, 32 MB inflated, 10,000 rows | One chunk |

- **Sessions a workspace may have open** need no limit of their own: a session belongs to a model run that is running, and those are already bounded by `MODEL_RUNS_AT_ONCE` (decision 0014 §4).
- **"Wait"** is `429` with `Retry-After: 1`, when a replica's landing connections are all copying. The SDK waits and sends the chunk again. A replica never queues chunk bodies in memory: a chunk is streamed from the request through gunzip into `COPY`, and measured at most about 50 MB of the control plane's memory with four chunks at a time.

### 7. Clean-up

A background step, **landing**, on every replica, each minute:

- drops the staging table, and the ledger rows, of each session that is `committed`, `failed` or `dropped`, and of each `open` session whose attempt is no longer running;
- drops any `vx_landing.s_…` table that has no session row and is more than an hour old (a replica that died between creating the table and recording the session);
- does so for every data store that has a session, the dedicated ones too, under an advisory lock per store, as the change marks' fold does.

Session rows are kept with their model run, and go when its retention takes it. There is no retention of staged rows: they live as long as their session.

### 8. The protocol and the SDK

Under the job a worker holds for the model run (decision 0017 says whether a code model's job is a run or a task, and an extract's is decision 0018's), with the attempt:

| Route | Does |
| --- | --- |
| `POST …/landing` | Opens the attempt's session, or returns it. Answers the session, the columns in order with their types, and the limits |
| `PUT …/landing/<session>/chunks/<sequence>` | Stages one chunk. `200 {"taken": true, "rows": n}`, or `{"taken": false}` when it already was. `400` with the chunk, line, column and Postgres's words, and the session fails. `409` when the attempt has ended. `413` past a limit. `429` to wait |
| `POST …/landing/<session>/commit` | `{"chunks": n, "rows": n}`. `202`, and the write is queued. `409` when chunks are missing or the rows differ |
| `POST …/landing/<session>/abort` | `{"reason": "…"}`. The session is dropped |

The worker's `allowedCall` (`packages/worker/src/context.ts:290`) lets the runner reach these and no more. A chunk is bytes: the runner process makes the CSV and gzips it, and the worker sends it on, so the message between them carries a buffer, not JSON.

In the SDK the code never sees a chunk. A code model returns or yields rows; the SDK writes them in the declared columns' order, cuts chunks, sends up to four at a time, waits on `429`, sends a chunk again on a failure, and commits when the rows end. An extract's reader (decision 0018) gives its rows to the same writer. The exact names (`ctx.land(rows)`, an `AsyncIterable` returned from `run`) are decision 0017's.

## Consequences

- One write for every kind of model. Code models and extracts get replace, append, merge, tests, counts, the change mark and the event from the code SQL models already run; only `prepare` gains a second source.
- A first load of a million rows costs the data store about the size of the rows on disk while it lands (182 MB for 12 columns here), and no WAL, until the write, which costs what a SQL model's write of the same rows costs.
- The object store is not on a model's path, and `storage.ts` does not need streams or multipart for it.
- A failure at any step leaves the derived table as it was. What it leaves behind is one table in the data store, which the landing step drops.
- Each data store gains a schema, `vx_landing`, and a ledger. Export, clone and restore skip it, as they skip `data_model_write` (`INSTANCE_TABLES`, `kernel/tenancy/tables.ts:493`). The platform's `landing_session` is a tenant's table (`OWNED_TABLES`, `:38`), never exported.
- The `POST /worker/runs/:id/data` route is unchanged. Its 1,000 rows become a named constant.

## Rejected

| Alternative | Why not |
| --- | --- |
| Files in the object store, copied into a temporary table in the write's transaction (way 2) | The `COPY` of every chunk (4 to 7 s for a million rows) runs inside the write, holding a model connection, the table's lock and the deleted rows that much longer. The object store and a streamed download become part of every model's write. A bad value is found only at the write, after the worker is gone, without the chunk's line. A temporary table is not bounded by `MODEL_TEMP_FILE_LIMIT_MB`. It saves the data store's disk only while landing: the temporary table takes the same space at the write. It does land faster (0.8 to 1.7 s against 1.8 to 8 s) |
| A logged staging table | It writes every row to the WAL twice, once to stage and once to write, and the staged rows need no durability: a crash ends the attempt anyway |
| A temporary table for the session | It lives only as long as one connection. A session spans many requests, to any replica |
| Staging rows as `jsonb` (NDJSON) | Twice the disk, five times the landing time, and values checked only at the write (measured above) |
| Postgres's binary `COPY` format | The worker would encode Postgres's types itself; errors only at the write; gzipped CSV is small enough |
| Writing each chunk straight into the derived table, in a transaction kept open across requests | A transaction held open for minutes, across requests and replicas, with the deleted rows of a replace and the table's lock, and lost when a replica restarts |
| Many calls of today's data route | 1,000 transactions for a million rows, and a failure halfway leaves half a table: what the 0.10 write was built to never do |
| Resuming a session in a retried attempt | A code model's rows may differ between attempts. Mixing them would write a table no single run gave |
| The worker writes into the data store itself | Workers reach only the control plane (`volvel-worker-host:6-11`), and the platform writes (decision 0012) |
| Holding the commit request open until the write ends | The write may take minutes, and a worker would hold a request and a slot for it |

## Open for the owner

1. **The defaults.** Recommended: chunks of at most 10,000 rows or 4 MB before compression; 8 MB a body and 32 MB inflated; `LANDING_SESSION_MB_MOST` 2,048; `LANDING_POOL_SIZE` 2; four chunks in flight from the SDK; `429` with `Retry-After: 1`.
2. **The lease.** Recommended: a session lives as long as its attempt, with no clock of its own; the attempt's own heartbeat and lease decide when it is over, and the landing step drops it within a minute after. The alternative is an idle limit of its own (say 10 minutes without a chunk), which would end a session whose code is still working out its next rows.
3. **A write that fails is not tried again from the staged rows.** Recommended as written: the run fails as a SQL model's does, and a new run lands its rows again. The alternative keeps the staged rows for a while so that "Retry" after, say, a lock timeout skips the landing; it adds a retention and a second way to retry.
