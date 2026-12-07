# Decision 0018: an extract reads its data source on the tenant's worker

Status: **accepted** by the owner, 2026-12-05. See "Owner's decisions" at the end.
Date: 2026-12-05. Amended 2026-12-06 (#574): an extract whose data source is not set up deploys to a dev workspace with a warning, and production refuses it. See the amendment at the end. Amended by 0024 (2026-12-07): §1, §2, §4, §7 and the owner's decisions, for sources reached by workers only.
Prompted by: #510, part of 0.11.0 (#413).
Amends: decision 0001, its inventory row for data sources and its owner's decision on them (section 9).
Builds on: decision 0012 (a model's write), 0013 (a derived table), 0014 (model runs), and decision 0016 (a worker lands a model run's rows in a staging table, #508, #535), whose landing session an extract lands through.

## Summary

An **extract model** copies one table of a bound data source into a derived table, so SQL models can join it. The owner decided that extracts run on the tenant's worker from the start, and land their rows through the same path as code models, so that a source on the client's own network (0.12) needs nothing new.

1. **An extract is a task**, of a new kind `extract`, queued by the model run on the worker pool the data source names. The worker reads and lands the rows in decision 0016's staging table, as gzipped CSV chunks; the control plane writes them, as decision 0012 says.
2. **The task is given the one source it names**, by `GET /worker/tasks/:id/source`, while it holds the task. The password lives in the task's own process for the task's life, is never written to disk, and each serve is audited without it.
3. **The read is one snapshot**: one `repeatable read, read only` transaction, one cursor, 5,000 rows a fetch, every value taken as Postgres's own text. Measured: 1,000,000 rows of 12 columns in 8 s, the same rows and the same sum as at the start while another session changed the table 1,062 times.
4. **The network**: a standalone worker on the client's network needs nothing. A managed worker already reaches public addresses. A private address is opened for **one worker's user at a time**, for the bound sources of the tenant it serves, and only inside networks the operator lists on the worker host (`WORKER_SOURCE_ALLOW`). Tried on the worker host's own rules in Docker.
5. **Deploy describes the source table through a worker task**, `describe-source`, and keeps the last description when no worker answers.
6. **One type map**, in `@volvel/manifest`, for sources and derived tables. Each entry says the column type and the conversion. A SQL model's SELECT must write the conversion (as today); an extract applies it.
7. **What stays on the control plane in 0.11**: apps' reads and writes of a source, its table list, its health checks, and scripts' `uses.sources` calls. They are decision 0001's named exception, unchanged.

## Context

| Fact | Evidence |
| --- | --- |
| Every read of a source today is made by the control plane, through a pool of 4 with a 15 s statement limit and an egress-guarded lookup | `kernel/data/sources.ts:120-164` (`openSource`), `packages/db/src/external.ts:43-63` |
| A script's source reads are proxied through the control plane, if the script declares `uses.sources` | `routes/worker.ts:1055-1070` |
| A task is given the one thing it names, while the worker holds it | `routes/worker.ts:480-515` (`/worker/tasks/:id/connection`), `heldTask` (`kernel/execution/tasks.ts:165-179`) |
| A task runs in a process of its own, given what it needs at its start and able to ask for nothing | `packages/worker/src/worker.ts:798-880` (`#task`), `runner.ts:134` |
| Task kinds are `describe`, `deliver`, `test-connection` | `kernel/execution/tasks.ts:15` |
| A failed task's message is redacted of the values it was given | `kernel/execution/served.ts:115-123` (`taskValues`) |
| The worker host leases a worker per tenant, and starts each as a user of its own (`MANAGED_WORKER_UID` + slot) | `routes/worker-host.ts:30-80`, `packages/worker/src/host.ts:313`, `:351` |
| The host's firewall matches all workers' users at once: they reach the control plane, the name servers, `WORKER_EGRESS_ALLOW` and public addresses, and are refused private, loopback and link-local ones | `deploy/image/volvel-worker-host:6-11`, `:96-104`, `:156-170` |
| `WORKER_EGRESS_ALLOW` is set on the worker host, for every tenant's scripts at once | `apps/control-plane/src/config-vars.ts:433` |
| The worker package has no Postgres driver | `packages/worker/package.json` |
| The `data_source` kind's body is `connector: "postgres"` and nothing else | `packages/manifest/src/kinds.ts:1966-1981` |
| Two type maps: `platformType` by `information_schema.data_type`, `COLUMN_TYPE` by `typname` | `kernel/data/sources.ts:248-259`, `kernel/data/derived.ts:47-64` |
| Sources have no change marks; the marks are for workspace tables | `kernel/data/marks.ts`, decision 0014 §5 |

## What was tried

On the dev Postgres (18), in a database of its own. The source was a 12-column table of 1,000,000 rows (206 MB) with a `citext`, an enum, a domain over `int4`, a `numeric(12,2)`, a `timestamp` without a time zone with microseconds, a `timestamptz`, a `text[]`, a `jsonb` and a `uuid`, read by a login role granted only `select`. The reader was a Node script with `pg`, as a worker's task process would be. Landing was stood in for, since decision 0016 was not yet settled, by inserting each chunk into an unlogged table on the platform's side with `jsonb_to_recordset` and a cast to each declared column. Decision 0016 measured the landing itself (gzipped CSV through `COPY` into an unlogged staging table, 1.8 to 8 s for 1,000,000 rows), so the figures below are for the read; the stand-in's landing time is not the one an extract will have.

**The read, in one snapshot.** `begin isolation level repeatable read read only`, a `count(*)` and `sum(amount)` as the first statement (which takes the snapshot), then `declare … no scroll cursor` and `fetch 5000` until empty.

| Fetch size | Whole read (s) | Of which fetching (s) | Rows a second | Largest chunk, gzip NDJSON | Peak memory of the process |
| --- | --- | --- | --- | --- | --- |
| 1,000 | 11.3 | 4.6 | 88,000 | 61 KB | 225 MB |
| 5,000 | 11.7 | 4.6 | 86,000 | 303 KB | 283 MB |
| 20,000 | 12.2 | 4.9 | 82,000 | 1.2 MB | 347 MB |
| 5,000, values as text | **8.0** | 3.0 | **126,000** | 325 KB | 293 MB |

The rest of the time is turning rows into NDJSON and compressing them. The whole table was 318 MB of NDJSON, 66.5 MB compressed. Fetch size barely changes the speed; it sets the chunk size and the memory.

**Consistency.** With a second session moving amounts between rows, inserting rows and deleting rows, in 1,062 transactions during the read: the extract landed 1,000,000 rows with `sum(amount)` 6,849,315,000.00, exactly the count and sum of its first statement. The table by then held a different sum. Every one of the 998,938 rows still in the source matched what was landed, column for column, microseconds included.

**What the open snapshot costs the source.** `pg_stat_activity.backend_xmin` was set for the whole read: the source cannot vacuum rows deleted or updated after the snapshot until the extract ends. On a busy source a long extract makes its tables grow until then.

**An exported snapshot.** The read-only role could call `pg_export_snapshot()`, and a second connection with `set transaction snapshot` saw the same 1,000,011 rows while a third saw 1,000,012. So a later extract can read several tables, or one table in parallel, at one moment. Not needed in 0.11.

**Values as text.** With `pg`'s default parsers, in a worker process whose time zone was `Europe/Madrid`:

| Source value | Default parsers, as JSON | As Postgres's text |
| --- | --- | --- |
| `timestamptz '2026-01-01 00:00:00.123456+00'` | `2026-01-01T00:00:00.123Z` (microseconds lost) | `2026-01-01 00:00:00.123456+00` |
| `timestamp '2026-01-01 08:30:00.5'` (no zone) | `2026-01-01T07:30:00.500Z` (moved by the worker's own zone) | `2026-01-01 08:30:00.5` |
| `date '2026-03-05'` | `2026-03-04T23:00:00.000Z` (the day before) | `2026-03-05` |
| `9007199254740993::bigint`, `12345678901234567.89::numeric` | strings, exact | the same |

A worker on a client's machine (0.12) runs in that machine's zone, so the default parsers would land wrong dates. Read as text and cast by Postgres on the platform's side, nothing moved, in a run made in `Europe/Madrid`. Taking values as text was also a third faster.

**The firewall.** The worker host's script ran unchanged in a `node:24-alpine` container with `NET_ADMIN`, on the dev stack's Docker network, and loaded its table. The Postgres container (172.19.0.2:5432) was then refused to users 10001 and 10002, as any private address is. Then, as a worker's start would:

```
table inet volvel_workers {
  set slot10001_4 { type ipv4_addr . inet_service; }
  set slot10001_6 { type ipv6_addr . inet_service; }
}
insert rule inet volvel_workers workers meta skuid 10001 ip daddr . tcp dport @slot10001_4 accept
insert rule inet volvel_workers workers meta skuid 10001 ip6 daddr . tcp dport @slot10001_6 accept
add element inet volvel_workers slot10001_4 { 172.19.0.2 . 5432 }
```

User 10001 connected to 172.19.0.2:5432; user 10002 (another tenant's worker) was refused; user 10001 was refused port 22 of the same address. After `flush set inet volvel_workers slot10001_4`, as the worker's exit would, user 10001 was refused again.

**The type maps.** `information_schema.columns.data_type` is `USER-DEFINED` for a `citext` and for an enum, `ARRAY` for any array, and the base type for a domain (`integer` for `positive_int`). So `platformType`'s `citext` entry never matches: a `citext` column of a source shows as `USER-DEFINED` and cannot be written today. Described through a view, as `derived.ts` does, the same columns are `citext` (`typtype b`), `order_state` (`e`), `positive_int` (`d`, base `int4`), `_text` (`A`) and `timestamp`, and `COLUMN_TYPE` refuses all five.

## Decision

### 1. An extract is a task of the model run

- A model run of an extract model (ADR 0014's records, order, one run at a time and cancel unchanged) queues a **task of kind `extract`** instead of a job on the `models` queue. Its `subject` is the model run. Its request names the source by path, the table, the columns and their conversions (section 6), the write's expected columns, and, for an incremental extract, the watermark column and the value to read past (#511, decision 0019).
- It is a task and not a run: the code it runs is the platform's, not the tenant's (decision 0001: "work the tenant's execution context does for the platform"). Tasks gain a time limit per kind: an extract's is the model's run limit, `MODEL_STATEMENT_TIMEOUT_MS` (up to an hour), not the few minutes of the others.
- The task is queued on the **data source's pool: its binding's, else its definition's `worker:`, else the default pool** (decision 0024 §2). The `data_source` kind gains an optional `worker:` (a pool), as a script has. With none, the workspace's default pool. Amended by 0024 (2026-12-07).
- While no worker takes it, the model run is `queued`, and its line says "Waiting for a worker". After the task's wait (`WAIT`, 10 minutes for `extract`), the model run fails with the words a script run uses when no worker took it, and the derived table keeps its rows.
- The worker reads the source in the task's own process (section 3) and lands the rows through **decision 0016**:
  - it opens a landing session for the task's attempt (`POST …/landing`, under the `extract` task), which answers the derived table's columns in order with their types;
  - it writes each fetch as Postgres's CSV with a header row, gzipped, at most 10,000 rows or 4 MB before compression, and sends it as `PUT …/landing/<session>/chunks/<sequence>`, up to four at a time; the control plane copies each into the session's unlogged staging table (`vx_landing.s_<session>`) with `COPY`, and Postgres checks every value against its column;
  - when the read ends, it commits the session (`202`, the write is queued on the `models` queue) and completes the task with a summary: rows read, the snapshot's time, and for an incremental extract the highest watermark read.
- The control plane then writes from the staging table exactly as decision 0012 writes a SQL model's result: one transaction, the claim, the lock, the mode, the tests, the counts, the change mark and the one event. A chunk that fails (a value that will not fit) fails the session with its line and column, and the model run with it.
- The reader's text values (section 3) are what decision 0016's CSV carries: Postgres's own text output, read back by Postgres's own input. No value passes through a JavaScript `Date` or number on the way.
- A worker that dies mid-read: the task goes silent (`SILENT_MS`), fails, the session lapses and is dropped, and the model run fails. A retry is a new model run that reads again from the start. There is no resuming a half-read snapshot: its snapshot is gone with its connection.

### 2. The credential

- `GET /worker/tasks/:id/source` serves, to a worker that holds the task (`heldTask`), the one source its request names, resolved with `pathNow`, and no other: `{ connector, host, port, database, user, schema, ssl, password? }`. It is open to the `extract`, `describe-source` and `read-source` kinds only (amended by 0024, 2026-12-07); any other kind is refused as `/connection` refuses one not about a connection.
- **Its life is the task's.** The worker passes it to the task's process with the task, as it passes a bound connection today. Nothing is written to disk, and the process ends with the task. A source's password does not expire, so the bound is the task: once the task has ended, been failed as silent, or been taken by another worker, the route refuses.
- **The audit log** says, for each serve: `data_source.served`, the source's path, the task's ID and kind, the model, and the worker's ID. Never the password, host or user.
- **Failures are redacted** of the password, as a connection's values are (`taskValues` learns `request.source`).
- The source's binding stays where it is, sealed with the tenant's key on the control plane. A worker never stores it.
- The docs recommend binding a source for extracts with a user that may only `select`.

### 3. The read

In `packages/worker`, a **source reader** for Postgres (the worker gains `pg`), behind an interface that 0.12's SQL Server and MySQL readers also take:

```ts
interface SourceReader {
  /** The tables named, or all of a schema: columns, their source types, the key. */
  describe(tables?: string[]): Promise<SourceTable[]>;
  /** A few rows, for the editor's preview. */
  sample(table: string, columns: Column[], rows: number): Promise<Row[]>;
  /** Every row (or every row past the watermark) of one moment, in chunks. */
  read(table: string, columns: Column[], past?: Watermark): AsyncIterable<Row[]>;
}
```

- **One snapshot.** `begin isolation level repeatable read read only`; for an incremental extract, `select max(<watermark>)` first, in the same snapshot, so the high mark recorded is the one read; then one `no scroll` cursor over the columns with their conversions, `fetch 5000` until empty; `commit`.
- **Every value as Postgres's text** (`types: { getTypeParser: () => (v) => v }`). The worker never turns a value into a JavaScript `Date` or number. The platform's cast in the write turns text into the column's type, so Postgres refuses what will not fit, as decision 0012 lets it.
- **The session's settings**: `TimeZone=UTC`, `default_transaction_read_only=on`, `statement_timeout` of 5 minutes for each statement (not 15 s), `idle_in_transaction_session_timeout` of 5 minutes, so a worker that stops answering does not hold the source's snapshot past that, and `application_name=volvel-extract`, so the source's owner can see it.
- **How long the transaction stays open**: the whole read, at most the task's limit. A reader told to wait by the landing (decision 0016: `429` with `Retry-After: 1`) waits inside the transaction, so a wait longer than the idle limit ends the extract: the idle limit is the longer of the two. The fetch size, 5,000 rows, is under decision 0016's 10,000-row chunk, so one fetch is one chunk.
- **Errors** are put in the words `sourceFailure` (`kernel/data/sources.ts:197`) uses today, moved to `@volvel/manifest` so the worker and the control plane say the same: cannot be reached, password refused, no such database, not allowed, took too long, and "The table or a column is gone since the last deploy: deploy again to read its columns".

### 4. The network

- **A standalone worker** on the client's network reaches the source as any program there does. Nothing is opened.
- **A managed worker on the worker host** already reaches public addresses. A source on one works as soon as its pool has a worker.
- **A private address** (private, loopback, link-local, shared) is opened **per worker user**, as tried above:
  - The lease (`POST /worker-host/lease`) carries `reach`: the host and port of each source bound in the tenant's workspaces whose pool is the leased worker's pool (decision 0024 §8). Amended by 0024 (2026-12-07).
  - The host resolves each name, keeps the addresses that fall inside the operator's **`WORKER_SOURCE_ALLOW`** (networks and names, set on the worker host as `WORKER_EGRESS_ALLOW` is), and puts them, with their port, in the set of the slot it starts the worker in.
  - It flushes the set when the worker exits, before the slot is swept and given to another tenant, and refills it at each refresh as it does the other sets.
  - Two tenants sharing a host never share a set: each worker's user has its own.
  - A source outside `WORKER_SOURCE_ALLOW` is not opened. The host passes the worker its own allowance, so the reader can refuse it first with words that say who can change it ("…is a private address the worker host does not let workers reach. An operator can allow it with WORKER_SOURCE_ALLOW."), instead of a refused connection.
  - Loopback and the host's own addresses are never opened, as today.
- **A managed worker without the worker host** (option 3 of decision 0001, in-process, only for tenants whose code the operator writes) has no firewall. Its reader resolves the source's host through the same check as the control plane's egress guard (`EGRESS_ALLOW`), since it shares the control plane's network.
- `WORKER_EGRESS_ALLOW` keeps its meaning: what every tenant's scripts may reach. An operator who puts a source's network there opens it to all tenants' scripts, which is why the source allowance is separate.

### 5. Describing the source table

- A task of kind **`describe-source`** reads the columns (name, source type, nullability, the single-column key) of the tables it names, or of the source's schema, with the reader's `describe`, and `sample` rows when the editor asks for a preview. Its result is data the control plane checks (size, names) and keeps: the **last description** of each source table, with its time.
- **At deploy**, an extract's columns come from the last description of its table. A deploy queues a `describe-source` when the extract's source, table or columns changed, or when there is no description, and waits up to 30 seconds for it.
  - When no worker answers and a description exists: the deploy uses it, and the review says "Columns as last read from old-records on 3 December; no worker answered to read them again."
  - When no worker answers and none exists: that model's check fails with "No worker answered to read the columns of old-records.visits. Start a worker for the pool <pool>, or deploy again when one is running."
- **At each run**, the reader compares the source's columns to the ones the task names, in the snapshot, before reading rows. A column gone or changed in type fails the run with the words in section 3, and keeps the previous rows.
- Sources have no change marks, so **an extract has no "inputs changed" trigger**. It runs on a schedule, by hand, or as part of a pipeline run; the model check refuses `inputs` on an extract. Its derived table has a change mark like any table (decision 0014 §5), so SQL models that read it run after it as usual.

### 6. One type map

One map in `@volvel/manifest`, used by the worker (to build its conversions), by `derived.ts` (for a SQL model's SELECT), and by `sources.ts` (for a source's table pages). It is keyed by Postgres's own name for the type (`typname`, with a domain read as its base type and an enum and an array by `typtype` and `typcategory`), as `COLUMN_TYPE` is, not by `information_schema.data_type`, which cannot tell a `citext` from an enum. Each entry has a column type and, where one is needed, a conversion.

| Source type | Column type | Conversion | In a SQL model's SELECT | In an extract |
| --- | --- | --- | --- | --- |
| `int2`, `int4`, `int8` | `integer` | none | taken | taken |
| `float4`, `float8` | `number` | none | taken | taken |
| `numeric` | `number` | none | taken, with the review's line (owner, 0.10) | taken, with the same line |
| `money` | `number` | `x::numeric` | refused, with the conversion | converted |
| `text`, `varchar`, `bpchar`, `name` | `text` | none | taken | taken |
| `citext` | `text` | `x::text` | refused, with the conversion | converted (comparisons are no longer case-blind) |
| `bool` | `boolean` | none | taken | taken |
| `timestamptz` | `timestamp` | none | taken | taken |
| `timestamp` (no zone) | `timestamp` | `x at time zone '<zone>'` | refused: "Say which time zone" (as today) | converted, `<zone>` the extract's `zone:` for the column, **UTC** by default, with the review's line |
| `date` | `date` | none | taken | taken |
| `json`, `jsonb` | `json` | none | taken | taken |
| `uuid` | `uuid` | none | taken | taken |
| an enum (`typtype e`) | `text` | `x::text` | refused, with the conversion | converted |
| a domain (`typtype d`) | its base type's | its base type's | as its base type | as its base type (the domain's check is not kept) |
| an array (`typcategory A`) | `json` | `to_jsonb(x)` | refused, with the conversion | converted |
| `interval`, `time`, `timetz`, `inet`, `cidr`, `macaddr`, `xml`, `bit`, ranges, other types | `text` | `x::text` | refused, with the conversion | converted, with the review's line |
| `bytea` | none | none | refused | left out, with the review's line; named in `columns:`, refused |

- The **rule** that makes it one map: an entry with no conversion is taken everywhere. An entry with one is applied by an extract, which has no SELECT to write it in, and is the suggestion a SQL model's refusal gives, as `unheld()` gives one today.
- `platformType` and `COLUMN_TYPE` are both replaced. A source's table pages read their types through the same map, so a `citext` column becomes `text` and writable there too.
- `integer` and `numeric` values are carried as text, so a `bigint` past 2^53 and a `numeric`'s digits reach the write exactly. A `numeric` with more than 15 significant digits loses the rest in a `number` column, which the review's line says.

### 7. What stays on the control plane

Amended by 0024 (2026-12-07). For a source the instance reaches, unchanged: apps' reads and writes of its rows, the list of its tables on its pages, its health checks, and scripts' `uses.sources` calls (`routes/worker.ts:1185`), under decision 0001's named exception and the egress guard. For a source whose binding says only workers reach it, none of them: each is a task on a worker of its pool, read-only (decision 0024).

### 8. Change detection

Sources have no change marks, and none is added: an extract cannot know a source table changed without reading it. A full extract reads all of it on its schedule; an incremental extract reads past its watermark (decision 0019). Deletes at the source are seen only by a full extract.

### 9. Amendment to decision 0001

The inventory row for data sources becomes two:

| Where | What happens | Verdict | Change |
| --- | --- | --- | --- |
| Data sources, for apps (`kernel/data/sources.ts:120`) | The control plane opens a Postgres connection to a tenant-supplied host to read and write rows for apps, list tables and check health | **Violates Rule 2** | Named exception, behind the egress guard. Sources the control plane cannot reach are 0.12's question (#414) |
| Data sources, for extracts (decision 0018) | The tenant's worker reads the source in an `extract` or `describe-source` task, given only that source, for that task | Complies | None. A managed worker reaches a private source address only inside `WORKER_SOURCE_ALLOW`, for its own tenant |

The owner's decision on data sources becomes: "Apps' reads, table lists and health checks stay on the control plane, behind the egress guard, as a named exception. Extracts read a source on the tenant's worker (decision 0018, 2026-12-05)."

## Consequences

- Extracts work the same for a source on the internet, on the operator's private network, and (in 0.12) on the client's network: the worker is wherever the source is reachable from.
- The control plane never holds a long connection to a source, and never reads a million rows from one.
- A source's password leaves the control plane, to the worker of a task that names it. On a managed worker the tenant's own scripts run as the same user as the task's process. A script able to read another process of its user could read the password. The rows it would reach are the ones `uses.sources` already lets a script read and write; the password reaches more (other schemas, from elsewhere). A read-only user for extracts bounds this, and the docs and the data source's binding screen say so (owner, 2026-12-05).
- The source's snapshot holds back its vacuum for the length of an extract.
- New: two task kinds, a task time limit per kind, a route, an audit action, a reader in the worker with `pg`, the type map in `@volvel/manifest`, a lease field, a worker host setting and the per-slot rules, and the `worker:` field on `data_source`.
- The source's pages and the extract editor's preview (#527) read through different paths in 0.11: the pages through the control plane, the preview through a worker. They show the same types through the one map.

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| The control plane reads the source and lands the rows itself | The owner's decision. It cannot reach a client's network, its pool is 4 connections and 15 s, and it puts a million-row read on the process every tenant shares |
| The worker reads through the control plane's proxy (`uses.sources` today) | Every row crosses the control plane twice, under the same 15 s limit, and a source the control plane cannot reach stays unreachable |
| A worker run (`kind: run`) of a platform script, instead of a task | A run is tenant code with the run's calls and records. An extract is the platform's own work with one narrow route, which is what a task is |
| Keyset pages (`where id > $last order by id limit n`) in separate transactions | Rows changed between pages are seen twice or not at all, and a table with no key cannot be paged |
| Fetch with the driver's own parsers | Measured: microseconds lost, dates moved by the worker's time zone |
| Open a source's private address with `WORKER_EGRESS_ALLOW` only | Opens it to every tenant's scripts on the host |
| Open any bound source's address per slot, with no operator list | A tenant could point a source at the instance's own private network (request forgery, decision 0001 Rule 2) and probe it from a worker |
| Short-lived database users minted per run | The platform would need an administrator's login on the tenant's source. Postgres, SQL Server and MySQL each do it differently. A later option |
| Resume an extract after a worker dies | The snapshot dies with the connection. Rows read from a new snapshot would not be of the same moment |
| `information_schema.data_type` as the key of the one map | It reports `USER-DEFINED` for `citext` and enums, and `ARRAY` for every array |

## Owner's decisions (2026-12-05)

| Question | Decision |
| --- | --- |
| A private source address on managed workers | Opened per tenant: for a worker's own user, for the sources bound in its own tenant, on their port, and only inside a new operator list on the worker host, `WORKER_SOURCE_ALLOW` (section 4) |
| Apps' reads of a source | Stay on the control plane in 0.11 (section 7). Decided again in 0.12, for sources only a worker can reach. Amended by 0024 (2026-12-07): decided in 0.12 (decision 0024): a source the instance reaches, on the control plane; one only workers reach, through them, read-only |
| A timestamp without a time zone in an extract | Read as UTC unless the extract names a zone for that column, with a line in the deploy review (section 6) |
| Where the pool is named | `worker:` on the `data_source` kind, as on a script. Amended by 0024 (2026-12-07): `worker:` on the `data_source` kind, as on a script; a workspace's binding may name another pool for that workspace only, shown in the deploy review (owner, 2026-12-07) |
| The source's password on a managed worker | Accepted (Consequences). The docs and the data source's binding screen advise binding a read-only user for extracts |
| Defaults | 5,000 rows a fetch; 5 minutes for a statement and 5 minutes idle in a transaction on the source; the extract's limit is the model's run limit (`MODEL_STATEMENT_TIMEOUT_MS`); a 10-minute wait for a worker; a 30-second wait at deploy for a description |
| Landing | Through decision 0016: an unlogged staging table, gzipped CSV chunks copied with `COPY`, the write queued at commit |

## Amendment: a data source not set up (2026-12-06, #574)

Owner's decision, 2026-12-06: a data source an extract names that is not set up in the workspace is treated as a code model's connection that is not set up: **a warning in a dev workspace, refused in production.** Until then, an extract's deploy was refused wherever its source was not bound, so a repository with an extract could not be deployed to a workspace without it.

- **The deploy.** An extract's data source is among what a bundle needs (`missingBindings`), beside a script's connections and a code model's `uses.sources`. A dev workspace takes the deploy and says, as its warning, in the deploy review and the CLI: `the data source "<source>" is not set up in this workspace: a worker has nothing to read. Set up its connection under Data, Data sources`. Production, and every promotion, refuses it with `bindings_missing` and the same line. A clone left unbound on purpose is not asked, as before.
- **Its table.** Section 5 still makes the derived table from the last description of its source table, here or in another of the tenant's workspaces. Where the source is not set up here and nothing was ever read of the table, there are no columns to make it from: the extract is deployed without its table, and so is each SQL model that reads it, directly or through other models. The deploy review says so on each. The deploy after the source is set up asks a worker to read the table and makes them. A source that is set up, with no description and no worker to answer, is still refused as section 5 says.
- **Its runs.** A run of the extract fails before it asks a worker, with `source_not_set_up`: "The data source "<source>" is not set up in this workspace, so a worker has nothing to read. Set up its connection under Data, Data sources, then run it again." The derived table keeps its rows.
- **What reads it.** A model that reads such an extract, itself or through other models, is not run on rows the extract never had: in a pipeline run without the extract, its model run is `blocked` from the start, saying which extract and which source. A pipeline run with the extract blocks it as any model after a failed one is.
- **The model check** (the editor's, the assistant's) says the source is not set up only in production, where a deploy would refuse it. The extract editor says it in a dev workspace too, as a notice, and the pipeline graph marks the extract.
