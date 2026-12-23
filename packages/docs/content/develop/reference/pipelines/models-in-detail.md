---
title: Models in detail
description: "What the fields of a model file say beyond the kind page: the table its SELECT makes, what each write mode does to rows, the tests, the statuses, the triggers, the limits, the table-changed event and the routes."
subjects: [models, pipelines]
since: "0.10"
---

A model is a resource of kind `model`, written as `<path>.model.yaml` or with `defineModel`. Its rows come from one of three places: a SELECT (`sql`), code (`language: typescript`, see [Code models](#code-models)), or a data source's table (`extract`, see [Extract runs](#extract-runs)). The fields it may hold are on [the model kind](../kinds/model), which is drawn from the code. This page says what they do. For writing one, see [Write a model in the repository](../../how-to/pipelines/write-a-model-in-the-repository).

## The table the SELECT makes

The derived table is at the model's path. Its columns are the columns of the SELECT, in order, named as the SELECT names them. Every derived table also has the columns every table has: `id`, `created_at` and `updated_at`.

The SQL must be one SELECT that a query could run, of at most 20,000 characters, with no parameters. It reads every row of what it names, whatever the row rules of those tables say. Its functions are those of [SQL functions](../sql-functions). A table, or another model's derived table, is named by its path, in double quotes when the path has a `/` or a `-`.

The build and every deploy refuse:

- a column with no name (`sum(x)` without `as`), a name that is not small letters, digits and `_` from a letter, one longer than 55 characters, `id`, `created_at` or `updated_at`, and a name the SELECT gives twice;
- a table that is not there, with the nearest names suggested;
- a model that reads its own table, and models that read each other in a circle;
- a model at the path of a custom table;
- a `mergeKey` on a model that does not merge, and a merge without one;
- a column named in `mergeKey`, `columns`, `display`, `indexes`, `rules` or `tests` that the SELECT does not give;
- a `columns.*.references` that names a derived table, or a rule that allows more than `read`;
- two `inputs` triggers, two `manual` triggers, a `manual` trigger beside others, and an `inputs` trigger whose `longestWaitSeconds` is less than its `quietSeconds`.

### Column types

Postgres describes the SELECT when the model is deployed. Its types become the table's:

| The SELECT gives | The column is |
| --- | --- |
| `smallint`, `integer`, `bigint` | `integer` |
| `real`, `double precision`, `numeric` (what `sum` and `avg` give) | `number` |
| `text`, `varchar`, `char`, `name` | `text` |
| `boolean` | `boolean` |
| `timestamptz` | `timestamp` |
| `date` | `date` |
| `json`, `jsonb` | `json` |
| `uuid` | `uuid`, or a reference to a table when its note in `columns` says `references` |

A `numeric` is kept as a `number`, which holds about 15 significant digits. The deploy review says so for each such column: round in the SQL, or cast to text, where every digit matters.

Any other type is refused with the cast to write instead: a time without a time zone (`day at time zone 'UTC'`), an array (`to_jsonb(x)` or `array_to_string(x, ', ')`), an interval (`x::text`). A `references` note on a column that is not a `uuid` is refused. A column that refers to a table is emptied when the row it refers to is deleted.

### What a deploy does to the table

A model is described again at every deploy, so a change to a table it reads reaches its table too.

- A column the SELECT gives now is added.
- A column it no longer gives is retired, with its values.
- A type that widens is widened. A type that does not widen keeps its old values in a retired column and gets a new column under the same name, for the next run to fill. The deploy says which.
- A model renamed with `renamedFrom` takes its table and rows with it.
- A new name for a table that a model reads is not a change of its rows, so it does not start the model.
- A model that is removed retires its table, and its rows are kept. If you add the model again at the same path, it gets that table back with its rows. A model with `writeMode: append` then does not start when its inputs change, because a run adds all the rows of its SELECT again. Run a full refresh of it first.
- A merge model's key is kept unique, and an empty value counts as one value. Changing a merge model's key to columns that the rows the table holds already repeat is refused before anything is deployed, naming the first repeated values and how many rows hold each.

## What each write mode does

A run writes in one transaction. A person or an app reading the table sees the rows it had until the run ends, never an empty table. A run that does not end well changes nothing.

| Mode | Rows | `id` | `updated_at` | Counts |
| --- | --- | --- | --- | --- |
| `replace` (the default) | Deletes every row, then adds the SELECT's rows. | New for every row, at every run. | Set to the run's time on every row. | `deleted` is the rows there were, `inserted` the rows now. |
| `append` | Adds the SELECT's rows to the rows there are. Deletes nothing. | New for each row added. | The row's time of adding. | `inserted` is the rows added. |
| `merge` | Adds a row whose `mergeKey` is new. Changes the row that has the key, only where a value that is not in the key differs. Deletes nothing: a row the SELECT no longer gives stays. | New for a row added. A changed row keeps its `id`. | Moved only when the row changed. | `inserted`, `updated`. A row whose values are the same is not written. |
| `history` | Keeps each version of a key's row. A key whose tracked values changed has its current version closed and a new one opened; a change to another column is made in place. See [History](#history). | New for each version opened. | Moved when a version is closed or changed in place. | `inserted` is the versions opened, `updated` the current versions changed in place, `closed` and `gone` the versions closed. `deleted` is 0, but for versions dated in the future that an [incremental](#incremental-models) history held. |

Every row added also gets a `created_at` of its own. A merge whose columns are all in its key only adds rows.

A run writes at most `MODEL_ROWS_MOST` rows (1,000,000 by default). A run that reaches a limit fails and says which:

| Limit | Setting | Default | What the run says, with the default |
| --- | --- | --- | --- |
| Rows | `MODEL_ROWS_MOST` | 1,000,000 | `The SELECT gives more than 1,000,000 rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written. Narrow the SELECT, or write it as a merge of what changed.` |
| Time of one statement | `MODEL_STATEMENT_TIMEOUT_MS` | 300,000 ms, at most 3,600,000 | `The run took longer than 5 minutes, the most one statement may take (MODEL_STATEMENT_TIMEOUT_MS), and was stopped. Nothing was written. Narrow the SELECT, or add an index on what it joins and filters by.` |
| Temporary files | `MODEL_TEMP_FILE_LIMIT_MB` | 1,024 MB, 0 for no limit | `The run needed more than 1,024 MB of Postgres's temporary files, the most one statement may use (MODEL_TEMP_FILE_LIMIT_MB), and was stopped. Nothing was written. Narrow the SELECT, or add an index on what it joins, groups and sorts by.` |
| Waiting for a lock | none | 15 seconds | `A table the model reads or writes was held by another change, such as a deploy, for over 15 seconds. Nothing was written. Run it again.` |

The settings are in [the settings reference](../../../self-host/reference/settings). A merge whose SELECT gives one key twice writes nothing, and says which key, how many repeat and in how many rows, with a few examples. A run stops with `Postgres refused the write: …` when a value does not fit its column.

## History

`writeMode: history` with a `mergeKey` keeps what was true on any day. Volvel adds three columns to the derived table: `valid_from`, `valid_to` (empty while the version is current) and `is_current`. A reader that wants what is true now adds `where is_current`; what was true at a moment is `valid_from <= t and (valid_to > t or valid_to is null)`.

```yaml
writeMode: history
mergeKey: [clinic]
history:
  track: [opens, closes, saturday_closes]
  at: changed_at
  gone: close
```

- **What opens a version.** A change to a column in `history.track`. Left out, every column but the key, `at` and an incremental model's `by`. A change to another column is made in place on the current version.
- **When it starts.** A version starts at the run's time, or at the value of `history.at`, a timestamp or date column of the SELECT. A change must be dated after the row that its key's current version holds. If it is not, the run fails and names the key. With a date column, a second change to a key on the same day has the same date, so it stops the run. Use a timestamp if the source has one.
- **A key the SELECT no longer gives.** A run that reads every row closes its current version (`gone: close`, the default), or keeps it current (`gone: keep`). A run that reads a window never closes a key for being absent.
- **A key that comes back.** It gets a new version. With `history.at`, that version starts at the row's `at`, or at the time the key's last version ended if that is later. So at each moment, one version of a key at most is true. A later change can be dated before that start. The version then takes the new values in place, and the values it held since the key came back are not kept as a version. The same is true for each version that starts later than the date in its own row. For example, when a `merge` model becomes a history, its rows become versions that start at the deploy.
- **The key.** It may not be empty, and a run that gives a key twice fails and names it, as a merge does.
- **Tests** look at the current rows the run wrote. `unique` looks at the current rows of the table.
- **Incremental.** With `incremental`, a run reads only its window. `by` is changed in place, never opening a version, and cannot be in `track`. A full refresh reads every row and writes it as history: it keeps every closed version, and closes the keys no longer given.
- **Changing the write mode.** A `merge` model can become a history: its rows become current versions, valid from the deploy, with no row written again. A history that has closed versions cannot become a merge: give the model a new path instead.
- A history is never partitioned.
- A run records the versions it opened, changed in place, closed for a change (`closed`) and closed for a key no longer given (`gone`), in `rows` of `GET …/pipeline-runs/{id}` and `volvel run --json`. The derived table's page opens on **Current versions only**, which can be taken off, and says how many versions are current and closed.

## Incremental models

An incremental model reads only new rows: those whose `by` is from the highest value its table holds, less `lookback`, up to when the run starts.

```yaml
sql: |
  select o.id as order_id, o.updated_at as changed_at, o.amount
  from orders o
writeMode: merge
mergeKey: [order_id]
incremental:
  by: changed_at
  lookback: 1 day
```

- `by` is a column the SELECT gives: a timestamp, a date or an integer. `updated_at` is a name every table has of its own, so an input's `updated_at` is given another name.
- `lookback` is how far below the highest value a run reads again, for rows that arrive late: a duration for a timestamp (`6 hours`, `2 days`), days for a date, a number for an integer. Left out, it is `1 day`; an integer must say one. Make it longer than the longest transaction that writes the input.
- The window's lower bound is included and its upper bound is not. For a timestamp the upper bound is the run's start; for a date, tomorrow (UTC); an integer has none. A row whose `by` is empty is read only by a first run or a full refresh.
- **A row whose `by` is in the future waits for its time.** No run writes it before then: not a first run, a full refresh or a backfill. The first run after its time reads it. An integer has no time, so no row waits. If one row has a number that is much too high, later runs read nothing new. Correct that row in the input, then run a full refresh.
- **A table can already hold rows for a future time**, for example from before you made the model incremental. A replace deletes them at its next run, and so does a history whose `at` is the same column as `by`. Each row comes back when its time comes, if the SELECT still gives it. A merge keeps them until a full refresh, which writes the table again without them. In each mode, the next run starts from the rows whose time had come when they were written.
- A merge merges the window's rows: a late row is added or counted as updated, never repeated. A replace deletes the rows of the window and writes them again. An append is refused.
- The first run, while the table holds no value of `by`, reads every row up to its start. A full refresh (`volvel run <model> --full-refresh`, or `full: true` on `POST …/models/run`) reads every row up to its start and replaces the whole table, whatever the write mode. Past `MODEL_ROWS_MOST` it fails: `A full read gives more than 1,000,000 rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written. Backfill the model in slices from its first day instead.`
- Volvel keeps an index on `by` in the derived table. Put an index on the input's column that `by` passes through (`indexes` of the table): with one, a run reads only the window's rows. When `by` is worked out (`date_trunc`, a cast), every row of the input is still read to find the window.
- Each model run records the window it read and the highest value kept after it: on the run's page, and as `window` in `GET …/pipeline-runs/{id}` and `volvel run --json`.
- A backfill fills a range of days: `volvel run <model> --from 2026-03-01 --until 2026-03-31 [--slice day|week|month] [--downstream]`, or `range: { from, to }` with `slice` beside it on `POST …/models/run`. Both days are included. `--until` and not `--to`, because `--to` (and `to` in the API) names the models to run to. Only a model whose `by` is a timestamp or a date is backfilled. The range is cut into slices at midnight UTC, a day each unless `slice` says `week` (Monday to Sunday) or `month`, at most `BACKFILL_SLICES_MOST` (366). Each slice is a model run whose window is its days, with no lookback, oldest first. A slice ends at the run's start when its days go past it, and a slice of future days writes nothing. A slice that does not succeed blocks the slices after it, and a retry of what failed runs only those. `MODEL_ROWS_MOST` holds for each slice.

## Partitions

A model that reads by a date or a timestamp may cut its table into partitions: a `day`, a `week` (Monday to Sunday) or a `month` of `by`, at midnight UTC. The table stays one table; a partition is the rows whose `by` falls in it, and Volvel records the last run that wrote each one.

```yaml
incremental:
  by: day
  lookback: 2 days
partition: month
keep: 24 months
```

- `partition` needs `incremental`, with `by` a date or a timestamp, and `writeMode` `replace` or `merge`. A history is never partitioned.
- A run's window starts at the start of the partition that holds its lower bound, so each partition it touches is written whole: a replace deletes the rows of those partitions and writes them again, in the run's one transaction. With `lookback: 2 days` and `partition: month`, a run on the 1st or 2nd of a month rewrites the month before as well.
- A backfill of a partitioned model goes a partition at a time, one after another: its slice is the grain, and the range is widened to the partitions it touches. Another `slice` is refused, naming the grain; left out, it is the grain.
- `MODEL_ROWS_MOST` holds for each run, so for each partition. A partition over it fails: `Its partition, March 2026, gives more than 1,000,000 rows, the most one run may write (MODEL_ROWS_MOST). Nothing was written. Partition the model by week or day, so that each run writes fewer rows.`
- `keep` (`<n> days`, `weeks` or `months`, only with `partition`) keeps only recent partitions. Each run, in its transaction, deletes the rows before the first day of the oldest partition kept: the partition that holds today less `keep`. They are counted in the run's deleted rows. A backfill before that day is refused. The deploy review says how many rows the next run deletes when `keep` is added or shortened; taking it out deletes nothing more.
- Turning `partition` on, off or to another grain changes no row. The records start again: a partition with rows and no record shows as built, with no record, until a run writes it.
- No partition is marked stale by its inputs: a change to an input cannot be traced to a partition. A run reads its window; an older partition changes only by a backfill of its range.
- `GET …/models/{path}/partitions?from=&to=` lists the partitions, newest first, at most 366 a request: the state of each (`succeeded`, `failed`, `tests_failed`, `cancelled`, `waiting`, `running`, `built_no_record` or `never_run`), its rows, the run that last wrote it, and the inputs that changed since the model's last run. A clone, or an export without run history, carries the rows and not the records.

## Code models

A code model's rows come from TypeScript, run on the tenant's worker. In a repository it is `<path>.model.yaml` with `language: typescript`, beside `<path>.model.ts`, whose default export yields the rows and which exports `output`; or `defineModel({ path, output, reads, async *run(ctx) { … } })` in code.

- **Its columns** are the fields of `output`, in their order: an integer, a number, a boolean, a string (`z.iso.datetime()`, `z.iso.date()` and `z.uuid()` become a timestamp, a date and a uuid), or `json` for an object or an array. `volvel build` reads them from the code, so a deploy waits on no worker.
- **`raw()`** declares an output that lands each item as it comes: the whole item in the `json` column `payload`, and when it came in `received_at`. `raw({ key: "order_id", from: "id" })` also keeps the item's `id` as the text column `order_id`, for `mergeKey`. An item that is not an object, or has no key, fails the run with its number and the field. A SQL model downstream flattens `payload`: see [Land an API's JSON and flatten it](../../how-to/pipelines/land-json-and-flatten-it).
- **What it reads.** `reads` names the tables its code reads with `ctx.table(…)`, which puts it in order with the other models of its pipeline, and on its pipeline's page. It reads nothing else, and does not insert, update or delete, publish events or keep files. Its connections, secrets, variables and data sources are those in its `uses`.
- **On a worker.** A worker of the model's pool (`worker`, or the default pool) runs it, with `timeoutSeconds` (900 by default, at most 3,600), `memoryMb` (512) and `retries` (none by default, up to 10). The worker checks each row against `output` and hands the rows to Volvel in chunks; Volvel writes and tests them in one transaction, as it writes a SQL model's rows. A row that does not match fails the run, naming the row and the field. Nothing of a failed run is written. A retry starts again from nothing.
- **Waiting for a worker.** The run's page says **Waiting for a worker** until a worker takes the code. The page also says why it waits. What happens next depends on the workers of its pool:
  - **No worker is connected.** After 10 minutes the run fails, and the models that read it are Blocked. The failure alert is made, but a worker must post it to a notification connection. If no worker comes in the next hour, the message is not sent.
  - **Workers are connected, but none of them takes this kind of work.** An example is a worker of an old version. After 10 minutes the run fails, and its error says to upgrade the workers or to start another one.
  - **The workers are busy.** The run waits for its turn, however long that takes. After 30 minutes the workspace's failure alert is sent once: "Still waiting for a worker".
  - **The file storage does not answer.** Volvel cannot read the model's code for the worker. The run waits until the storage answers. After 30 minutes the same alert is sent once, and its text says that the file storage does not answer.
- **A production deploy** is refused while a connection, secret, variable or data source the code uses is not set there, as for a script.
- **A preview** runs the saved draft on a worker and gives at most 100 rows, in at most 60 seconds, with nothing written: the model editor's **Preview**, or `POST …/model-previews`.
- A code model is not partitioned.

## Extract runs

An extract model's run is read by the tenant's worker, not by Volvel: a worker of the pool the data source's `worker:` names (the default pool without it) takes the read, reads the table in one snapshot, and hands Volvel the rows. Volvel then writes and tests them as it writes any model's rows, in one transaction. Readers of the table see the rows it had until that transaction commits.

```yaml
extract:
  source: old-records
  table: visit
  rename: { updated_at: changed_at }
  zones: { seen_at: America/Los_Angeles }
writeMode: merge
mergeKey: [visit_no]
incremental:
  by: changed_at
  lookback: 1 hour
```

- **Waiting for a worker.** The model run is Queued, and its page says "Waiting for a worker to read old-records.visit", until a worker takes the read. The same three cases apply as [for a code model](#code-models). When no worker is connected for 10 minutes, it fails: `No worker took the read of old-records.visit in time. Start a worker for this workspace, or let the instance start one, then run it again.` A read is never resumed: a worker that stops mid-read fails the run, and running it again reads from the start.
- **One snapshot.** Every row is read as it was at one moment of the source, whatever changes there meanwhile. The run's page shows that moment as **Snapshot**, and `snapshot` in `GET …/pipeline-runs/{id}` gives the source, the table, the source's clock (`at`) and the rows read. A SQL Server source is read in a snapshot when its database allows snapshot isolation, and row by row (read committed) when it does not: `snapshot.isolation` says which, and a read that was not one moment carries `snapshot.note`, the words the run's page shows, with the `ALTER DATABASE` that allows it. A SQL Server time without a zone is read to the microsecond, as Postgres keeps it.
- **Incremental.** The worker reads the rows whose `by` is from the table's highest value less `lookback`, included, to the moment the read was asked for, which is not included. `window` records both. The clock is that of Volvel's database. If `by` is an integer, the worker reads to the highest value in the snapshot, included. A merge merges them. A replace deletes the rows the table holds from the lower bound on, and writes the ones read. A history keeps them as versions and closes no key it did not read. The first run, and a full refresh, read every row of the source. The rows whose `by` is in the future are not written: they wait for their time.
- **Backfilled in slices.** An extract whose `by` is a timestamp or a date is backfilled as any incremental model is: each slice is a read of its own, of the rows whose `by` is in the slice's days, the day after its last excluded. A source too big for one run (`MODEL_ROWS_MOST`) is loaded this way, a slice at a time.
- **Deletes at the source are not seen by an incremental extract.** A row deleted at the source stays in the table, since an incremental read only reads rows that are there. A full refresh (`volvel run <model> --full-refresh`) reads every row and replaces the table, so a full refresh now and then, on a schedule of its own, takes deleted rows out.
- **The source's faults**, each said on the run, and each leaving the table as it was:

  | What happened | What the run says |
  | --- | --- |
  | The source is not reachable | `The data source "old-records" could not be reached at db.example.com, port 5432. Check its address.` |
  | The password is refused | `The data source "old-records" refused the user name or password.` |
  | The table or a column is gone, or its type now gives another column type or conversion than the deploy read (`numeric` to `varchar`, `timestamp` to `timestamptz`; `int4` to `int8` still runs) | `The table visit of the data source "old-records", or one of its columns, is gone or changed since the last deploy. Deploy again to read its columns.` |
  | The source cuts a statement off (5 minutes) | `The data source "old-records" took too long to answer.` |
  | The read takes longer than a model's run may (`MODEL_STATEMENT_TIMEOUT_MS`) | `Reading old-records.visit took longer than 5 minutes, the most one run may take (MODEL_STATEMENT_TIMEOUT_MS), and was stopped.` |
  | A value does not fit its column | `A value the run gave does not fit its column (row 2, column "level", chunk 1, line 3): … It is the row of old-records.reading whose reading_no 2.` |

- **As its deploy read the source.** A run reads the columns, and converts them, as the deploy that built the table read them, and checks them in its snapshot: a newer read of the table, such as the extract editor's **Read the tables again**, changes nothing a run does. After a run fails on a changed table, deploying again reads the table again, even when the extract did not change, and builds its table from what it reads.
- SQL models that read the extract's table run after it, as after any model: in a run with what reads it, and when its table changes.

## Tests

`tests` is a list of at most 50. They run in the run's transaction, after the rows are written and before they are kept. When one fails, nothing the run wrote is kept, the table keeps the rows it had, and the run ends as `tests failed`. The run keeps what it counted: the rows read from each input and the rows the SELECT gave, while `rows.inserted`, `rows.updated` and `rows.deleted` are `null`.

| Test | Fails when | Notes |
| --- | --- | --- |
| `not_null` | A row has an empty `column`. | |
| `unique` | Two rows hold the same values in `columns` (one to five of them). | Looks at the whole table, since a row written now may repeat one written before. |
| `accepted_values` | A row's `column` is not one of `values` (up to 200). | An empty value passes. A number is matched as a number. |
| `references` | A row's `column` is not in the `to` column of `table`, a table or a derived table. `to` is `id` when left out. | An empty value passes. |
| `sql` | Its `sql`, a SELECT of the rows that break a rule, gives any row. | `name` is required and no other test of the model has it. `description` says what the rule means. See [SQL tests](#sql-tests). |

All but `unique` look at the rows the run wrote: every row for `replace`, and for `append` and `merge` the rows added or changed by this run. A run that wrote no row passes them. A failed test keeps the count of rows that broke it, and up to 5 of them, by the table's column names. For `unique`, up to 5 values with the number of rows that hold each. Each failure is also said in a sentence, such as `"clinic" holds a value not in its list in 1 row.`

### SQL tests

A SQL test holds the rows to a rule the other tests cannot say, such as a day's completed visits never being more than its visits:

```yaml
tests:
  - type: sql
    name: completed_not_over_visits
    description: A day's completed visits are never more than its visits.
    sql: |
      select day, clinic, visits, completed
        from this
        where completed > visits
```

- **`this`** is the rows the run is writing, by the derived table's column names, with `id`, `created_at` and `updated_at`. It is the rows the other tests look at: every row for `replace`; the rows added or changed for `append` and `merge`; the current versions opened or changed for `history`; and for an incremental or partitioned model, only the rows of the run's window, never the rest of the table. A run that wrote no row gives `this` no row, so the test passes.
- **It may read** the tables and derived tables the model may read, by path, beside `this`. Its own table is `this`, never its path.
- **It is checked as a model's SQL is**: one SELECT, no writes, only the functions a query may call, no parameters, and only names the workspace has. It must read `this`. `volvel build`, every deploy and the console's editor check it. A deploy also asks Postgres to describe it against the table, so a column the table lacks refuses the deploy in Postgres's words: `Postgres cannot run the test` followed by the test's name and Postgres's error.
- **When it runs**, it runs in the run's transaction after the write, with the run's statement timeout. Its rows are counted, and only the first 20 are read and kept, with its columns in the order the SELECT gives them. A SQL test that gives a row fails the run as `tests failed`, says `The test "completed_not_over_visits" found 3 rows that break its rule: A day's completed visits are never more than its visits.`, and the table keeps the rows it had. The run's page and `volvel run` show its name, its description, the count and those rows.

For how to write one, see [Hold a model's rows to a rule](../../how-to/pipelines/test-a-models-rows).

## Statuses

A model's status is one word, the same on the pipelines list, a pipeline's page, the model editor and the table's page. It is worked out in this order: what is going now, what went wrong last, a pause, then whether its inputs moved on.

| Status | When | What readers of the table see |
| --- | --- | --- |
| Running | A run of it is going. | The rows of its last good run, until the run ends. |
| Queued | A run of it waits for its turn, for the models it reads, or for another run of itself. | The same. |
| Failed | Its last run failed. | The rows of its last good run. |
| Tests failing | Its last run's tests failed, so its rows were not kept. | The same. |
| Blocked | A model it reads did not succeed in its last run, so it did not run. | The same. |
| Never built | It has never run. | An empty table. |
| Paused | It has a schedule or inputs trigger and a pause holds it. | The rows of its last good run, or an empty table when it never ran. |
| Stale | An input changed after its last good run read it, or its last good run is older than `freshness.withinSeconds`. | The rows of its last good run. |
| Fresh | None of the above. | Rows built from the newest inputs. |

A pipeline shows the worst of its models' statuses: Failed, Tests failing, Blocked, Stale, Running, Queued, Paused, Never built, Fresh, in that order.

A run's own status is a different word, as the API and `volvel run` print it. A model run is `waiting` (for the models it reads or for another run of itself), `queued`, `running`, `succeeded`, `failed`, `tests_failed`, `blocked`, `skipped` (paused) or `cancelled`. A pipeline run, which is one start of one or more models, is `running`, `succeeded`, `failed` or `cancelled`.

## A pipeline's folder file

A pipeline is a folder that holds models, directly or in a folder under it. Its own models are the models directly in its folder. A folder of models inside it is a sub-pipeline. The models at the top of the folder of resources are in no pipeline.

The folder's optional file is `folder.yaml` in that folder, of kind `folder`. It is the same file for a folder of any kind, so its fields are on [the folder kind](../kinds/folder). The file `platform/vetbase/folder.yaml` is the folder file of the pipeline `vetbase`, and its resource path is `vetbase/folder`:

```yaml
title: VetBase
schemaVersion: 1
body:
  description: Copies VetBase visits from the old-records database each night, then counts them per clinic and day.
  icon: stethoscope
```

| Key | What it holds |
| --- | --- |
| `title` | The name a person reads in place of the path. It is the envelope's `title`, beside `schemaVersion`, as for every kind. |
| `description` | Plain text, at most 500 characters. The screens show it under the pipeline's name. |
| `icon` | An icon's name: lowercase letters, digits, `-` and `_`, such as `package`. |
| `order` | The names in the folder, in the order to show them: a sub-folder by its name, and anything else by the last part of its path. It does not change the order of a run. |

Any other key is refused: `revenue/folder (folder): /body must NOT have additional properties (schedule)`. A folder with no `folder.yaml` is a pipeline still, with no title and no description. These files are refused by `volvel build` and by the deploy:

- A `folder.yaml` in a folder with nothing else in it: `lab has a folder.yaml and nothing in it. Add something to the folder, or remove the file.` A folder of models in it counts.
- A `folder.yaml` at the top of the folder of resources: `platform/folder.yaml: the top of a folder of resources is not a folder, so it has no folder.yaml. Keep it in the folder it names, as <folder>/folder.yaml.`
- A file named as other kinds are, `platform/revenue.folder.yaml`: `platform/revenue.folder.yaml: a folder's file is platform/revenue/folder.yaml, in the folder it names.`
- Another resource whose path ends in `folder`: `reports/folder (query): reports/folder is the path of a folder's file. Give the query another name.`

The folder file's path is `<folder>/folder`, so a folder and a resource at the folder's own path do not clash. Fernhill's data source `lab` and its folder `lab/`, with `lab/folder.yaml`, are both there.

Before 0.13 the file was `pipeline.yaml`, of kind `pipeline`, with `description` alone. For one minor release, `volvel build` and `volvel deploy` read a `pipeline.yaml` as the folder's `folder.yaml`, with a warning: `platform/revenue/pipeline.yaml is now platform/revenue/folder.yaml. Run volvel upgrade to rename it.` `volvel upgrade` renames each `pipeline.yaml` to `folder.yaml`. A folder with both files is refused.

The file is a resource like a model: a deploy, `volvel pull`, a rollback, a clone and an export carry it. It is kept where it was last deployed from, as a model is: in the repository after `volvel deploy`, and in the console after a deploy of its draft. Its pause is the pipeline's, `PUT …/models/pauses/{folder}`, with the pipeline's path as `{folder}`, and is not in the file. A pause of a pipeline holds its sub-pipelines too.

In the console, the file's `description` is written in place under the pipeline's name on [a pipeline's page](../../../console/reference/screens/build/pipeline-page), and in its **Settings** tab, as a draft of the file. **New pipeline** on the Pipelines screen saves such a draft, with the description it asks for. A draft of a `folder.yaml` with nothing in its folder is refused when it is deployed, as the build refuses it. **New pipeline…** in the New model dialog writes no file: the pipeline is made by its first model. See [Describe a folder in folder.yaml](../../how-to/folders/describe-a-folder).

## Where the console writes each key

A model in the console is the same file, and each part of the editor writes some of its keys. The foot of each popover and tab says which, as "Writes writeMode · mergeKey". A key not in the table is written where the model is made: `sql` by the SQL editor, `language`, `source`, `entry`, `output` and `schemaSource` by a code model's **Code** tab, and `extract` by **Copy a table** and the extract editor (its foot in the New model dialog says "Writes extract · writeMode · mergeKey · incremental").

| Key | Written by, in [the model editor](../../../console/reference/screens/build/model-editor) |
| --- | --- |
| `writeMode`, `mergeKey`, `history`, `incremental`, `partition`, `keep` | The **How it updates** popover: **Rebuild the whole table**, **Add new rows**, **Rewrite recent days**, **Update rows by key** or **Keep every version**. An extract has no `partition` or `keep`; a code model has no `incremental`. Its foot: "Writes writeMode · mergeKey · history · incremental · partition · keep". |
| `triggers`, `freshness` | The **When it runs** popover: **Schedules**, **Also run when … change** and **If it falls behind**. Its foot: "Writes triggers · freshness". For a code model it also writes `worker`, `timeoutSeconds`, `memoryMb`, `retries` and `uses`, under **Runs on a worker**. |
| `columns`, `display`, `indexes`, `tests` | The **Columns** tab: **What it holds** (`columns.*.description`, and `columns.*.references` for a `uuid`), **Shown as** (`display`), **Look up fast** (one-column `indexes`) and a column's own **Tests**. An index of several columns in the file is shown read only, "set in the file". Its foot: "Writes columns · display · indexes · tests". |
| `tests` | The **Tests** tab: **Not empty**, **Unique**, **One of**, **Points to** and **SQL**. Its foot: "Writes tests". |
| `rules` | The **Access** tab: **Anyone who can read data** (`type: open`), **Rules decide** (`type: rules`) and **Only the all-rows permission** (`rules: { type: rules, rules: [] }`). A rule compares a column with the reader: their groups, an attribute of theirs such as their email, or them. Its foot: "Writes rules". |
| `description` | The line under the model's name. |
| `reads` | For a code model, the rail's **Lineage** sheet, "Tables it reads". Its foot: "Writes reads". |
| A model's path | **Name and path**, the pencil beside the name, which moves the model and its table. |

A setting the file has that a part cannot say, such as a merge that looks back hours on a date column, is shown as the file has it, and picking an option replaces it. A model the repository owns shows every part read only, until **Take over…**.

## Triggers

`triggers` says what starts a model by itself, besides a person, the CLI or the API asking. It holds at most 10. Left out, the model runs only when asked.

| Trigger | Fields | Starts a run |
| --- | --- | --- |
| `schedule` | `cron`, a five-field expression; `timezone`, an IANA name, default `UTC`. | At the times the expression gives. A model may have several. |
| `inputs` | `quietSeconds`, 0 to 86,400, default 60; `longestWaitSeconds`, 1 to 86,400, default 600. | When a table the SELECT reads has changed since the model's last good run read it, and has then been unchanged for `quietSeconds`, or has kept changing for `longestWaitSeconds`. A burst of writes starts one run. A change that a failed run of this version of the model read does not start it again. |
| `manual` | None. | Never by itself. It says that only a person, the CLI or the API starts the model, so it is the only trigger. |

A schedule and `inputs` run the models that read the model's table too, after it. A start by trigger is skipped when a run of the model is already waiting to start: that run reads the newest rows anyway. A slice of a backfill reads only its own days, so it does not cause a skip.

A pause holds a model's schedule and its `inputs`, and the runs a model it reads would start after it. A model, a pipeline, a workspace whose triggers are paused (a new dev workspace starts so) and the instance can each hold one. A run that a person asks for still runs the model asked for. Pause with `PUT …/models/pauses/<path>` and resume with `DELETE`; both need `trigger:write`.

When a model's last good run is older than `freshness.withinSeconds` (60 to 31,536,000), it is Stale and the workspace's failure alert is sent once, until a run succeeds. A slice of a backfill counts as a good run here only when the model has no other. A model that has never run is not stale.

Each model runs one run at a time. A workspace runs at most so many model runs at once, across every replica: the number a tenant admin set for it, from 1 to 10 (`modelRunsAtOnce` on the workspace, in its settings under **Model runs at once**), or until one is set the instance's `MODEL_RUNS_AT_ONCE` (2 by default). The runner reads a new number as it queues the next model, with no restart. More at once is more load on the database. `PATCH …/workspaces/<id>` takes `modelRunsAtOnce` (`workspace:write`), and the workspace answers with the number in force. One replica runs at most `MODEL_RUNS_PER_REPLICA` (2).

## The `platform/table-changed` event

A run that changed its table sends one event for the run, never one for each row. A run that changed nothing sends none, and a run sends no `platform/row-changed`. A flow or a script can start on it. The payload, as the [platform events](../platform-events) list it:

| Payload | Holds | What it is |
| --- | --- | --- |
| `table` | text | The derived table's path. |
| `model` | text | The model's path. |
| `run` | text | The model run. |
| `mode` | text | `replace`, `append`, `merge` or `history`. |
| `inserted` | number | Rows added. For a history, the versions opened. |
| `updated` | number | Rows changed. For a history, current versions changed in place. |
| `deleted` | number | Rows taken away. Never for a history. |
| `closed` | number | For a history only: versions closed because their tracked values changed. |
| `gone` | number | For a history only: versions closed because the SELECT no longer gave their key. |

## The routes

All are under `/tenants/{t}/workspaces/{w}`, and are listed with their fields in [the pipelines API](../api/pipelines). The command line uses `models/run` and `pipeline-runs/{id}`.

| Route | What it does | Needs |
| --- | --- | --- |
| `POST …/models/run` | Starts a pipeline run of a deployed model. `downstream` adds every model that reads it; `upstream` runs every model it reads first, extracts included; `to` runs only the models on a path from it to those named, at most 50, and goes with neither. `pipeline` (a pipeline's path, which is its folder's) in place of `model` runs every deployed model of that pipeline and of its sub-pipelines, in run order, and with `downstream` what reads them outside it; a model it reads outside the pipeline is read as it is. `check: true` starts nothing, and says what would run, with each model's `window` (what its run would rewrite), `whole`, and `running` (a run of it that is going). `full: true` runs a full refresh. `range: { from, to }` runs a backfill, sliced by `slice` (`day`, `week` or `month`), given beside `range`, not inside it. Answers 201 with the pipeline run. An optional `idempotencyKey` makes a repeat answer the first run. Refused with 404 for a model that is not deployed and 400 for `downstream` with `to`, or a `to` that does not read the model. | `model_run:write` |
| `GET …/pipeline-runs` | Pipeline runs, newest first, up to 200 a page; filtered by `model`, `table`, `folder` (a pipeline's path) or `status`. | `model_run:read` |
| `GET …/pipeline-runs/{id}` | A pipeline run and each model's run in it, in the order they run, with rows, tests and error. | `model_run:read` |
| `POST …/pipeline-runs/{id}/cancel` | Cancels the model runs that wait or are queued. A running one has its statement canceled and its transaction rolled back. A cancel that comes while the rows are being saved is too late: the run ends `succeeded`, and its `error` says so. | `model_run:write` |
| `POST …/pipeline-runs/{id}/retry` | A new pipeline run that says which run it retries. With no body, the same models, asked for the same way: a pipeline's run runs the models of the pipeline then. With `{"only": "failed"}`, the models of the run that failed, failed their tests, were blocked or were canceled. With `{"model": "<path>"}`, that model of the run alone, and with `"downstream": true` too, it and every model of the run that reads it, directly or not. Each model reads its inputs again. Refused with 409 for a run that has not ended and for `only` when no model failed, with 404 for a model that is not in the run, and with 400 for `only` with `model`, or `downstream` without `model`. | `model_run:write` |
| `GET …/models/status` | Each deployed model's current and last run, whether its inputs changed, whether it is stale or paused, and when its schedule next runs. | `model_run:read` |
| `GET …/models/{path}/partitions` | A partitioned model's partitions and the last run that wrote each, newest first, at most 366. Refused with 409 for a model that is not partitioned. | `model_run:read` |
| `PUT …/models/pauses/{path}`, `DELETE …/models/pauses/{path}` | Pauses or resumes a model or a pipeline (`{path}` is the pipeline's path). | `trigger:write` |
| `POST …/models/check` | Checks a model as its deploy will, without saving it, and returns the tables its SQL reads and the columns it gives. | `resource:read` |
| `POST …/models/preview` | Runs the SELECT read-only, as the caller, and returns up to 1,000 rows (100 unless `limit` says) and, with `mergeKey`, the key values that repeat. | `sql:read` |
| `GET …/models/graph` | The models, the tables they read, the order they run in, and each pipeline with what its `folder.yaml` says and where the file is kept; with `drafts=true`, as the drafts will make it. | `resource:read` |

A run that ended has a page in the console, [the pipeline run page](../../../console/reference/screens/operate/pipeline-run), which starts the retries above. A run records where it was asked from: `console`, `cli`, `api`, `assistant` or `trigger`. A request with the header `x-volvel-client: cli` is recorded as from the CLI. The permissions are in [the permissions reference](../../../administer/reference/permissions).

## 409 `derived_table`

Every write to the rows of a derived table, by a person, the API, a script, a page action or an app, is refused with status 409 and the code `derived_table`: `Built by revenue/clinic_summary. Change the model, not the rows.` The table's own write rules refuse it too, so a write that got past the API is refused in the database. See [error codes](../errors#derived_table).

## Related

- [The model kind](../kinds/model)
- [The folder kind](../kinds/folder)
- [The pipelines API](../api/pipelines)
- [Run models from the command line](../../how-to/pipelines/run-models-from-the-cli)
- [Write a model in the repository](../../how-to/pipelines/write-a-model-in-the-repository)
