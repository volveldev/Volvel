# Decision 0026: a data source's schema is kept as versions, and a change is checked against what reads it

Status: **accepted** by the owner, 2026-12-07. See "Owner's decision" at the end.
Date: 2026-12-07.
Prompted by: #585, part of 0.12.0 (#414). Built by #597 (the data and the API) and #599 (the source page).
Builds on: decision 0018 §5 (a worker describes a source's table; deploy waits 30 seconds, then uses the last description), §6 (one type map) and §8 (sources have no change marks). Agrees with decision 0023 (#582) on how a column of each connector is described, and decision 0024 (#583) on reading a source only a worker reaches.

## Summary

A data source belongs to someone else. Today Volvel learns that a column was dropped or retyped when the nightly extract fails. This decision keeps what workers read of a source's tables as a history, reads the tables extracts copy on a schedule, and, when a change would break something, says what it breaks before the run fails.

1. **The history is a version per change, not a row per read.** A new version of a table's description is kept only when a read finds it different from the last one. Each version holds the whole description, the changes from the version before, when it was first and last seen, the task that read it, and what asked (deploy, run, schedule, a person). `data_source_description` stays the last description, so nothing that reads it today changes.
2. **An extract runs against the version its deploy built the table from**, not the newest read. Today a run takes the newest description (`extract-run.ts:79-81`, `:194`), which the extract editor's reads already change between deploys (`routes/source-reads.ts:244`, `:321`). With reads on a schedule, that would let a changed source flow into an old table without a deploy.
3. **Descriptions are taken** at deploy (as now), at each extract run (from the check the run already makes, at no extra cost to the source), **every 6 hours for each table an extract copies**, and when a person asks ("Read again"). A table no extract copies is read only when a person asks.
4. **Changes are compared in the platform's terms**: through the one type map, per connector. A change that maps to the same column type and conversion (an `int4` that becomes `int8`, a `varchar(40)` that becomes `varchar(80)`) is a note, and the run no longer fails on it as it does today (`packages/worker/src/source.ts:418-422`).
5. **"Breaks" is found by checking, not guessed.** When a change breaks an extract (a copied column gone or retyped, or the table gone), the SQL models downstream are checked against the extract's table as a deploy would make it from the new description: each model's SELECT is described by Postgres, as a deploy describes it, against stand-in tables in `pg_temp`, in a transaction always rolled back. Measured: five models in 7 ms, with no lock on any real table.
6. **A finding** names the change, the extract it breaks, the models that break with Postgres's own words, and what to do. It is shown on the source page, the extract and model editors, the pipeline graph and the deploy review, in the same words, and sent **once** through the workspace's failure alert.
7. **Nothing of this is in the repository.** It is the instance's record of a database it does not own. The CLI shows it (`volvel sources`).

## Context

| Fact | Evidence |
| --- | --- |
| One description per table, keyed `(workspace_id, source, table_name)`, null for a table that is gone | `packages/db/migrations/0129_data_source_description.sql` |
| Every `describe-source` task writes it, whoever asked: a deploy, the extract editor's table list, its "Read again", its preview | `kernel/data/source-descriptions.ts:78-121`; `routes/source-reads.ts:244`, `:321` |
| A run takes the newest description, and builds both its conversions and its check (`expect`) from it | `kernel/data/extract-run.ts:79-81`, `:181-194` |
| The run's check compares each column's source type name (`typname`), not its platform type | `packages/worker/src/source.ts:416-422` |
| The run's check already reads the table's columns, in its snapshot, before any row | `packages/worker/src/source.ts:417` |
| A deploy reads the table again only when the extract changed or nothing was read here | `kernel/data/source-descriptions.ts:354-356` |
| A task's result may be at most 256 KB | `kernel/execution/tasks.ts:57`, `routes/worker.ts:498` |
| A description holds at most 500 tables and 1,600 columns a table | `kernel/data/source-descriptions.ts:54-56`, `:112` |
| The description is never exported; a clone borrows the tenant's other workspaces' descriptions | `kernel/tenancy/tables.ts:316-324`; `lastDescriptions`, `source-descriptions.ts:174-212` |
| A deploy's SQL model is described by Postgres through a temporary view, which runs nothing | `kernel/data/derived.ts:251-290` |
| A deploy's dry run (`previewDrafts`) deploys in a transaction it rolls back, real tables included | `kernel/drafts.ts:226-265` |
| Alerts go through the workspace's failure alert, kept on the record they are about, as a pipeline run's and a stale model's are | `kernel/execution/alerts.ts:28`, `:122-170` |
| Health checks run on the control plane every 10 minutes | `kernel/data/health.ts:9`, `:118-136` |

### What was measured

On the dev Postgres 18, the shared MySQL 8.4 and SQL Server 2022 Developer, each in a database of its own: Fernhill's old records (4 tables, 35 columns, as `examples/fernhill/setup/old-records.mjs` makes them) and a schema of 500 tables of 13 columns each (a key and 12 columns of the types each engine's map must handle). Times are the median of 20 reads after 5, from Node with `pg`, `mysql2` and `tedious`, over the loopback.

**Reading the catalog.** Postgres: the worker's own two statements (`source.ts:321-381`). MySQL: `information_schema.columns` and `key_column_usage`. SQL Server: `sys.columns`, `sys.types`, `sys.objects` and `sys.indexes`.

| | One table (Fernhill `visit`) | Fernhill, 4 tables | One table of 500 | All 500 tables |
| --- | --- | --- | --- | --- |
| Postgres 18 | 1.7 ms | 2.0 ms | 4.0 ms | 16.8 ms |
| MySQL 8.4 | 1.2 ms | 1.3 ms | 1.1 ms | 38.5 ms |
| SQL Server 2022 | 1.4 ms | 4.4 ms | 1.2 ms | 31.8 ms |

Postgres's key statement reads every key of the schema even when one table is asked for (3.2 of the 4.0 ms with 500 tables); filtering it by the tables asked is a small fix.

**Locks on the source.**
- Postgres: the read takes `AccessShareLock` on catalog tables only, never a lock on a user table. It answered in 2.5 ms while another session's `ALTER TABLE visit` held `ACCESS EXCLUSIVE` on `visit` (it saw the committed shape), and an `ALTER TABLE` went through in 1 ms while the read's snapshot was open.
- MySQL: `information_schema` and `SHOW COLUMNS` answered in 1.9 and 0.8 ms while an `ALTER TABLE visit` waited for its metadata lock behind an open transaction. A `select … limit 0` on the table, in the same state, waited until `lock_wait_timeout` (5 s). So a describe must use the catalog, never touch the table. Inside a consistent snapshot taken before an `ADD COLUMN`, `information_schema` still gave the old 10 columns, and reading the table failed with `ER_TABLE_DEF_CHANGED` (1412).
- SQL Server: while an `ALTER TABLE` in an open transaction held a schema-modification lock on `visit`, the catalog read of that table, of its schema, or through `INFORMATION_SCHEMA`, waited until `LOCK_TIMEOUT` (5 s), under read committed and under snapshot isolation alike. Another table answered in 26 ms. Under read uncommitted it answered in 14 ms with **11 columns**: the uncommitted one included. A snapshot read of a table altered after the snapshot began failed with 3961.

**The task's result.** A whole schema of 500 tables of 13 columns is 508,012 bytes as a `describe-source` result, about 1 KB a table, past the 256 KB a task may report: 258 such tables fit. Today the extract editor's "Read the tables again" on such a schema would be refused.

**Checking five models after a change.** A derived table like Fernhill's `vetbase/visits` (50,000 rows) and five SQL models downstream: two read it, two read those, one reads it alone. The change: `fee_amt` became text and `status` was dropped. In one transaction, rolled back: a temporary table shaped as the extract's table would be, then for each model in the graph's order a temporary view of its SELECT (as `derived.ts:251` describes one), its columns read, and a temporary table of those columns for the next model to read; a savepoint around each model so one failure does not end the rest.

| Model | Found |
| --- | --- |
| `daily_visits` (reads the extract) | breaks: `function sum(text) does not exist` |
| `branch_month` (reads `daily_visits`) | not checked: reads a model that breaks |
| `fee_bands` (reads the extract) | breaks: `operator does not exist: text > integer` |
| `band_counts` (reads `fee_bands`) | not checked: reads a model that breaks |
| `late_changes` (reads the extract) | fine: `visit_no bigint, delay interval` |

7.1 ms after connecting, 11.9 ms with a new connection. With only a column added, all five were fine. The other way, changing the real derived table in a transaction rolled back (as `previewDrafts` would), took 40 ms but held `ACCESS EXCLUSIVE` on it: a person's read of the table waited until it was cut off at 3 s.

**What a version costs.** A description stored as `jsonb` is 1,204 bytes for 10 columns and 7,001 bytes for 60; a change is about 160 bytes. A table changed weekly makes 52 versions a year: 63 KB at 10 columns, 364 KB at 60. Read every 6 hours and unchanged, it makes none.

## Decision

### 1. The history: a version per change

`data_source_description` stays as it is: the last description of each table, read by `lastDescriptions`, the deploy and the editor, with `described_at` the time of the last read. Beside it, a new table of **versions**:

| Column | What it holds |
| --- | --- |
| `id`, `tenant_id`, `workspace_id`, `source`, `table_name` | Whose, and which table |
| `description` | The whole description, in the connector's shape (decision 0023), or null for a table that is gone |
| `changes` | What differs from the version before, worked out when the version is kept (section 4), as `[{ column?, change, from?, to?, weight }]` |
| `first_seen_at`, `last_seen_at` | The read that found it, and the last read that found it unchanged |
| `task_id`, `asked` | The task that read it, and what asked: `deploy`, `run`, `schedule`, `person` |
| `asked_by` | The member, when a person asked |

- A read that finds the table **as the last version has it** only moves that version's `last_seen_at` and the description's `described_at`. A read that finds it **different** keeps a new version.
- The first read of a table is its first version, with the change `first read`.
- A table **gone** is a version with no description. A table **back** is a version whose changes are against the last version that had it, so "back, as it was" and "back, with `fee` retyped" read differently.
- A read of the whole schema (the editor's, the source page's) is asked a few tables at a time, so a result never passes 256 KB: the names first, then at most 200 tables a task. A table not in the schema any more is kept as gone, as today (`source-descriptions.ts:109-120`), and no longer for schemas under 500 tables only.
- **Kept**: every version of the last 400 days, and at least the last 20 of each table, trimmed by the instance's upkeep. The owner may choose otherwise (Open for the owner).
- **The version a deploy built from** is kept on the extract (its derived table's catalog entry names the version). It is never trimmed while an extract names it.
- **Export, clone, removal.** Versions are not exported, as the description is not (decision 0018): they describe the database bound where the tenant was, and are read again where it arrives. A clone starts its own history at its first read, and borrows the tenant's descriptions until then, as today. They are removed with the workspace and the tenant, as the description is.

### 2. A run reads what its deploy built

An extract's run takes its conversions and its check from the version its deploy built the derived table from, not from the newest read. A newer read changes nothing about a run until a deploy takes it. The run's own check then compares, in its snapshot, the source as it is with that version (section 4's comparison): a change the version and the table can still take passes; one they cannot fails the run with today's words (`sourceChanged`), and is kept as a version and a finding.

The deploy's rule for reading again (`describeExtracts`) is unchanged, with one addition: a deploy reads again a table whose extract has an **open finding**, so that "deploy again to take the new columns" does what it says.

### 3. When a description is taken

| When | Which tables | Cost to the source |
| --- | --- | --- |
| At deploy (as now, decision 0018 §5) | The tables of the extracts being deployed, when they changed or have no description here, and those with an open finding | One task, two catalog statements |
| At each extract run | Its own table, from the check the run makes in its snapshot (`source.ts:417`), returned with the run's result and with its failure | None: the read is already made |
| On a schedule, **every 6 hours** | The tables extracts deployed in the workspace copy, one task per source naming all of them | One task, two catalog statements |
| When a person asks: "Read again" on the source page or the editor, or the assistant asking for them | The table, or the whole schema in parts | One task per 200 tables |

- The schedule runs beside the health check (`checkDueSources`), every bound source with a deployed extract whose last scheduled read is older than the interval, a few at a time. A source with a `describe-source` task already queued or running is not asked again, so a pool with no worker online holds one waiting task per source, which expires after its kind's 10 minutes, and the page says when the table was last read.
- The scheduled read is always a worker task (decision 0018: the control plane never reads a source to know its columns), for every connector and for sources only a worker reaches (decision 0024): nothing differs.
- **A table no extract copies is not read on the schedule.** Its versions come from what people ask for. Its changes are kept and shown, and make no finding: nothing reads it.
- **Per engine, the read is the catalog's, never the table's**, with a short wait for locks: Postgres's catalog (no user table locked); MySQL's `information_schema` (a statement on the table queues behind a waiting `ALTER`); SQL Server's `sys` views under read committed with `SET LOCK_TIMEOUT 5000` (never read uncommitted, which reported a column an open `ALTER` had not committed). A read cut off by a lock says "the table was being changed; read again shortly" and keeps nothing.

### 4. Comparing

A description is compared column by column, by name, in the platform's terms: each column's **column type and conversion**, as the one type map gives them for its connector (decision 0018 §6, decision 0023 per connector), and its source type as written (`varchar(40)`, `numeric(9,2)`, `tinyint(1)`), for the notes.

- **The type as written, per connector**, from decision 0023's described column (accepted 2026-12-07): MySQL's `columnType` as it is; SQL Server's `type` with its `maxLength`, `precision` and `scale` (`varchar(12)`, `decimal(9,2)`, `nvarchar(max)`); Postgres's column, which decision 0023 leaves as it is, gains an optional `shown` from `format_type(a.atttypid, a.atttypmod)` in the worker's describe. A Postgres column read before it has no `shown`: a widening against it (`varchar(40)` to `varchar(80)`) is not seen, and the next read gives the version its `shown` without counting that as a change.
- **The column type and conversion** come from the connector's own map, `columnType(column)` (decision 0023). The run's check (#606) compares those, which takes in decision 0023's rule that MySQL's `columnType` counts where it changes the map (`tinyint(1)`, `unsigned`, `bit(n)`).

| Change | Weight for a column an extract copies | Said |
| --- | --- | --- |
| A column added | offered | "New column `vet_note` (text). Deploy the extract again to copy it" (or "add it to `columns:`" when the extract lists its columns) |
| A column dropped | **breaks** the extract | "`status` is gone" |
| Retyped, to another column type or conversion | **breaks** the extract | "`fee_amt` is now `varchar(12)` (text); it was `numeric(9,2)` (number)" |
| Retyped, to the same column type and conversion | note | "`visit_no` is now `bigint`; it was `integer`. Its column holds it as before" |
| Nullable now | note, naming a `not_null` test on it | "`notes` may now be empty. The test `not_null notes` may fail" |
| Not null now | note | |
| The key changed | note | |
| The table gone | **breaks** the extract | "The table `visit` is gone from old-records" |
| The table back | closes what its going opened, when it is back as the extract was built | |

- A column no extract copies (an extract that lists its `columns:` without it) is compared for the history and weighs nothing.
- **A rename is not guessed.** It is a drop and an add. When exactly one copied column is dropped and one column of the same column type is added in one version, the finding offers the extract's `rename:`: "If `fee_amt` was renamed to `fee`, add `rename: { fee: fee_amt }` to the extract: its table keeps `fee_amt`, and nothing downstream changes."
- The history's changes are against the version before. A **finding**'s are against the version the extract's deploy built from, so a change made and undone between two reads closes its finding.

### 5. What "breaks" means

A change breaks an **extract** when its next run would fail: a copied column gone or retyped to another column type or conversion, or its table gone. Then the **models downstream** are checked:

- The extract's table is made as a deploy would make it from the new description (`extractTyped`), as a temporary table, in a transaction on the tenant's data store that is always rolled back.
- Each SQL model downstream, in the graph's order, has its SELECT rebuilt (`rebuiltSelect`) against a catalog in which the extract and each model already checked are those temporary tables, and described as a deploy describes it (`derived.ts:251`). A model Postgres refuses **breaks**, in Postgres's words. A model that is described keeps a temporary table of its columns for the models after it; where a column's type changes, the finding says the deploy will retire and refill it (decision 0013).
- A model that reads one that breaks is **not checked**, and says so.
- A code model downstream is **not checked**: its table is its declared output's, which does not change, and its code is not run. The finding lists it as reading the changed table.
- A table gone breaks its extract only: the models downstream keep their rows and are not run on rows the extract never had (as #574's blocked runs), and the finding says so.
- A column added breaks nothing (measured: all five models fine).

The check runs on the control plane when a read keeps a version that breaks an extract, and again when a deploy changes a model downstream of an open finding. It is not run for notes or offers.

### 6. The finding, and where it is said

A **finding** is kept per extract and per version that breaks it: the change, the extract, the models that break with their words, the ones not checked, when it was found, the alert sent, and when and why it closed (deployed, changed back, the extract removed, the source unbound). One finding is open per extract at a time: a newer version that breaks it replaces it.

The words are made in one place and shown the same everywhere (POLISH-002, POLISH-013):

> **old-records changed on 7 December at 14:20, and it breaks vetbase/visits.** `fee_amt` is now `varchar(12)` (text); it was `numeric(9,2)` (number). The extract's next run, at 02:00, will fail. Deploying it again would break vetbase/daily_visits (`function sum(text) does not exist`) and vetbase/fee_bands (`operator does not exist: text > integer`); vetbase/branch_month and vetbase/band_counts read those. Change the models, then deploy again. [Open vetbase/visits] [Read again]

| Where | What |
| --- | --- |
| The source page (#599) | The finding at the top, and on its table with the table's history |
| The extract's editor | The finding, with "Deploy again" once the models are changed |
| A broken model's editor | "A change in old-records breaks this model: `function sum(text) does not exist`" |
| The pipeline graph | The source node and the extract marked, the broken models marked, the graph's data carrying the finding (`workspaceModelGraph`) |
| The deploy review and `volvel deploy` | A line on the extract and on each downstream model, from the same check |
| An alert | Once per finding, through the workspace's failure alert (handler script, notification connection, or both), kept on the finding as a pipeline run's is (`alerts.ts:28`) |
| The assistant (#601) | Reads the findings and the history to answer "what changed in old-records?" |

Notes and offers are shown in the history and on the table; they are not findings and are not sent.

### 7. In the repository, and the CLI

Nothing of this is in a file. A repository says which table an extract copies; what that table looks like now is the instance's record of a database the tenant does not own, read where it is bound. "In the console / In the repository" therefore shows the schema in the console only, and says so on the source page.

The API: `GET …/data-source-schemas/*` gives a source's tables with their last description, when and how each was last read, their versions newest first (paged), and the open findings. "Read again" stays `POST …/data-source-reads/*`, which keeps `asked: person`.

The CLI: `volvel sources [<path>] [--table <name>] [--json]` lists the workspace's sources with their state and open findings, or shows one source's schema as last seen, its history and findings; `volvel sources read <path> [--table <name>]` asks a worker to read again and waits 30 seconds, as a deploy does.

## Consequences

- A broken extract is said hours before its run, not at 2 a.m., for changes made more than 6 hours before it.
- A run no longer fails on a change its table can take (`int4` to `int8`); one that can't take it still fails, in today's words.
- The extract editor's reads stop changing what the next run does: only a deploy does.
- Per source with extracts: four tasks a day and two catalog statements each, a few milliseconds on the source, with no lock on its tables. A worker starts a task process for each, as for any task.
- A whole-schema read of a large source is several tasks, not one refused one.
- A new table of versions, a new table of findings, a new alerted record, a migration, a scheduled loop beside the health check, a route, a CLI command.
- The per-engine readers (#590, #591) must map their engine's "gone" errors to `sourceChanged`: MySQL 1146, 1054 and 1412; SQL Server 208, 207 and 3961; Postgres 42P01 and 42703, as now.

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| A row per read | A table read every 6 hours makes 1,460 identical rows a year. Versions make one per change |
| Change rows only, no whole descriptions | The schema on a past date must be replayed, and changes cannot be worked out again when a type map changes (decision 0023 adds two). A description is 1.2 to 7 KB, and kept only on change |
| The run keeps using the newest read | A read between deploys changes the next run's conversions and check while the table stays as built: a column's values land under a type the table was not made for |
| Guess what breaks from names in the SQL | Misses types: `sum(fee_amt)` breaks when `fee_amt` becomes text, and its name is still there |
| Change the real derived tables in a rolled-back transaction, as `previewDrafts` does | Measured: a reader of the table waits for the whole check. The stand-ins in `pg_temp` take no lock on real tables |
| Describe on the control plane for sources it reaches | Decision 0018: a source's columns are read by a worker. One path for every source, including those only a worker reaches |
| Describe every table of a source on the schedule | Most are never copied; reading them costs the source and keeps versions nobody looks at. A person reads them when they want them |
| Read uncommitted on SQL Server, to avoid waiting on a schema lock | Measured: it reported a column an open `ALTER` had not committed |
| Alert every read that finds a source still changed | Repeats one fact every 6 hours. One alert per finding |
| Keep the schema in the repository, as a lock file | The repository does not own the source; the schema would be stale the moment it is committed |

## Open for the owner

| Question | Recommendation |
| --- | --- |
| How often the tables extracts copy are read | Every 6 hours, as an instance setting. Shorter finds changes sooner at four tasks a day per source each time it is halved |
| How long versions are kept | Every version of the last 400 days, and at least the last 20 of each table |
| Who the alert goes to | The workspace's failure alert, as a failed pipeline run's. Not a new setting on the source |
| A table no extract copies | Read only when a person asks; its changes kept and shown, never alerted |

## Owner's decision (2026-12-07)

The owner accepted this record as written, every recommendation and default ("Accept all"):

| Question | Decision |
| --- | --- |
| The history | A version kept only when a read finds the table changed (section 1) |
| When tables are read | At deploy, at each extract run, every 6 hours for the tables extracts copy (an instance setting), and when a person asks (section 3) |
| What breaks | The SQL models downstream checked against stand-in tables in a transaction always rolled back (section 5) |
| The finding | One finding, shown on the source page, the editors, the graph and the deploy review, sent once through the workspace's failure alert, and listed by `volvel sources` (sections 6, 7) |
| How long versions are kept | Every version of the last 400 days, and at least the last 20 of each table |
| A table no extract copies | Read only when a person asks; its changes shown, never alerted |

Decision 0023 (#582, #608) was accepted the same day. Section 4 takes the type as written from its described column, as above.
