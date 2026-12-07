# Decision 0024: a data source only workers reach is browsed, tested and read through a worker of its pool, read-only

Status: **accepted** by the owner, 2026-12-07, as written, with the CLI added (#612). See "Owner's decision" at the end.
Date: 2026-12-07.
Prompted by: #583, part of 0.12.0 (#414).
Amends: decision 0001 (its inventory rows for data sources and its owner's decision on them) and decision 0018 (§1's pool, §2's route, §4's reach, §7 "What stays on the control plane", and its owner's decision on where the pool is named). The amendments are written out at the end, and are applied in those records, each marked "Amended by 0024 (2026-12-07)".
Builds on: decision 0018 (an extract reads its source on the tenant's worker: a task given one source for its life), decision 0023 (#582: source connectors, and the row layer's dialect, compiled on the control plane).

## Summary

In 0.11 an extract reads a source on the tenant's worker, and everything else about a source happens on the control plane: Test, the health check, the table list, browsing rows, a widget or query input that lists rows, the assistant's reads and scripts' `uses.sources`. For a database on a client's own network, which only a worker inside that network reaches, all of those fail while the extract works. The owner decided (2026-12-07) that for such a source they become worker tasks, read-only.

1. **The binding says so.** A data source's binding gains `reach: instance | workers` (default `instance`, today's behaviour) and `pool` (optional). A binding with `reach: workers` is never opened by the control plane: no pool, no `select 1`, no catalog query.
2. **The pool is the binding's, then the definition's `worker:`, then the default pool** (owner, 2026-12-07, amending #510's decision 4). `poolOf` and every caller read it in that order, and the deploy review says which pool reads each source here.
3. **Every read is a task on a worker of that pool.** The table list and schema are the `describe-source` task that exists. Test, health and every row read (a page, a filter, a sort, one row, a count) are one new kind, `read-source`: the control plane compiles the statement with the source's dialect (decision 0023, §8), and the worker runs it in a read-only transaction and returns text. Scripts' `uses.sources` calls are answered by the same task.
4. **Read-only everywhere.** Every write (the rows routes, scripts' `insert`, `update` and `delete`) is refused before anything reaches the source, in one set of words; the table list says the table is read-only and why, and no column is writable.
5. **Fast enough for a person waiting.** Measured: a page of 50 rows of a 1,000,000-row table took 10 ms read by the control plane, and 682 ms (p50) through a worker as 0.11's preview task does it. Of that, 450 ms was the task's process loading all of `@volvel/manifest`; loading only the words it needs, 170 ms. With the worker 50 ms from the control plane, 262 ms; 20 people browsing at once, 294 ms (p95 404 ms). A worker none of whose slots is free makes the person wait for a whole extract: a worker keeps one slot for short tasks.
6. **Cached: the table list and schema** as `data_source_description` keeps them, shown with their age; **rows for 30 seconds**, by sharing one task among identical reads, keyed by the binding and the compiled statement, never by a person, checked for access before the lookup. The rows of a read task are erased when its life ends.
7. **No worker online**: a read says so at once when no worker of the pool has been seen for a minute; otherwise it waits 30 seconds, as the extract editor does. Health is "not checked", not failing; scheduled checks are not queued while no worker of the pool is online.
8. **`sourceReach` per pool**: a worker host opens to a worker only the addresses of bindings its pool reads.
9. **Audit**: each serve of the source to a task is `data_source.served`, as decision 0018 §2; people's reads are not audited, as today.

## Context

| Fact | Evidence |
| --- | --- |
| Every read of a source by a person, an app or the assistant opens it on the control plane | `openSource` `kernel/data/sources.ts:187`, `onSource` `:237`; callers: `routes/sources.ts:364`, `:402`, `:435`, `:462`, `:492`, `:520`; `kernel/data/query/inputs.ts:638`; `kernel/assistant/read-tools.ts:810`, `:863`; `kernel/data/health.ts:31`; `routes/worker.ts:1194` |
| Each row read also reads the schema's catalog (three statements) to build the table | `sourceTable` → `sourceTables` `kernel/data/sources.ts:309-419` |
| Source rows are written only by the console's source page and scripts' `uses.sources`: no app, page action or widget writes one | `insertRows`/`updateRow`/`deleteRow` on a source: `routes/sources.ts:435`, `:492`, `:520`, `routes/worker.ts:1150-1197`; `kernel/pages/act.ts` and `kernel/apps/front.ts` write workspace tables only |
| Volvel applies no row rule of its own to a source's rows: every reader asks with the binding's one user | `policy: { type: "open" }` in `sourceTables` (`sources.ts:389`); `{ principalId: null, all: true }` `routes/worker.ts:1197`, `routes/sources.ts:440` |
| The pool is the definition's `worker:` only | `poolOf` `kernel/data/source-descriptions.ts:276` |
| `sourceReach` is every host of every binding of the tenant | `kernel/data/sources.ts:172-185`; the lease `routes/worker-host.ts:89` |
| A managed worker serves the default pool only | `tenantsNeedingWorkers` `kernel/execution/supervisor.ts:74-89` (`task.pool is null`); `claimManagedSlot` makes credentials with no pool `:96-123` |
| A task runs in a process of its own, started per task | `#task` `packages/worker/src/worker.ts:826-925` |
| A worker has 4 slots, each claiming any kind it knows | `packages/worker/src/worker.ts:364`, `:525` |
| The claim takes a task before a run, and sleeps on the tenant's work notification between looks, at most 1 s | `routes/worker.ts:385-452`, `CLAIM_LOOK_MS` `:144`, `waitForWork` `kernel/stream.ts:203` |
| The extract editor already reads a source through a worker for a person waiting: a `describe-source` task with a sample, 30 s wait, words for no worker | `routes/source-reads.ts:283-435`; `EDITOR_READ_WAIT_MS`, `noWorkerForSource` `kernel/data/source-descriptions.ts:162-168` |
| A finished task, its result included, is kept 7 days | `TASK_DAYS` `kernel/retention.ts:38` |
| Decision 0023 keeps the row layer on the control plane: for a source only a worker reaches, the control plane compiles the statement with the source's dialect and the worker runs it and returns text | #582's Findings, "Also for #583"; decision 0023, "Where each engine's code lives" and "Rejected" |
| No CLI command binds a data source; bindings are made in the console, through the API, and by the assistant's bind tool | `packages/cli/src` has no `data-source-bindings` call; `kernel/assistant/binding-tools.ts` |

## What was measured

On the dev stack: Postgres 18, a throwaway instance seeded with Fernhill, `old-records` in the sandbox bound to a database of its own with a 12-column table of 1,000,000 rows (`bigint` key, `text`, `numeric`, `timestamptz` indexed, `timestamp`, `date`, `text[]`, `jsonb`, `uuid`, `boolean`), read by a role that may only `select` (`default_transaction_read_only = on`). The read through a worker was the extract editor's preview task (`POST …/extract-previews`, 50 rows), polled every 25 ms: the same path a `read-source` task takes, plus a description of the table. Times are from the request to the rows in hand; "claim" and "worker" are from the task's own `created_at`, `started_at` and `finished_at`.

| Read of 50 rows | p50 | p95 | Of which, waiting for a claim | Of which, on the worker |
| --- | --- | --- | --- | --- |
| The control plane, as today, by key (`GET …/source-rows`) | 10 ms | 17 ms | | |
| The control plane, filtered on `clinic`, sorted by time descending | 52 ms | 94 ms | | |
| A worker, as 0.11's task process is (managed worker, warm, reads back to back) | 682 ms | 1,638 ms | p50 16, p95 1,008 ms | p50 630 ms |
| A worker, the task's process loading only the source words it needs | 170 ms | 1,248 ms | p50 17, p95 1,008 ms | p50 129 ms |
| The same, reads 1.5 s apart (standalone worker) | 182 ms | 874 ms (one read of 20) | p95 29 ms | p50 142 ms |
| The same, while the worker runs a full extract of 950,000 rows in another slot | 177 ms | 340 ms | p95 173 ms | p50 131 ms |
| A worker with one slot, which holds that extract | the first read waited 4.4 s, the extract task's whole length | | 4,403 ms | 125 ms |
| No worker alive: a managed worker started for the read | 1,890 ms (1,848–1,908, 3 reads) | | 1,671–1,721 ms | 142–155 ms |
| A worker in a container 50 ms one way from the control plane (`tc netem` on its traffic to it), the source beside it | 262 ms | 272 ms | p95 6 ms | p50 221 ms |
| 20 people, each a read every 3 s (jittered), 60 s, that container worker | 294 ms | 404 ms | | |

- **Where the worker's time goes.** Timed in one process: importing the reader 446–462 ms, of which `@volvel/manifest`'s index 425 ms (`pg` 18 ms); connecting and describing one table 20–22 ms; the 50-row SELECT 2 ms. The reader imports three functions from the index (`packages/worker/src/source.ts:16-21`, `extract.ts:9`); they live in `source-words.ts`, which imports nothing. Given as a subpath (`@volvel/manifest/source-words`, as `./addresses` is), the import took 23 ms, and the task 129 ms on the worker instead of 630 ms. The rest is the process starting and the runner loading (about 70 ms), and the worker's two calls to the control plane (`GET …/source`, `POST …/complete`), which a far worker pays in round trips: 221 ms on the worker at 50 ms.
- **The 1 s outliers** are a lost wake-up: the claim looks for a task, finds none, then waits for the tenant's notification; a task queued between the look and the wait sleeps the claim's full second (`CLAIM_LOOK_MS`). Back-to-back reads hit it about 1 in 20; reads 1.5 s apart, never (p95 29 ms).
- **The control plane under 20 people**: 368 reads in the minute, none failed; its memory 426 MB before, 562 MB after (557–572 MB through three runs, about 900 reads: no growth).
- **The task table** grew 7.1–8.7 KB a read: of a task row's 6.1 KB, 4.7 KB is the 50 rows in its `result` and 1.2 KB its request. 2.5 MB a minute for 20 people; kept 7 days, a working week of eight-hour days is about 8 GB.
- **Tasks a person makes in a minute** of browsing, counted from what the source page asks (`apps/console/src/screens/Data.tsx:4441-4597`, the row browser `:300-420`, filters sent when typing pauses): open the page (the table list, the first page), two pages on, one back, a sort, a filter typed with two pauses, the filter cleared, another table, back to the first, a reload. **13 tasks without a cache; 8 with the table list kept and identical reads shared for 30 s.**

## Decision

### 1. The binding says "reached by workers only"

- The `data_source_binding` row gains `reach text not null default 'instance'` (`instance` or `workers`) and `pool text` (null: the definition's). The binding route (`PUT …/data-source-bindings/*`), the assistant's bind tool, the console's form and the CLI (#612) take both; the API answers both on every binding. The pool must be a pool name (`^[a-z0-9]+(-[a-z0-9]+)*$`, not `default`).
- `reach` is **explicit**, never guessed from failures: a source that cannot be reached for a while is not a source on another network, and switching paths silently would also open a way round the egress guard. When the control plane's own read fails because the egress guard refused the address or the connection timed out, its words add: "If only a worker on that network reaches it, set it to be reached by workers."
- **With `reach: workers`**, `openSource` refuses the binding before anything is opened (a test fails on any `openSource` of such a binding), and every read is a task (section 3).
- **Turning it on or off**, or changing the pool: the control plane's pool for the binding is closed (`closeSource`); its health is forgotten (`forgetHealth`); the descriptions of its tables are kept, as they describe the database, not the way to it; when it is turned on, a `describe-source` of the whole schema is queued. A change of the binding's address (decision 0023's `identity()`) marks the descriptions as read before the change, as decision 0026 (#585) keeps schema history.
- A binding with no `reach` (every binding before 0.12) is `instance`: unchanged.
- A `reach: workers` binding works for any connector, Postgres included.

### 2. The pool: the binding's, the definition's, the default

- `poolOf(db, workspaceId, source)` returns the binding's `pool`, else the deployed definition's `worker:`, else null (the default pool). Its callers today (`routes/source-reads.ts:80`, `:93`, `:196`, `:242`, `:319`; `kernel/data/extract-run.ts:198`, `:272`; `kernel/data/source-descriptions.ts:265`, `:374`) and the new ones all go through it. `describeExtracts` (`source-descriptions.ts:367-375`) reads the binding first, then the definition being deployed.
- **The deploy review** says, for each data source an extract or a reader names: "old-records is read by workers of `clinic` in this workspace (its binding), not `lab` (its definition)". A promotion says the target's pool, from the target's binding. Where no worker of that pool has ever been seen in the tenant, it is a warning: "No worker of `clinic` has ever connected." Neither refuses.
- `sourceReach` (section 8) and the worker host follow the same pool.

### 3. Each read is a task

| Read | Task | What the worker is given | What it answers |
| --- | --- | --- | --- |
| The table list and schema (the source page, `list_tables`, `describe_table`, a widget's table) | `describe-source` of the whole schema, as today (`routes/source-reads.ts:222-281`) | the source | each table's columns and key, kept in `data_source_description` |
| Test, and the scheduled health check | `read-source`, `op: "check"` | the source | `{ ok, latencyMs }` or the source's own words |
| A page of rows, filtered and sorted; one row; a count (the source page, the `external` input of widgets and query inputs, `read_rows`, `count_rows`, a script's `find`, `get`, `count`) | `read-source`, `op: "select"` | the source, the compiled statement and its parameters, the limits | the rows as text, and whether there were more |

- **One new kind, `read-source`**, with `op`: its limits are a person's (30 s on the worker, 256 MB, a 30 s wait for a claim by default), and it is open to `GET /worker/tasks/:id/source` beside `extract` and `describe-source` (`SOURCE_TASK_KINDS`). One kind, not one per read: every read is one statement on one connection, and the worker needs no other code per read.
- **The statement is the control plane's** (decision 0023). The row layer builds the `RowTarget` from the table's last description (key, columns through the one type map, `writes` none), compiles `findRows`, `getRow` or `countRows` with the source's dialect, and sends `{ sql, parameters, columns }`. Every column is selected as text, as decision 0023 §8's `selected` writes it for each engine. The worker never compiles a filter and never sees a person.
- **The worker runs it read-only**: one connection, `TimeZone=UTC` (or the engine's equivalent), a 15 s statement limit (the control plane's today), in `begin transaction isolation level read committed, read only` on Postgres and `start transaction read only` on MySQL, rolled back after. SQL Server has no read-only transaction: there the guard is that the control plane compiles only SELECT, and the binding's user should be a `db_datareader`, which the binding form and the docs say.
- **Limits per answer**: at most 200 rows (the console asks 50), and at most 256 KB of rows (`MAX_RESULT_BYTES`); the worker stops before the row that would pass either and says `more: true`, so the page ends early and its cursor carries on. A value longer than 16 KB is sent cut, with the cut said in the cell. A count is one statement under the same 15 s limit.
- **The control plane turns the text into the row layer's values** with one function per column type (the inverse of what the type map selects as text), so a row from a worker and a row from a direct read are the same JSON.
- **A column gone since the description** fails with the source's words, turned into "The table or a column is gone since its tables were last read: read them again" (`sourceChanged`), and the page offers Read again.
- **The route waits, not the browser.** `GET …/source-rows`, the widget's input and the assistant's tools queue the task and hold the request until it ends, woken by the task's notification (the claim's `waitForWork` mechanism, `kernel/stream.ts:203`) with a 250 ms look as fallback, up to the wait (section 6). The console, widgets and the assistant keep their one request per read. A request whose client goes away ends its task if no worker has taken it.
- **Its process loads only what a read needs.** The reader takes `sourceProblem`, `sourceChanged` and `sourceAddressRefused` from `@volvel/manifest/source-words`, not the package's index (measured 450 ms → 23 ms), and each connector's driver only when its task needs it (decision 0023).
- **A worker keeps one slot for short tasks.** Of its slots, one claims only `read-source`, `describe-source` and `test-connection`, so a person never waits behind an hour-long extract or script (measured: 4.4 s behind a short one). A worker of one slot keeps none.
- **The claim does not lose a wake-up.** It registers for the tenant's notification before it looks, so a task queued while it looks wakes it (measured: 1 s, about 1 read in 20).

### 4. Read-only, everywhere

- `POST …/source-rows/*`, `PATCH` and `DELETE …/source-row/*` refuse a `reach: workers` binding with `409 source_read_only` before any task: "old-records is reached only through a worker of `clinic`, and Volvel only reads it: rows cannot be added, changed or deleted here." A script's `insert`, `update` and `delete` on it get the same words (`routes/worker.ts:1150-1197`).
- The table list answers `writes: { insert: false, update: false, delete: false }` and `readOnly: "Reached only through a worker: read-only."`, and every column `writable: false`. The source page shows no Add, Edit or Delete and says why once.
- No app, page action or widget writes source rows today (Context); a later one that does must go through the same refusal.
- Sources the instance reaches keep reads and writes as today (owner, 2026-12-07).

### 5. Caching

| What | Kept where | For how long | Keyed by | Made stale by |
| --- | --- | --- | --- | --- |
| The table list and schema | `data_source_description`, as today | until read again | workspace, source, table | Read again; a deploy that asks a worker (decision 0018 §5); each extract run's check of its columns; a change of the binding's address |
| Test and health | `health_check`, as today | until the next check | workspace, source | a change of the binding |
| Rows (a page, one row, a count) | the `read-source` task's `result` | **30 s** after the task ends, then erased | workspace, the binding's ID and `updated_at`, the compiled statement and its parameters | the binding changing (its `updated_at` is in the key) |

- **Rows are shared, not stored.** A read whose key matches a task queued, running, or ended under 30 s ago waits for that task or takes its answer, instead of queueing another. Two people paging together cost one task; Back and a reload within 30 s cost none. After 30 s the task's rows are erased (its `result` becomes the row count), so the platform's database holds a source's rows for at most that long.
- **Who may see a shared answer.** The key holds no person: Volvel has no row rule of its own on a source (Context), so the same statement gives the same rows to anyone allowed to ask. Access is checked before the lookup, as for a direct read: `data_source:read` for the source page and the assistant, the page's standing and `data:read` for a widget (`kernel/pages/standing.ts:161`, `inputs.ts:623`). Anything that would narrow rows by person compiles into the statement, and so into the key. A test checks that a person without access is refused while a cached answer exists.
- **The page says the age** of what it shows from the table list ("Tables as a worker read them 5 minutes ago · Read again"); rows are never older than 30 s, and are not labelled.
- **`read-source` tasks are pruned after 1 day**, not `TASK_DAYS` (7): what they found is the rows, already gone, and a count. With the rows erased a task is about 1.5 KB, so 20 people browsing all day leave about 0.3 GB, gone the next day, instead of 8 GB over the week.

### 6. No worker of the pool online

- **"Online"** is a worker of the pool seen in the last 60 s (`worker.last_seen_at`, through its credential's pool and workspace), or, for the default pool, a tenant whose workers the instance starts (`tenant.managed_workers`).
- **Not online**: a read is answered at once, without a task: `503 no_worker`, "No worker of the `clinic` pool is online to read old-records (last seen 3 December, 14:02). Start one, then try again." The words name the pool and when one was last seen ("never" when none ever was).
- **Online**: the read waits up to **30 s** for a claim, as the extract editor does (`EDITOR_READ_WAIT_MS`); then the task is ended with `noWorkerForSource`'s words and the route answers the same `503 no_worker`.
- **What is shown meanwhile**: the table list and schema from their description, with their age; rows only once a worker answers. The console's shared waiting state says "Asking a worker of `clinic`…" after a second, the same piece as the extract editor's (#600).
- A widget shows the same words in its failed state; the assistant says them once and does not retry in a loop.

### 7. Health

- A `reach: workers` binding is checked by a `read-source` `check` task on the same schedule (`HEALTH_EVERY_MS`, 10 minutes), queued by `checkDueSources` **only while the pool is online** (section 6), and only when no check task of that binding is already queued or running: checks never pile up.
- A check task waits at most 2 minutes for a claim, the `test-connection` wait.
- A check not made, or not taken, is **not checked, not failing**: `health_check` gains `state` (`ok`, `failing`, `unknown`), and the list and the page say "Not checked: no worker of `clinic` online since 3 December, 14:02". A source that was failing and is now unknown says both.
- Test is the same task, queued whatever the schedule, answered as section 6 says.

### 8. `sourceReach` per pool

- `sourceReach(db, tenantId, pool)` lists the host and port of each binding of the tenant whose pool (section 2) is the leased worker's pool, of either reach:

```sql
select distinct lower(b.config->>'host') as host, (b.config->>'port')::int as port
from data_source_binding b
left join resource r
  on r.workspace_id = b.workspace_id and r.kind = 'data_source' and r.path = b.path
where b.tenant_id = $1 and b.config->>'host' is not null
  and coalesce(b.pool, r.body->>'worker') is not distinct from $2
order by 1, 2
limit 200
```

- A lease is for a managed worker, which serves the default pool, so today it carries only the default pool's sources. A source read by `clinic` is never opened to the managed worker, even inside `WORKER_SOURCE_ALLOW`. The port is the one the binding stores (decision 0023).
- `POST /worker-host/leases/:id/reach` answers the same list.

### 9. Scripts' `uses.sources`

- A script's call on a `reach: workers` source is answered as every other read: the control plane's proxy (`POST /worker/runs/:id/data`, `routes/worker.ts:1185`) checks `uses.sources`, refuses writes (section 4), compiles the read, queues a `read-source` task on the source's pool and waits for it (section 6's wait), and answers the script. The script cannot tell.
- **A script on another pool** reads it the same way, through a worker of the source's pool. The password never reaches the worker that runs the script, unless it is also of the source's pool.
- **The script's process is never given the source.** Given the password, tenant code could connect itself and write, and read-only would be a promise. A worker answering a same-pool script's reads locally, without the control plane, is a later optimisation, not part of 0.12.
- The `worker:` description on the `data_source` kind (`packages/manifest/src/kinds.ts:2344`, "scripts' `uses.sources` still reach it from the control plane") is rewritten to say what this record says.

### 10. Audit

- Every serve of the source to a task (`GET /worker/tasks/:id/source`) is `data_source.served`, with the source's path, the task's ID, kind and `op`, the worker's ID, and for a script's read the run (decision 0018 §2). Never the password, host or user. At 13 reads a minute that is up to 13 entries a minute for a person browsing.
- People's reads of a source are not audited, as a direct read is not today. Test is audited as `data_source.checked`, as today.

## Consequences

- A source on a client's network has a working page, Test, health, widgets, assistant and script reads, as long as a worker of its pool is online, and says plainly when none is.
- The control plane never connects to such a source, and never holds its rows for more than 30 s.
- Writes to such a source are not possible from Volvel, by design, until the owner decides otherwise.
- Reads cost a worker process each (about 130 ms locally, plus the round trips of a far worker) where a direct read costs 10–50 ms. Pages wait a quarter of a second, not a hundredth.
- The source's password leaves the control plane once per read, not once per extract: more serves, each audited, each for one task's life (decision 0018 §2).
- New: the binding's `reach` and `pool`, the `read-source` kind with its prune, the shared-read key, `health_check.state`, the reserved slot, the claim's wake-up fix, the subpath export, the route's server-side wait and `503 no_worker`, `sourceReach`'s pool.
- The extract editor's preview gets faster in passing (the import).

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| Guess "workers only" from failures | A source down for an hour is not on another network; a silent switch also routes round the egress guard |
| A task kind for each read | Every read is one statement on one connection; kinds would only multiply limits and routes |
| The row layer on the worker | Decision 0023 rejects it: two places would compile filters and rules |
| A long-lived reader on the worker holding a pool and the password | Saves about 90 ms of a 130 ms task, but keeps the password past the task, against decision 0018 §2 |
| The browser polls the task, as the extract editor does | Every caller (page, widget, assistant, script) would need a second request shape; the route waiting keeps one |
| Rows cached on the control plane in memory | Per replica, and invisible to the next request on another; sharing the task works on every replica and keeps rows in one place with one erasure |
| Rows cached for minutes | Source rows change under people; the gain past Back and reload is small (13 → 8 tasks at 30 s; 7 at 60 s) |
| Rows not shared at all | Two people on one page, Back and reload all read again: 13 tasks a minute instead of 8 |
| A script's process given the source, as an extract's is | Tenant code with the password can write; read-only would be a promise |
| Only scripts on the source's pool may read it (#595 as drafted) | Through a task any script reads it with the same guarantees, and the pool rule is one more refusal to explain |
| Wait 30 s even when no worker of the pool is online | A person waits half a minute for an answer known at once |
| Scheduled health checks queued whatever happens | They pile up while the clinic's worker is off, and would wake a managed worker every 10 minutes per source |
| Audit only once per worker and source per period | Each serve sends the password to a process; decision 0018 audits each |

## Open for the owner

All decided on 2026-12-07: see "Owner's decision".


1. **Cache lifetimes**: rows shared for 30 s after a task ends, then erased (recommended), or 0 (never shared), or 60 s. The table list and schema kept until read again, shown with their age (recommended).
2. **The no-worker wait**: at once when no worker of the pool has been seen for a minute, else 30 s (recommended); or 30 s always; or 10 s for a page.
3. **Scripts' `uses.sources`**: answered by a task on the source's pool, for a script on any pool (recommended); or only for scripts on the source's pool, read on their own worker (#595 as drafted).
4. **A worker keeps one slot for short tasks** (recommended), or none.
5. **`read-source` tasks pruned after 1 day**, their rows erased after 30 s (recommended).
6. **Limits per answer**: 200 rows, 256 KB, a value cut past 16 KB, 15 s a statement (recommended).
7. **Audit**: each serve, up to 13 entries a minute for a person browsing (recommended, as decision 0018), or one per worker and source each 10 minutes.
8. **The CLI**: there is no binding command today; "reached by workers only" is set in the console, through the API, and by the assistant (recommended for 0.12), or a `platform` command is added. Decided: all four in 0.12, the CLI by #612.
9. **The defaults of #414 this record confirms**: `reach` explicit; the pool per binding falling back to `worker:`; `sourceReach` per pool. Recommended: accept.

## Amendment to decision 0001

The inventory rows for data sources become:

| Where | What happens | Verdict | Change |
| --- | --- | --- | --- |
| Data sources the instance reaches, for apps (`kernel/data/sources.ts:187`) | The control plane opens a connection to a tenant-supplied host to read and write rows for apps, list tables and check health | **Violates Rule 2** | Named exception, behind the egress guard |
| Data sources, for extracts (decision 0018) | The tenant's worker reads the source in an `extract` or `describe-source` task, given only that source, for that task | Complies | None. A managed worker reaches a private source address only inside `WORKER_SOURCE_ALLOW`, for its own tenant and pool |
| Data sources reached by workers only (decision 0024), added 2026-12-07 | Every read (Test, health, tables, schema, rows, widgets and query inputs, the assistant, scripts' `uses.sources`) is a `describe-source` or `read-source` task on a worker of the binding's pool, given only that source for that task; the control plane never connects; nothing writes | Complies | None |
| Data source health checks | For a source the instance reaches, the same connection on a schedule; for one reached by workers only, a `read-source` task while a worker of its pool is online | **Violates Rule 2** for the first | Behind the egress guard, with the first row |

The owner's decision on data sources becomes: "Apps' reads and writes, table lists and health checks of a source the instance reaches stay on the control plane, behind the egress guard, as a named exception. Extracts read a source on the tenant's worker (decision 0018, 2026-12-05). A source whose binding says only workers reach it is read only through tasks on a worker of its pool, and only read (decision 0024, 2026-12-07)."

The row's pointer, `sources.ts:120`, is `sources.ts:187` since 0.11.

## Amendment to decision 0018

- **§1**: "The task is queued on the worker pool the data source names" becomes "on the data source's pool: its binding's, else its definition's `worker:`, else the default pool (decision 0024 §2)".
- **§2**: `GET /worker/tasks/:id/source` is open to `extract`, `describe-source` and `read-source`.
- **§4**: the lease's `reach` holds only the sources of the leased worker's pool (decision 0024 §8).
- **§7** becomes: "**What stays on the control plane.** For a source the instance reaches, unchanged: apps' reads and writes of its rows, the list of its tables on its pages, its health checks, and scripts' `uses.sources` calls (`routes/worker.ts:1185`), under decision 0001's named exception and the egress guard. For a source whose binding says only workers reach it, none of them: each is a task on a worker of its pool, read-only (decision 0024)."
- **Owner's decisions**, "Where the pool is named": "`worker:` on the `data_source` kind, as on a script; a workspace's binding may name another pool for that workspace only, shown in the deploy review (owner, 2026-12-07)". "Apps' reads of a source": "Decided in 0.12 (decision 0024): a source the instance reaches, on the control plane; one only workers reach, through them, read-only."

## Owner's decision (2026-12-07)

The owner accepted this record as written, every recommendation and default, with one addition: "add the CLI support as issues for 0.12.0".

| Question | Decision |
| --- | --- |
| Cache lifetimes | Rows shared for 30 s after a task ends, then erased; the table list and schema kept until read again, shown with their age |
| The no-worker wait | At once when no worker of the pool has been seen for a minute, else 30 s |
| Scripts' `uses.sources` | Answered by a `read-source` task on the source's pool, for a script on any pool; the script's process is never given the source |
| A slot for short tasks | A worker keeps one slot for `read-source`, `describe-source` and `test-connection` |
| `read-source` tasks | Pruned after 1 day; their rows erased after 30 s |
| Limits per answer | 200 rows, 256 KB, a value cut past 16 KB, 15 s a statement |
| Audit | Each serve of the source to a task, as decision 0018 |
| Where "reached by workers only" is set | The console, the API, the assistant, and the CLI (#612), all in 0.12 |
| #414's defaults | Accepted: `reach` explicit; the pool per binding, falling back to `worker:`; `sourceReach` per pool |
