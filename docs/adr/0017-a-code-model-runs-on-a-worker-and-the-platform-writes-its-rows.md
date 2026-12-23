# Decision 0017: a code model is a model whose rows come from TypeScript run on the tenant's worker, and the platform writes them

Status: **accepted**, 2026-12-06, with a preview of a draft in 0.11 (section 8; the owner's decisions are at the end).
Date: 2026-12-05.
Prompted by: #509, part of 0.11.0 (#413). Built by #516 (the kind), #517 (the runs) and #526 (the console).
Answers, for code models, decision 0001's `preview` ("later") row: a preview is a run of the draft, with its calls to outside services made (section 8).
Builds on: decision 0001 (the execution boundary), 0012 (a model's write), 0013 (a derived table), 0014 (model runs), and decision 0016 (bulk landing, accepted), whose landing session this record uses and does not define. Decision 0018 (extracts on workers) shares its landing path and its type map.

## Summary

A SQL model can only read the workspace's tables. Rows that come from an API, a file or a calculation SQL cannot express need code. A **code model** is TypeScript that yields rows. The tenant's worker runs it, as it runs a script; the platform writes its rows into the model's derived table exactly as it writes a SQL model's result: the same modes, tests, records, change mark and event, and one run of a model at a time.

1. **One kind, two languages.** A code model is a `model` with `language: typescript`, an `entry` and a declared `output`, in place of `sql`. Exactly one of the two. Everything else a model has is shared.
2. **Its columns are its declared output.** Written in zod, turned into JSON Schema by the build (repository) or by a worker's `describe` task when the code is saved (console), and kept on the manifest. Deploy makes the derived table from it through one type map, with no worker and no SELECT.
3. **It declares what it reads**: `reads` for the graph, order and "inputs changed"; tables through a read-only `ctx.table`; connections, secrets, variables and data sources as a script declares them. It never writes a table.
4. **Its run is a script run of the model**: a `run` row bound to the model run, on the worker queue of its pool. The worker runs the code and lands the rows (decision 0016); the commit queues decision 0012's write on the control plane. Logs, time and memory caps, heartbeat, cancel and the dead-letter path are a run's.
5. **A retried attempt starts again** from nothing, with a new landing session. Retries are off by default, as for scripts.
6. **Rows are checked twice**: against the declared output in the runner, for words that name the row and the field; then by Postgres as each chunk is copied, which decides.
7. **A preview of a draft** runs it for real on a worker, up to 100 rows and 60 seconds. Its rows come back to the editor only: nothing is landed and no table is written. The editor says plainly that the code's calls to outside services are made.
8. **Words.** "Model" stays the resource. "SQL model" and "code model" where the language matters.

## Context

| Fact | Evidence |
| --- | --- |
| The model kind is SQL only: `required: ["sql"]`, and its columns are described by Postgres from the SELECT | `packages/manifest/src/kinds.ts:1708`, `:1929`; `kernel/data/derived.ts:156` (`describe`), `:192` (`derivedBody`) |
| `defineModel` exists, for SQL models | `packages/sdk/src/index.ts:713` |
| `defineScript` turns its zod `input` and `output` into JSON Schema at build, in the repository's own process | `packages/sdk/src/index.ts:316-345` (`orderedJsonSchema`) |
| A console script's schemas are read from its code by a worker's `describe` task when it is saved, and written onto the draft | `kernel/authoring.ts:1168` (`deriveSchemas`), `:1237`; `packages/compose/src/index.ts:113-155` (`__vx_describe`) |
| A console resource with code is kept as `<path>.<kind>.yaml` beside `<path>.<kind>.ts` | `packages/manifest/src/files.ts:21-24`, `CODE_KINDS` `:100` |
| A trigger source is run as a script run, its manifest put in a script's shape | `kernel/execution/runs.ts:129` (`asScript`), `:153` (`runnable`) |
| A flow step's run is a `run` row bound to its flow run, and the run log leaves it out | `runs.ts:454` (`flow_run_id`), `routes/operations.ts:188` |
| A run's process has a memory cap and a time limit, its logs are masked of what it was served, and a run whose worker stops answering is failed by the dead-letter path | `packages/worker/src/worker.ts:216` (`--max-old-space-size`), `runs.ts:1038` (`reapDeadRuns`) |
| A script's table calls go through `POST /worker/runs/:id/data`, for tables it declared, read and write, 1,000 rows a call | `routes/worker.ts:943-1107`, `pinned` `:238` |
| The runner and the worker talk over IPC with Node's default (JSON) serialization | `packages/worker/src/worker.ts:216-220`, `runner.ts:23-41` |
| A model run is queued on `models`, one at a time per model, under the workspace's model limit | `kernel/pipelines.ts:312-342` |
| ADR 0014: "Code models (0.11.0) will be model runs whose work goes to a worker's queue instead of the `models` queue. Order, records, triggers and the run log stay as they are." | `docs/adr/0014-models-run-on-a-runner-of-their-own.md:104` |

### What was tried

A throwaway prototype, on the branch `spike/509-code-model-prototype` (`spikes/509/`, never merged), built on #508's.

- **The kind and the SDK**, patched: `modelKind` took `language`, `entry`, `output`, `reads`, `uses`, `worker`, `timeoutSeconds` and `memoryMb`, with `oneOf: [{required: [sql]}, {required: [entry, output]}]`; `defineModel` took `output` and `run`; `checkModels` took a code model's inputs from `reads` and its columns from `output`. About 25 lines in the check.
- **`volvel build`**, unchanged, built a repository with one code model (`shop/orders-feed`, eight declared columns, two tests): the manifest carried `language: typescript`, `entry: "ordersFeed"` and the output's JSON Schema with `x-order`. The bundle was 759 KB with the SDK.
- **A stand-in worker** wrote the bundle to a file and forked a stand-in runner, as `worker.ts` does. The runner imported the bundle, read the output's schema from the code (2 ms; the same as the build's, `x-order` aside), ran `rows(ctx)`, answered `ctx.variable` through the worker, wrote CSV in the declared columns, gzipped chunks of 10,000 rows, and passed each to the worker as bytes (`serialization: "advanced"`), at most four in flight.
- **A stand-in control plane** (#508's, made general): the landing routes of decision 0016 under the run's attempt, the staging table typed by the columns the output gave, commit answering `202`, then decision 0012's write as the data role with the claim, the lock, `delete`, the insert from staging, the model's two tests and the `data_model_write` row.
- On the dev Postgres 18, in a database of its own (dropped after). The machine was shared with other work.

| | 100,000 rows | 1,000,000 rows |
| --- | --- | --- |
| The code yielding, checking, writing CSV and gzipping, in the runner | 0.59 s without the check, 0.75 to 0.99 s with it | 8.3 s with it |
| Of which: checking each row against `output` (zod `safeParse`) | 62 to 72 ms | 478 ms |
| Of which: writing CSV / gzip | 178 to 204 ms / 87 to 95 ms | 1,694 ms / 883 ms |
| CSV / sent gzipped | 10.7 MB / 1.47 MB, 10 chunks | 108 MB / 14.7 MB, 100 chunks |
| Runner's resident memory | 126 to 148 MB | 211 MB |
| First chunk to commit | 0.64 to 1.04 s | 8.3 s |
| The queued write (delete, insert, tests, commit) | 3.0 to 7.0 s | 53 s (shared machine) |

What each case left:

- **Rows that pass:** 100,000 previous rows replaced by 100,000 new ones; both tests passed; no staging table left.
- **A test that fails** (the code gave one `order_no` twice): `tests_failed`, `unique` failing 1. A reader saw the 100,000 previous rows before and after.
- **A value that does not fit** (the code gave `amount: "12,50"` at row 25,003):
  - with the check in the runner: *"Row 25003 does not match the model's output: `amount` Invalid input: expected number, received string."*, before any chunk of it was sent;
  - without it: Postgres refused chunk 3, *"invalid input syntax for type double precision: "12,50" (COPY …, line 5004, column amount: "12,50")"*. Line 5,004 of chunk 3, less the header, is row 25,003, as decision 0016 §3 counts it.
  - Either way the run failed and the table kept its rows.
- **A worker that dies halfway** (the runner killed at chunk 6): the attempt was lost; a second attempt opened a new session, which dropped the first one's staging table, and wrote 100,000 rows. Nothing of the first attempt was written.

**What zod's JSON Schema says**, for the types a tenant would reach for (`z.toJSONSchema`, `io: "output"`, as the SDK and `__vx_describe` call it):

| zod | JSON Schema |
| --- | --- |
| `z.number().int()`, `z.int()` | `{"type":"integer","minimum":…,"maximum":…}` |
| `z.number()` | `{"type":"number"}` |
| `z.string()`, `z.enum([…])` | `{"type":"string"}`, with `enum` |
| `z.iso.datetime()`, `z.iso.date()`, `z.uuid()` | `{"type":"string","format":"date-time"}`, `"date"`, `"uuid"` |
| `.nullable()` | `{"type":["string","null"]}` or `{"anyOf":[…,{"type":"null"}]}` (both seen) |
| `z.object`, `z.array`, `z.record` | `"object"`, `"array"` |
| `z.date()`, `z.bigint()`, `z.coerce.date()`, `z.unknown()` | `{}`, all four alike; without `unrepresentable: "any"`, *"Date cannot be represented in JSON Schema"* |

## Decision

### 1. The manifest: one kind, `language: typescript`

A code model is a `model`. The graph, the run records, the routes, the permissions (`model_run:*`), the console's pipeline pages and `checkModels` all know `model`; a second kind would fork each of them.

- **`language`**: `sql` (left out) or `typescript`.
- **`entry`** and **`output`** in place of `sql`. The schema says exactly one: `oneOf: [{required: [sql]}, {required: [entry, output]}]`, and `sql` beside `entry` is refused on its line.
- **Shared with a SQL model**: `description`, `writeMode`, `mergeKey`, `columns` (notes), `display`, `rules`, `indexes`, `triggers`, `freshness`, `tests`, `renamedFrom`. A merge key, a test's columns, a note and `display` must name columns of the output, checked by the same `describedColumnProblems` (`packages/sql/src/models.ts:454`) with the output's names.
- **Only a code model's**:
  - `reads`: the tables and derived tables its code reads, by path (section 3);
  - `uses`: `connections`, `connectionGroups`, `secrets`, `variables` and `sources`, as a script's;
  - `worker`: its pool, as a script's;
  - `timeoutSeconds` (default 900, at most 3,600), `memoryMb` (default 512) and `retries` (default none), as a script's.
- **In the repository, in code:**

  ```ts
  export const ordersFeed = defineModel({
    path: "shop/orders-feed",
    output: z.object({ order_no: z.int(), amount: z.number(), ordered_at: z.iso.datetime() }),
    reads: [customers],
    connections: [shop],
    writeMode: "merge",
    mergeKey: ["order_no"],
    tests: [{ type: "unique", columns: ["order_no"] }],
    async *run(ctx) {
      for await (const page of ctx.connection("shop").pages("/orders")) yield* page;
    },
  });
  ```

  `run` may yield rows one at a time (an async iterable, the way to give many), return an iterable, or return a promise of an array. The build writes `language: typescript`, the export's name as `entry` and the output's JSON Schema, as `defineScript` does.
- **In the console, and in a repository's `platform/` folder:** `<path>.model.yaml` (the settings, `language: typescript`) beside `<path>.model.ts` (the code), as a console script is kept. The `.ts` exports `output` and a default function that yields rows. A typescript model joins `CODE_KINDS` (`files.ts:100`); a SQL model stays one YAML file.

### 2. The declared output becomes the derived table's columns

- **Where the schema is read.** In the repository, by the build, from the definition's zod (no worker). In the console, by a worker's `describe` task when the code is saved, as `deriveSchemas` does for a script, written onto the draft with `schemaSource: code`. So **deploy never waits on a worker** for a code model: the schema is on the manifest. This differs from an extract, whose source must be described at deploy (decision 0018 §5).
- **One type map.** The output's properties, in their declared order (`x-order`), become columns through the JSON Schema half of the one map of decision 0018 §6, in `@volvel/manifest`:

  | JSON Schema | Column type |
  | --- | --- |
  | `integer` | integer (`bigint`) |
  | `number` | number (`double precision`) |
  | `string` with `format` `date-time` / `date` / `uuid` | timestamp / date / uuid |
  | any other `string`, `enum` | text |
  | `boolean` | boolean |
  | `object`, `array`, or a union of more than one type | json |
  | `null` beside one type (`["string","null"]` or `anyOf`) | that type |
  | `{}` | refused at build |

- **Dates and bigints.** zod writes `z.date()`, `z.bigint()` and `z.unknown()` as `{}`, and they cannot be told apart. The SDK's JSON Schema writer (one function, used by `defineModel`, `defineScript` and `__vx_describe`) writes `z.date()` as `{"type":"string","format":"date-time"}` and `z.bigint()` as `{"type":"integer"}`, and the runner writes a `Date` as ISO 8601 and a `bigint` as its digits. Any other `{}` is refused at build: *"`payload` declares no type a column can hold. Declare it as a number, a string, a boolean, z.iso.datetime(), z.iso.date(), z.uuid(), an object or an array."*
- **Required is not "not null".** Every column may be empty, as a SQL model's are; a `not_null` test says otherwise.
- **Changes between deploys** are a derived table's (decision 0013): added, widened, or retired and added again.

### 3. What a code model reads, and what it may not do

- **`reads`** gives its inputs to the graph (`checkModels`), so order, "run + downstream", Blocked and "inputs changed" work as for SQL models. Each input's change mark is recorded when its run starts, as `prepare` does.
- **`ctx.table(path)`**: read only, for a path in `reads`: `find`, `get` and `aggregate`. It reads as the workspace, every row, as a model reads (owner, 0.10). A path not in `reads` is refused: *"Declare it in `reads` to read it."* Each page is a request of its own, so a code model reading a table that changes as it reads may see a row moved between pages; for a consistent copy, a SQL model reads it.
- **Data sources** through `uses.sources`, by the script's proxy, unchanged in 0.11 (decision 0018 §7). A large source table is an extract model's (decision 0018), which a code model then reads.
- **Connections, secrets and variables**, as a script's.
- **Never**: an insert, update or delete of any table, `as` a person, events and files. The worker refuses them (`allowedCall`) and the control plane refuses them for a model's run. Rows reach a table only by being yielded.
- **Rows read** on the model run's record are what `ctx.table` returned, per input. **Rows given** are the rows staged.

### 4. The run: a script run of the model

- **A `run`, not a task.** A code model is the tenant's code with a run's needs: logs, served secrets masked, connections, the heartbeat, the time limit and the memory cap, cancel, retries and the dead-letter path. Decision 0018 made an extract a task because it is the platform's code with one narrow route; a code model is the opposite. A trigger source is already run this way (`asScript`), and a flow's step run is a `run` bound to its flow run.
- **The records.** `run.model_run_id` binds the run to its model run, and the run log leaves it out (`model_run_id is null` beside `flow_run_id is null`), so a start shows once, as a model run. `model_run.run_id` names the run, so the model run's page shows its logs.
- **When its turn comes** (`advancePipelineRun`, `pipelines.ts:335`), a code model's run is started on the worker queue of its pool, not on `models`, under the same lock and "one run of a model at a time". It is counted in a group per workspace with the workspace's model limit, so at most that many code models are on workers at once, beside the SQL writes.
- **Waiting for a worker**: the model run is `queued`, said as *"Waiting for a worker"* (of the pool, if it names one). After 10 minutes with no worker it fails: *"No worker of the default pool took this run in 10 minutes. Start a worker, or check the pool's name."* Its downstream models are Blocked, as for any failure.
  - *Amended 2026-12-22 (#1065).* The 10 minutes count from when a worker of its pool was last heard from, not from when the run was made. A run behind the workspace's limit, or behind a busy worker, waits for its turn however long that takes. An extract's read follows the same rule, for a worker that reads its connector. A preview still waits 30 seconds: a person is watching.
- **On the worker.** The job is a run whose `script` is the model's entry, with `model: true`. `runnable()` puts a typescript model in a script's shape, as `asScript` does a trigger source. The runner iterates the code's rows, checks each (section 6), writes CSV in the declared columns, cuts and gzips chunks, and hands each to the worker as bytes; the worker sends them to the landing routes (decision 0016 §8) under `/worker/runs/:id/landing`. The runner's IPC is forked with `serialization: "advanced"`, so a chunk crosses as a buffer, not as JSON.
- **The end of the attempt** is the landing commit. Commit answers `202` and queues decision 0012's write on `models`; the run ends `succeeded` with `{chunks, rows}`; the model run stays `running` until the write ends, and its status is the write's (`succeeded`, `tests_failed`, `failed`).
- **The code fails** (it threw, a row did not match, a chunk was refused, the time or memory cap): the run fails, the session is aborted, and the model run fails with the run's error: the code's message and the first lines of its stack, or the row and field.
- **Cancel**: a model run whose code is running is cancelled as a run is (`cancelRun`: the worker ends the process), and its session is dropped. One whose write has started is cancelled as 0.10 does (`pg_cancel_backend`).
- **A worker that stops answering**: the run's heartbeat lapses, and the dead-letter path (`reapDeadRuns`) fails the run, which fails the model run. The landing step drops the session within a minute (decision 0016 §7).

### 5. Retries, and "at least once"

- **Off by default**, as a script's: `retries: { limit, delaySeconds, backoff }`, limit at most 10. A retry is a new attempt of the same run, which runs the code again from nothing and opens a new landing session; nothing staged by an earlier attempt is written.
- **"At least once"** means the code may run more than once for one model run: a retry, or a job given again after its worker went silent. Only one attempt's rows are ever written, since a session is bound to its attempt and a commit of an ended attempt is refused (`409`). What the code did besides yielding rows (an API call that changes something) may happen twice. The docs say so: a code model reads; to change another system, a script or a flow does it.
- A write that fails is not retried from the staged rows (decision 0016, as accepted). A person retries the pipeline run, which runs the code again.

### 6. Rows checked twice

- **In the runner**, each row against the declared output, with the zod it was built with (`safeParse`). The first row that does not match fails the run with its number, the field and zod's words, before its chunk is sent. Measured: 62 to 72 ms for 100,000 rows of eight columns, about a tenth of the runner's time.
- **By Postgres**, as each chunk is copied into the typed staging table (decision 0016 §3). Postgres decides: a `number` that is `NaN`, or a date zod let through that Postgres will not take, fails there, with the row's number in the run.

### 7. Limits

- **The attempt**: the model's `timeoutSeconds` (default 900, at most 3,600) and `memoryMb` (default 512), enforced as a script's. Landing is inside the attempt; the write after it has `MODEL_STATEMENT_TIMEOUT_MS` of its own.
- **Rows**: `MODEL_ROWS_MOST` and `LANDING_SESSION_MB_MOST`, counted as chunks land (decision 0016 §6).
- **Memory**: the runner holds at most four chunks and the one it is writing. Measured: 148 MB resident at 100,000 rows and 211 MB at 1,000,000. Code that returns an array holds all its rows; the docs say to yield them.

### 8. Preview of a draft

The owner decided (2026-12-06) that the code model editor previews a draft in 0.11, running it for real.

- **What it is.** A run of the draft's code, from a preview bundle of the draft (as `deriveSchemas` composes one, `kernel/authoring.ts:1168`), on a worker of the model's pool. It is a `run` like a model's (section 4), so it has the same calls, logs, masking, caps and cancel. It is bound to no model run: its trigger is `preview`, and it names the draft (path and revision).
- **For real.** The code runs as it would in a run: its connections, secrets and variables are the workspace's, and its calls to outside services are made. The editor says so beside the button and in the confirmation the first time a person previews a model: *"Preview runs your code on a worker. Its calls to outside services are really made, as in a run. Nothing is written to any table."*
- **Capped.** At most **100 rows**: the runner stops asking for rows at the hundred and first and ends the code's iterator (`return()`), so its `finally` blocks run. At most **60 seconds**, or the model's `timeoutSeconds` if lower, and the model's `memoryMb`. No retries. The rows come back as the run's output, at most 1 MB as JSON (inside `INLINE_PAYLOAD_BYTES`, `runs.ts:33`); a preview whose 100 rows are larger stops at the row that passes it, and says so.
- **Lands nothing and writes nothing.** No landing session, no staging table, no write, no change mark, no event, no `model_run`. The rows go back to the editor only, and are kept as long as a run's output is.
- **Checked as a run checks them.** Each row against the draft's output (section 6), so a row that does not match stops the preview with its number, its field and zod's words. Postgres's check (decision 0016 §3) is not run: a value zod lets through and Postgres would refuse is found by the first run. The editor shows the rows in the declared columns, typed by the one type map.
- **Reads stay read-only.** `ctx.table` reads the tables in the draft's `reads`, as the workspace, with nothing written (section 3). A data source through `uses.sources`, as a run.
- **Logs.** The run's logs, with what it was served masked, as every run's. The editor shows them beside the rows, with the script editor's log viewer.
- **Who.** Whoever may edit the model: `resource:write` on its path, as saving its draft needs (`routes/authoring.ts:757`). Running it needs no `model_run:write`: it writes nothing.
- **Audited.** Each preview is recorded, `model.previewed`: the model's path, the draft's revision, who, the run, and how it ended. Never the rows.
- **One at a time.** One preview of a model per person: a new one cancels the one still running. A preview takes a slot of the worker as any run does. It is left out of the run log (as a model's run is) and shown on the model's editor; the operations views count it as a run.
- **No worker.** The editor says *"No worker of the default pool is running, so the preview cannot run."* (or the pool's name) after 30 seconds without one, and the preview is cancelled. It does not wait 10 minutes: a person is watching.
- **Shared with the run.** The runner's path is the model's run's (section 4) up to the rows: the same import, the same `rows(ctx)`, the same check. Where a run writes CSV and lands it, a preview collects at most 100 rows and returns them.

### 9. Words

- **Model** stays the resource, in the API, the CLI and the manifest.
- **SQL model** and **code model** where the language matters: the console's New model (SQL, Code, Extract), the graph's drawer, the docs. The spec's terms table gains "Code model: a model whose rows come from TypeScript run on the tenant's worker".

## Consequences

- Code models get replace, append, merge, tests, counts, the change mark, the event, triggers, Blocked and retry of a pipeline run from what SQL models already have. `prepare` gains a second source (decision 0016) and nothing else in the write changes.
- The control plane never runs a code model's code (decision 0001, Rule 1): the build, or a worker, reads its schema; a worker runs it.
- A deploy of a code model needs no worker. Its run does: with no worker running, it waits, then fails in words.
- The run log, the run page, alerts and limits know one more binding of a `run` (`model_run_id`), as they know `flow_run_id`.
- The SDK's JSON Schema writer changes for `z.date()` and `z.bigint()` everywhere: a script's `output` with a `z.date()` field is then described as a date-time string, which is what it is once stored as JSON.
- The runner's IPC becomes `serialization: "advanced"`: every message between the worker and its runner may then carry bytes.
- A preview makes the code's outside calls for real, every time a person presses it. The cap of 100 rows and 60 seconds bounds what one costs; the audit says who ran which.

## Rejected

| Alternative | Why not |
| --- | --- |
| A separate kind, `code_model` | The graph, records, routes, permissions, console pages and the one check would each need it beside `model`. The prototype's check needed about 25 lines to take a code model as a model |
| A task kind (`model`) in place of a run | A task is given what it needs at its start and asks for nothing (`runner.ts:1-6`). A code model asks: connections, secrets, variables, tables, logs. A run already has every one, and the dead-letter path, the caps, cancel and retries |
| Reading the output's schema by running the code at deploy | A worker on the deploy's path, for a schema the build already has. A console draft is described when it is saved, as a script's is |
| Describing the derived table from the first run's rows | No table to deploy, no graph columns, no check of a merge key or a test before the first run |
| `{}` columns as json | `z.date()` and `z.bigint()` would land as JSON text in a json column, against what the tenant meant |
| Checking rows only in Postgres | The words would be Postgres's, at a line of a chunk, not the field and the row the code gave; the check costs about a tenth of the runner's time. Postgres still decides |
| Writing rows through `POST /worker/runs/:id/data` | 1,000 rows a transaction, and a failure halfway leaves half a table (decision 0016) |
| `ctx.table` writes from a code model | Derived tables are never editable, and the platform writes (decision 0012). A code model's only output is its rows |
| Resuming a failed attempt from its staged rows | A code model's rows may differ between attempts (decision 0016 §4) |
| A preview with stubbed outside calls (decision 0001's `preview` as first written) | The rows of a code model are what its outside calls answer: stubbed, the preview would show nothing true. The owner chose a preview that runs for real, said plainly |
| A preview that lands its rows in a staging table | It would need a session, a sweep and a table for rows nobody writes. 100 rows fit in a run's output |
| No preview in 0.11 (this record's first recommendation) | The owner decided otherwise (2026-12-06) |

## The owner's decisions (2026-12-06)

1. **The manifest's shape:** one kind, `language: typescript` with `entry` and `output` in place of `sql`; in the repository `defineModel({ output, run })`, in the console and `platform/` the YAML beside a `.ts`. As recommended.
2. **Preview of a draft:** in 0.11, running the draft for real on a worker, with a small row cap and a short time cap, landing nothing, saying plainly that outside calls are made, reads read-only, secrets masked in its logs, for whoever may edit the model, and audited. Section 8. The recommendation was not to preview in 0.11.
3. **Retries:** off by default, settable per model up to 10. As recommended.
4. **Waiting for a worker:** 10 minutes, then the model run fails in words. As recommended.
5. **Defaults:** `timeoutSeconds` 900, at most 3,600; `memoryMb` 512. As recommended.
