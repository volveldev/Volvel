# Fact-check record: develop/reference/pipelines/models-in-detail.md

Lines are current at commit `6c27126c` (branch feat/410-pipelines-docs-fernhill-e2e, with the working tree of the docs lane). Paths are under `apps/control-plane/src` unless they start with `apps/console`, `packages/`, `.changeset/`. Written by the writer, from the code; the behaviors marked "as run" were also run (see the run logs of the two how-tos). Checked by a second agent on 2026-12-04, against the code: every claim below was read in its source, and the limits, defaults, permissions and status words were compared with the code exactly.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The derived table is at the model's path; its columns are the SELECT's, with `id`, `created_at`, `updated_at` of every table. | `kernel/data/derived.ts:28-30,195-232`; `packages/sql/src/models.ts:28` | second agent, 2026-12-04 | holds |
| SQL at most 20,000 characters, one SELECT a query could run, no parameters. | `packages/manifest/src/kinds.ts:1688`; `packages/sql/src/models.ts:196-212` | second agent, 2026-12-04 | holds |
| It reads every row of what it names. | `packages/manifest/src/kinds.ts:1717-1722` (field text); `docs/adr/0012*` §2 | second agent, 2026-12-04 | holds |
| Its functions are those of queries (the SQL functions page). | `docs/adr/0012*` §1 | second agent, 2026-12-04 | holds |
| Refused: no name, bad name, over 55 characters, `id`/`created_at`/`updated_at`, a name given twice. | `packages/sql/src/models.ts:125-126,474-520` | second agent, 2026-12-04 | holds |
| Refused: a missing table with nearest names; a model reading its own table; a circle. | `packages/sql/src/models.ts:228-236,260-285` | second agent, 2026-12-04 | holds |
| Refused: a model at a custom table's path; `mergeKey` on a non-merge; a merge without a key. | `packages/sql/src/models.ts:368-385` | second agent, 2026-12-04 | holds |
| Refused: a column named in `mergeKey`, `columns`, `display`, `indexes`, `rules`, `tests` the SELECT does not give. | `packages/sql/src/models.ts:522-558` | second agent, 2026-12-04 | holds |
| Refused: `references` naming a derived table; a rule that allows more than `read`. | `packages/sql/src/models.ts:386-405` | second agent, 2026-12-04 | holds |
| Refused: two `inputs`, two `manual`, `manual` with others, `longestWaitSeconds` under `quietSeconds`. | `packages/sql/src/models.ts:407-435` | second agent, 2026-12-04 | holds |
| Type map: smallint/integer/bigint to `integer`; real/double precision/numeric to `number`; text/varchar/char/name to `text`; boolean; timestamptz to `timestamp`; date; json/jsonb to `json`; uuid. | `kernel/data/derived.ts:47-65` | second agent, 2026-12-04 | corrected: the page's table left out `name`, which maps to `text`; it now lists it |
| A `uuid` column whose note has `references` becomes a reference, emptied when the row is deleted; `references` on another type is refused. | `kernel/data/derived.ts:208-228` | second agent, 2026-12-04 | holds |
| A `numeric` is kept as a number of about 15 significant digits; the review says so. | `kernel/data/derived.ts:271-281`; `.changeset/pipelines-407.md`; run (the `deploy --preview` line) | second agent, 2026-12-04 | holds |
| Other types refused with the cast: a time without a time zone, an array, an interval. | `kernel/data/derived.ts:68-77` | second agent, 2026-12-04 | holds |
| A deploy adds new columns, retires dropped ones with their values, widens a type that widens, retires and re-adds one that does not; a rename with `renamedFrom` keeps the table; a removed model retires its table with rows kept. | `.changeset/pipelines-399.md`; `kernel/data/plan.ts:417-421`; run (removal: `Table … retired. Its rows are kept.`) | second agent, 2026-12-04 | holds |
| A merge key's uniqueness is kept, an empty value counting as one value. | `.changeset/pipelines-399.md` | second agent, 2026-12-04 | holds |
| Changing a merge key to columns the rows already repeat is refused before anything is deployed, naming the first values and rows. | `.changeset/pipelines-407.md` | second agent, 2026-12-04 | holds |
| A run writes in one transaction; readers see the rows they had until the end. | `.changeset/pipelines-400.md`; `kernel/data/model-run.ts:343,420-500` | second agent, 2026-12-04 | holds |
| `replace`: delete every row, then insert the SELECT's rows with new IDs. | `kernel/data/model-run.ts:331-343`; run (`3 inserted, 0 updated, 3 deleted` each run) | second agent, 2026-12-04 | holds |
| `append`: insert only, new IDs. | `kernel/data/model-run.ts:331-336` | second agent, 2026-12-04 | holds |
| `merge`: `on conflict (key) do update … where … is distinct from …`, `updated_at = now()` only for a changed row; no delete; all columns in the key means `do nothing`. | `kernel/data/model-run.ts:332-343`; run (`0 updated` with nothing changed; `1 updated` after an invoice changed; `1 inserted` for a new day; no rows deleted) | second agent, 2026-12-04 | holds |
| A merge whose SELECT repeats a key writes nothing, saying which key, how many keys and rows, with examples (five at most). | `kernel/data/model-run.ts:31,573-609` | second agent, 2026-12-04 | holds |
| `MODEL_ROWS_MOST` default 1,000,000 and the message quoted; one row past the limit is read. | `config-vars.ts:102-107`; `config.ts:387`; `kernel/data/model-run.ts:330,493-497` | second agent, 2026-12-04 | holds |
| `MODEL_STATEMENT_TIMEOUT_MS` default 300,000, at most 3,600,000, and the message quoted. | `config.ts:386`; `kernel/data/model-run.ts:541-548` | second agent, 2026-12-04 | holds |
| A lock held 15 seconds fails the run and says so. | `kernel/data/model-run.ts:27,549-556` | second agent, 2026-12-04 | holds |
| `Postgres refused the write: …` for a value that does not fit. | `kernel/data/model-run.ts:566-572` | second agent, 2026-12-04 | holds |
| At most 50 tests; the four types and their fields; `values` up to 200, `columns` one to five. | `packages/manifest/src/kinds.ts:1852-1925` | second agent, 2026-12-04 | holds |
| Tests run in the run's transaction; a failure keeps nothing and ends as tests failed. | `kernel/data/model-run.ts:631-721`; run | second agent, 2026-12-04 | holds |
| Tests look at the rows written: all for replace; for append and merge, rows whose `updated_at` is the run's time; `unique` looks at the whole table. A run that wrote nothing passes. | `kernel/data/model-run.ts:631-675`; run (a run with nothing written passed a test that would fail) | second agent, 2026-12-04 | holds |
| `accepted_values` and `references` let an empty value pass; `to` defaults to `id`; a number is matched as a number. | `kernel/data/model-run.ts:677-712`; `packages/manifest/src/kinds.ts:1888-1925` | second agent, 2026-12-04 | holds |
| A failed test keeps the count and up to 5 rows (or values, for `unique`). | `kernel/data/model-run.ts:31,655-720` | second agent, 2026-12-04 | holds |
| The sentence for each failed test. | `kernel/data/model-run.ts:611-628` (`testSentence`); run (`"clinic" holds a value not in its list in 1 row.`) | second agent, 2026-12-04 | holds |
| The nine statuses and their order of precedence; a pipeline shows the worst. | `apps/console/src/kit/pipelines.tsx:23-34,100-145`; `apps/console/src/kit/status.tsx:117-123` | second agent, 2026-12-04 | holds |
| Stale is an input changed after the last good run, or freshness passed. | `apps/console/src/pipelines/graph.ts:113`; `routes/pipelines.ts:690` | second agent, 2026-12-04 | holds |
| Paused is true only for a model with a schedule or inputs trigger. | `routes/pipelines.ts:636-694` | second agent, 2026-12-04 | holds |
| The words of the API: model run `waiting`, `queued`, `running`, `succeeded`, `failed`, `tests_failed`, `blocked`, `skipped`, `cancelled`; pipeline run `running`, `succeeded`, `failed`, `cancelled`. | `routes/pipelines.ts:31-50` | second agent, 2026-12-04 | holds |
| Triggers: at most 10; `schedule` (cron five fields, `timezone` default UTC); `manual`; `inputs` (`quietSeconds` 0-86,400 default 60, `longestWaitSeconds` 1-86,400 default 600). | `packages/manifest/src/kinds.ts:1676-1685,1778-1836` | second agent, 2026-12-04 | holds |
| An `inputs` start: input changed since the last good run read it, quiet for `quietSeconds` or changing for `longestWaitSeconds`; one run for a burst. | `kernel/pipelines.ts:688-799`; `.changeset/pipelines-401.md` | second agent, 2026-12-04 | holds |
| Marks of tables' last change are gathered every few seconds from a trigger on each table. | `.changeset/pipelines-423.md` | second agent, 2026-12-04 | holds |
| A schedule and `inputs` run what reads the model too. | `kernel/execution/triggers.ts:740-752`; `kernel/pipelines.ts:752-760` | second agent, 2026-12-04 | holds |
| A start by trigger is skipped when a run of the model is waiting or queued. | `kernel/pipelines.ts:147-159` | second agent, 2026-12-04 | holds |
| A pause holds schedule, inputs and runs a model it reads would start; a person's run of the model named still runs; a model reached is skipped. | `routes/pipelines.ts:716-725`; `kernel/pipelines.ts:169-174,219` | second agent, 2026-12-04 | holds |
| Pauses can be a model, a folder, a workspace, the instance. | `routes/pipelines.ts:641-653` (`pausedBy`); `generated/develop/reference/api/tenancy.md` ("A dev workspace starts with its triggers paused") | second agent, 2026-12-04 | holds |
| Pausing and resuming need `trigger:write`. | `routes/pipelines.ts:716,770` | second agent, 2026-12-04 | holds |
| Freshness: 60 to 31,536,000 seconds; the failure alert is sent once until a run succeeds; never-run is not stale. | `packages/manifest/src/kinds.ts:1837-1851`; `kernel/pipelines.ts:804-856` | second agent, 2026-12-04 | holds |
| One run of a model at a time; a workspace at most `MODEL_RUNS_AT_ONCE` (2), a replica `MODEL_RUNS_PER_REPLICA` (2). | `.changeset/pipelines-401.md`; `config-vars.ts:114-125`; `kernel/pipelines.ts:251-258,502` | second agent, 2026-12-04 | holds |
| `platform/table-changed` payload: `table`, `model`, `run`, `mode`, `inserted`, `updated`, `deleted`; one for the run; none when nothing changed; no `row-changed`. | `generated/develop/reference/platform-events.md` ("platform/table-changed"); `.changeset/pipelines-400.md` | second agent, 2026-12-04 | holds |
| The routes, their methods and permissions. | `routes/pipelines.ts:257,319,363,392,428,520,713,767` (`model_run:write`, `model_run:read`, `trigger:write`); `routes/models.ts:79,99,181` (`resource:read`, `resource:read`, `sql:read`) | second agent, 2026-12-04 | holds |
| `models/run`: 201; `downstream`, `to` (1 to 50), `idempotencyKey`; 404 for an unknown model; 400 for `downstream` with `to` and for an unreachable `to`. | `routes/pipelines.ts:257-312`; `kernel/pipelines.ts:79-122`; run | second agent, 2026-12-04 | holds |
| `pipeline-runs` up to 200 a page, filters `model`, `table`, `folder`, `status`; cancel; retry refused for one that has not ended. | `routes/pipelines.ts:319-362,392-460` | second agent, 2026-12-04 | corrected: cancel acts on model runs that wait or are queued, and the page said only those that wait; it now says both |
| `models/preview`: default 100 rows, at most 1,000; the instance's SQL time limit; `keyRepeats` with `mergeKey`. | `routes/models.ts:17,181-320`; `generated/develop/reference/api/pipelines.md` | second agent, 2026-12-04 | holds |
| `x-volvel-client: cli` is recorded as from the CLI; `from` is `console`, `cli`, `api`, `assistant` or `trigger`. | `routes/pipelines.ts:78-90,131-135` | second agent, 2026-12-04 | holds |
| 409 `derived_table`: every row write is refused with the sentence quoted; the table's own write rules refuse it in the database. | `kernel/data/rows.ts:48-58`; `.changeset/pipelines-399.md`, `pipelines-400.md`; run | second agent, 2026-12-04 | holds |
| A workspace runs at most `MODEL_RUNS_AT_ONCE` model runs (2 by default). The code also reads a per-workspace column `workspace.model_runs_at_once` that nothing in the code sets; the page describes no workspace setting. | `kernel/pipelines.ts:251-258`; `packages/db/migrations/0123_pipeline_run.sql:68-69`; `routes/pipelines.ts:566` | second agent, 2026-12-04 | holds |
| `MODEL_STATEMENT_TIMEOUT_MS` is read as 1,000 to 3,600,000 ms; the "5 minutes" in the message is the default 300,000 ms, said by `duration`. | `config.ts:386`; `kernel/data/model-run.ts:541-548,584-588` | second agent, 2026-12-04 | holds |
| `models/check` returns the tables its SQL reads and the columns it gives; `models/graph` takes `drafts`; `models/status` returns current and last run, inputs changed, stale, paused and next run. | `routes/models.ts:30-70,102-170`; `routes/pipelines.ts:520-700` | second agent, 2026-12-04 | holds |
| A start by an `inputs` trigger or a schedule also runs what reads the model (`downstream: true`). | `kernel/pipelines.ts:752-760`; `kernel/execution/triggers.ts:740-752` | second agent, 2026-12-04 | holds |
| Freshness is measured from the last `succeeded` run's end; the alert goes through the workspace's failure alert, once each time the table becomes stale. | `kernel/pipelines.ts:804-856`; `kernel/execution/alerts.ts:147-171` | second agent, 2026-12-04 | holds |

## Retry body and the workspace setting (551a5f90)

Lines are current at commit `551a5f90`, 2026-12-04. Paths are under the repository root.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `POST …/pipeline-runs/{id}/retry` body: none, `only: "failed"`, `model`, `model` with `downstream` | apps/control-plane/src/routes/pipelines.ts:429-455 | writer, from the code | holds |
| `only: "failed"` runs the models in `failed`, `tests_failed`, `blocked`, `cancelled`; `model` runs that model; `downstream` adds every model of the run that reads it, directly or not | apps/control-plane/src/kernel/pipelines.ts:478-545 | writer, from the code | holds |
| 409 for a run that has not ended and for `only` when none failed; 404 for a model not in the run; 400 for `only` with `model`, and for `downstream` without `model` | apps/control-plane/src/kernel/pipelines.ts:492-523; apps/control-plane/src/routes/pipelines.ts:455-457 | writer, from the code | holds |
| `PATCH …/workspaces/<id>` takes `modelRunsAtOnce`, 1 to 10, needs `workspace:write`; the runner reads it as each model is queued, no restart | apps/control-plane/src/routes/workspaces.ts:435,451-458 | writer, from the code | holds |
| The workspace answers `modelRunsAtOnce`: what was set, or the instance's `MODEL_RUNS_AT_ONCE` | apps/control-plane/src/routes/workspaces.ts:55-58,99 | writer, from the code | holds |
| A run past MODEL_TEMP_FILE_LIMIT_MB fails with the text in the limits table | apps/control-plane/src/kernel/data/model-run.ts:546-565 | writer, from the code | holds |
| A run whose tests failed keeps what it counted (rows read and given); rows.inserted, updated and deleted are null | apps/control-plane/src/kernel/data/model-run.ts (counted); apps/console/src/pipelines/PipelineRunPage.tsx:780-791 | writer, from the code | holds |

## Second check of the 0.10.0 edits (becf9530)

Lines are current at commit `becf9530`, 2026-12-04. Paths are under the repository root. Checked against the code by an independent agent, from the code alone (no browser). A row marked corrected names the page's old words.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `POST …/pipeline-runs/{id}/retry` bodies, the 409, 404 and 400 refusals, `model_run:write`; the cancel and list routes; `x-volvel-client: cli` and the five "from" values; `to` at most 50 | apps/control-plane/src/routes/pipelines.ts:285-291,439-500; apps/control-plane/src/routes/pipelines.ts:137-141; apps/control-plane/src/kernel/pipelines.ts:27,480-545 | second agent, from the code, 2026-12-04 | holds |
| `PATCH …/workspaces/<id>` takes `modelRunsAtOnce` (1 to 10, `workspace:write`); the answer carries the number in force; the runner reads it as it queues the next model; the instance's default is 2 | apps/control-plane/src/routes/workspaces.ts:99,435,451-458; apps/control-plane/src/kernel/pipelines.ts:251-258; apps/control-plane/src/config.ts:389 | second agent, from the code, 2026-12-04 | holds |
| The temporary-files message, and the null counts of a run whose tests failed | apps/control-plane/src/kernel/data/model-run.ts:557-563; apps/console/src/pipelines/PipelineRunPage.tsx:780-791 | second agent, from the code, 2026-12-04 | holds |
| The "Incremental models" section: `by` a column the SELECT gives of type timestamp, date or integer; `lookback` forms and the 1-day default, integers must say one; lower bound included, upper the run's start / tomorrow UTC / none; merge and replace by window, append refused; first run and full refresh read every row and replace; the full-read message; the index on `by`; `window` on the model run (#522) | packages/sql/src/models.ts (`incrementalLookback`, `checkBody`, `checkColumns`); apps/control-plane/src/kernel/data/model-run.ts (`prepare`, `windowOf`, `write`); apps/control-plane/src/kernel/data/derived.ts (`modelIndexes`); apps/control-plane/src/routes/pipelines.ts (`ModelRunSchema.window`, `full`); apps/control-plane/src/incremental-models.test.ts | the writer, from the code and its tests (as run), 2026-12-06 | holds |
| The "Extract runs" section: the read is an `extract` task on the source's pool, the model run queued with "Waiting for a worker" until taken, 10 minutes' wait and its words, no resume; one snapshot and `snapshot` on the model run; the incremental window from the table's highest value less the lookback to the snapshot's high mark, both included, a replace deleting from the lower bound on; a backfill slice read from its first day to the day after its last, excluded; deletes not seen but by a full refresh; the fault table's words; downstream SQL models after it (#521) | apps/control-plane/src/kernel/data/extract-run.ts (`startExtract` with `sliceBounds`, `failureOf`, `onTaskEnded("extract")`); apps/control-plane/src/kernel/data/model-run.ts (`prepare`, `fixed`); apps/control-plane/src/kernel/execution/tasks.ts (`WAIT`, `taskLimits`); packages/worker/src/extract.ts; packages/worker/src/source.ts (`read`, `past.included`, `past.before`, `past.zone`); packages/manifest/src/source-words.ts; apps/console/src/pipelines/PipelineRunPage.tsx (`StandingNotice`, `SnapshotRead`); apps/control-plane/src/extract-runs.test.ts | the writer, from the code and its tests (as run), 2026-12-06 | holds |

## The 0.11.0 edits of #532 (80398e30)

Lines are current at commit `80398e30`, 2026-12-06. Written and checked by the writer, from the code and a run on the #532 walk instance. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A model's rows come from `sql`, code (`language: typescript`) or `extract`, one of them | `packages/manifest/src/kinds.ts:1792`; `packages/sql/src/models.ts:686-735` | writer, 2026-12-06 | holds |
| The `history` row of the write modes: versions opened, closed or changed in place; `updated_at` moved on a close, a gone key or an in-place change; never `deleted`; `closed` and `gone` counted | `apps/control-plane/src/kernel/data/model-run.ts:882,886,891`; `packages/manifest/src/bundle-check.ts:136-170`; run (`--json`: `closed: 1, gone: 0`) | writer, 2026-12-06 | holds |
| The History section: the three columns, `track` and its default, `at` and its refusal, `gone`, the key, tests on current rows, incremental history, merge to history and back, never partitioned, the console's **Current versions only** | `packages/manifest/src/kinds.ts:1674-1685,1916-1952`; `.changeset/pipelines-523.md`; `.changeset/pipelines-528.md`; run | writer, 2026-12-06 | holds |
| The Code models section: the file pair or `defineModel`; output types; `raw()` and its key; `reads`; what code may not do; `uses`; pool, timeout, memory and retries; rows checked on the worker and written by Volvel in one transaction; **Waiting for a worker**, 10 minutes; preview; not partitioned | `.changeset/pipelines-516.md`; `.changeset/pipelines-517.md`; `.changeset/pipelines-518.md`; `packages/sdk/src/index.ts:886-918`; `packages/sql/src/models.ts:531` | writer, 2026-12-06 | holds |
| `platform/table-changed`: `mode` includes `history`; `closed` and `gone`, for a history only | `packages/manifest/src/bundle-check.ts:136-170` | writer, 2026-12-06 | holds |
| `POST …/models/run` takes `full: true` and `range` with `slice` | `packages/cli/src/model-run.ts:200-210`; `.changeset/pipelines-522.md`; `.changeset/pipelines-524.md`; run | writer, 2026-12-06 | holds |

## SQL tests (#629)

Checked by the writer on 2026-12-07, on the branch of #629. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The `sql` row of the tests: `name` required and unique in the model, `description` | `packages/manifest/src/kinds.ts:2187-2219`; `packages/sql/src/models.ts:476` | writer, 2026-12-07 | holds |
| `this` is the rows the other tests look at: every row of a replace, the rows added or changed, a history's current versions opened or changed, a window's rows | `apps/control-plane/src/kernel/data/model-run.ts:1520-1525,1717-1725`; `apps/control-plane/src/model-runs.test.ts` ("sees only the rows the run wrote"); run of the how-to (6 rows of June 2023) | writer, 2026-12-07 | holds |
| It may read the tables the model may read, by path; its own table is `this`, never its path | `apps/control-plane/src/kernel/data/derived.ts:255-275`; `packages/sql/src/models.ts:510-525` | writer, 2026-12-07 | holds |
| Checked as a model's SQL by `volvel build`, every deploy and the editor; must read `this`; described by Postgres at deploy, "Postgres cannot run the test" | `packages/sql/src/models.ts:464-530`; `apps/control-plane/src/kernel/data/derived.ts:309-350`; `apps/control-plane/src/model-runs.test.ts` ("is refused at deploy …") | writer, 2026-12-07 | holds |
| Runs in the run's transaction with its timeout; counted, the first 20 kept with their columns in order; the sentence | `apps/control-plane/src/kernel/data/model-run.ts:1681,1717-1760`; `packages/manifest/src/kinds.ts:1707` | writer, 2026-12-07 | holds |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A pipeline is the models directly in one folder, and its optional `pipeline.yaml`; a `pipeline.yaml` has one key, `description`, at most 500 characters | `packages/manifest/src/kinds.ts:2298`; `packages/cli/src/build.test.ts:699-702` | writer (#686), 2026-12-10 | holds; ran `volvel build` with an extra key and with 501 characters |
| A `pipeline.yaml` in a folder with no models is refused: "lab has a pipeline.yaml and no models. Add a model, or remove the file." | `packages/manifest/src/bundle-check.ts:652`; `packages/cli/src/build.test.ts:692` | writer (#686), 2026-12-10 | holds; ran |
| Models only in a folder inside it do not count | ran `volvel build` with `lab/pipeline.yaml` and a model in `lab/sub/` | writer (#686), 2026-12-10 | holds; ran |
| A pipeline's file takes its folder's path and a path is unique across kinds: "platform/lab/pipeline.yaml: the path lab is already used by platform/lab.data_source.yaml." | `packages/manifest/src/files.ts:812,883`; `examples/fernhill/platform/lab.data_source.yaml` | writer (#686), 2026-12-10 | holds; ran |
| A `pipeline.yaml` at the top of `platform/` is refused; `<name>.pipeline.yaml` is refused naming `platform/<name>/pipeline.yaml` | `packages/manifest/src/files.ts:55-59` | writer (#686), 2026-12-10 | holds; ran |
| In the console the description is written on the pipeline's page and in its Settings tab as a draft of the file; **New pipeline** saves such a draft; **New pipeline…** in New model writes no file | `pipelines/PipelinePage.tsx:274,1682`; `screens/Pipelines.tsx:788-870`; `pipelines/NewModel.tsx:270-290` | writer (#686), 2026-12-10 | holds |
| Each part writes: How it updates `writeMode · mergeKey · history · incremental · partition · keep` (no `incremental` for code; no `partition`/`keep` for code or extract); When it runs `triggers · freshness`, plus `worker · timeoutSeconds · memoryMb · retries · uses` for code; Columns `columns · display · indexes · tests`; Tests `tests`; Access `rules`; the Lineage sheet `reads` | `pipelines/ModelEditors.tsx:26-47` | writer (#686), 2026-12-10 | holds |
| Copy a table writes `extract · writeMode · mergeKey · incremental` | `pipelines/NewModel.tsx:744-747` (`copyKeys`); `pipelines/model.test.ts` | writer (#686), 2026-12-10 | holds |
| A rule compares a column with the reader's groups, an attribute or the reader; `rules: { type: rules, rules: [] }` for **Only the all-rows permission** | `screens/RowRules.tsx:49,793-833`; kind page `rules.rules.*.when` | writer (#686), 2026-12-10 | holds |
| The pause API keeps `{folder}` and `folder=` | `apps/control-plane/src/routes/pipelines.ts`; `screens/Runs.tsx:791` | writer (#686), 2026-12-10 | holds (API names kept, prose says pipeline) |


## #768: folders and Fernhill's sub-pipeline

Lines are current at `origin/main` `6962e2cf` plus the working tree of #768, 2026-12-13. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked against the code by the writer, and on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` from this branch, where the claim says walked or ran. A second agent has not yet checked this section. Rows above that say `pipeline.yaml` are replaced by these.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A pipeline is a folder that holds models, directly or in a folder under it; a folder of models inside it is a sub-pipeline, and a run of the pipeline runs it too | `apps/control-plane/src/kernel/pipelines.ts:314-331` (`pipelineModels`); `apps/control-plane/src/sub-pipelines.test.ts`; decision 0031 §7 | writer (#768), 2026-12-13 | holds; ran (the seed's run of `revenue` ran 4 models) |
| `folder.yaml` is kept in the folder it names; its resource path is `<folder>/folder`; its envelope's `title` and its body's `description`, `icon` and `order` are its fields; any other key is refused | `packages/manifest/src/kinds.ts:2296-2325`; `packages/manifest/src/files.ts:78-83` | writer (#768), 2026-12-13 | holds; ran `volvel build` |
| The example `platform/vetbase/folder.yaml` | `examples/fernhill/platform/vetbase/folder.yaml` | writer (#768), 2026-12-13 | holds |
| The four refusals: nothing in the folder; at the top; `platform/revenue.folder.yaml`; another resource's path ending in `folder` | `packages/manifest/src/bundle-check.ts:655`; `packages/manifest/src/files.ts:83,141,146` | writer (#768), 2026-12-13 | holds; ran `volvel build` in a scratch repository, each line as written |
| `revenue/folder (folder): /body must NOT have additional properties (schedule)` | `packages/manifest/src/kinds.ts:2324` (`additionalProperties: false`) | writer (#768), 2026-12-13 | holds; ran |
| A data source `lab` and the folder `lab/` with `lab/folder.yaml` are both there | `examples/fernhill/platform/lab.data_source.yaml`; `examples/fernhill/platform/lab/folder.yaml` | writer (#768), 2026-12-13 | holds; ran `volvel build` on Fernhill |
| A `pipeline.yaml` is read for one minor with the warning "platform/revenue/pipeline.yaml is now platform/revenue/folder.yaml. Run volvel upgrade to rename it."; `volvel upgrade` renames it; both files are refused | `packages/manifest/src/files.ts:150,154`; `packages/cli/src/upgrade.ts:168-169` | writer (#768), 2026-12-13 | holds; ran |
| A pause of a pipeline holds its sub-pipelines | `apps/control-plane/src/kernel/pipelines.ts:294-307` | writer (#768), 2026-12-13 | holds |
| The console writes the description on the page and its Settings tab as a draft of `folder.yaml`; the deploy refuses a draft over an empty folder | `pipelines/PipelinePage.tsx:335,2127`; `packages/manifest/src/bundle-check.ts:655` | writer (#768), 2026-12-13 | holds |
| `POST …/models/run` with `pipeline` runs the pipeline's models and its sub-pipelines' | `apps/control-plane/src/kernel/pipelines.ts:314-331,440` | writer (#768), 2026-12-13 | holds; ran |
| `GET …/models/graph` gives each pipeline with what its `folder.yaml` says | `apps/control-plane/src/routes/pipelines.ts` (`pipelines[]`) | writer (#768), 2026-12-13 | holds |
