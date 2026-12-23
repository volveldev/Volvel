# Worker protocol

Version 1. Last updated: 2026-12-19

This is one of the platform's two language-neutral contracts. The other is the manifest format in `schemas/`. A worker written in any language that follows this document can run a workspace's code. The control plane needs no change for it.

The machine-readable form of every route below is in the API description at `/api/v1/openapi.json`, under the tag "worker protocol".

## Rules

- **The worker always calls.** Every exchange is an HTTPS request from the worker to the control plane. The control plane never opens a connection to a worker, so a worker can sit inside a private network.
- **JSON** request and response bodies. Errors are RFC 9457 problem details.
- **Delivery is at-least-once.** A run may be attempted more than once, and two attempts can overlap for a moment after a worker is presumed lost. Code must be safe to run twice. Each run carries an idempotency key that is the same on every attempt.
- **A run reaches what its script declared, and what its flow step handed it.** Added in 0.5.0. A step of a flow can hand its script connections, tables and events with `with`, when the script says in `node.takes` that it takes such things. Where a route below answers only for something the script declared, it answers for these too, for that run alone. A worker needs to do nothing for this.
- **An attempt is identified by the run ID and an attempt number.** Every report names both. A report for an attempt that is no longer in progress is refused with 409 and changes nothing.
- **A call for a script names its attempt in the query.** Added in 0.14.0. On `events`, `data`, `files` and `tags`, send `?attempt=N` in the query. Send the script's body as the script wrote it: a worker does not write its own values into text that a script made. The control plane reads the attempt in the query first. It reads an `attempt` in the body only when the query has none, as from an older worker.

## Credentials

A worker sends `Authorization: Bearer <credential>` on every request. Credentials start with `vxw_`.

A credential is scoped to one tenant, and optionally to one workspace in it. A worker is only ever offered, and can only ever read, what its credential covers. Anything else answers 404.

A credential may also be made for one pool. A script can name the pool it runs on, for work that must happen in a particular place, such as inside a client's network. A worker whose credential has a pool is offered only the runs of scripts that name that pool. A worker whose credential has none is offered only the runs of scripts that name none. The worker itself does nothing different: the pool is a property of its credential. Pools were added after version 1 was published.

401 means the credential is not valid, is revoked or has expired. A worker should stop.

## Routes

All under `/api/v1/worker`.

### `POST /claim`

Asks for the next job. The control plane holds the request for up to `waitSeconds` (at most 25) and answers as soon as there is a job.

Request: `workerId` (a UUID the worker chooses once, at start), optional `version`, optional `waitSeconds`, and optional `kinds`: the kinds of job the worker takes, `run` and any [task kinds](#tasks) it knows. A worker that sends no `kinds` is given runs only. Added in 0.6.0. The control plane keeps the kinds that all the claims of a worker named: a model's work that no connected worker of its pool takes fails after 10 minutes, and says so. Kept since 0.15.0.

Optional `connectors`: the databases the worker has a reader for, of `postgres`, `mysql` and `sqlserver` (decision 0023 §9). Added in 0.12.0. A task that reads a data source is given only to a worker that names the source's connector. A worker that sends no `connectors`, as one older than 0.12 does, reads `postgres` only. The control plane keeps what a worker last said beside its version, and the tenant's `GET /workers` lists it.

Optional `machine`: `{name, slots}`, the machine the worker shares with other workers and how many scripts it runs at once. Added in 0.7.0. Workers that send the same `name` are held together to `slots`: past it, and past a tenant's fair share while other tenants on the machine wait, the claim gets no job. The worker host and the control plane hand their workers this in `VOLVEL_WORKER_MACHINE`, as `<name>|<slots>|<memory floor MB>`. A worker given it also stops claiming while the machine's free memory is below the floor. A standalone worker sends nothing and is held only to its own concurrency.

Response: `{"job": null}`, a run, or a [task](#tasks). A run has `kind: "run"`, absent from a control plane older than 0.6.0, and:

| Field | Meaning |
| --- | --- |
| `runId`, `attempt` | Identify this attempt in every later request |
| `workspaceId` | The workspace the run belongs to |
| `script.path`, `script.entry` | The script, and the name it is exported under in the bundle's code. Since 0.5.0 this may be a trigger source: it is run exactly as a script is, and what it returns is its output |
| `input` | The script's input |
| `bundle.id`, `bundle.digest` | The bundle this run is pinned to |
| `timeoutSeconds` | How long this attempt may take |
| `memoryMb` | The most memory the script may use, in MB. Default 512. The reference worker holds a script's whole process to it, plus 64 MB for Node itself. A worker that cannot limit memory may ignore it |
| `heartbeatSeconds` | Send a heartbeat at least this often |
| `idempotencyKey` | The same on every attempt of this run |
| `trigger` | What started the run |
| `startedBy` | Who started the run: `type` (`member`, `end_user`, `service_account`, or `system` for a schedule, a webhook or an event) and `id`. Absent from a control plane older than 0.4.0 |

If the worker disconnects while waiting, nothing is claimed for it.

### `GET /bundles/{id}`

Returns the bundle: see `schemas/bundle.schema.json`. A worker must check that the content matches `digest` before running it, and should cache bundles by digest. A bundle never changes.

### `POST /runs/{runId}/heartbeat`

Request: `attempt`, optional `workerId`.

Response: `{"cancelled": false}` while the attempt is this worker's. `{"cancelled": true}` means stop: the run was canceled, or the attempt was taken back. Stop the script and report nothing further.

A worker that sends no heartbeat for 30 seconds loses the job. The job is then offered again, as the next attempt, if the run has attempts left.

The control plane also watches each worker that it or a worker host starts. When such a worker ends, each run and task that the worker holds fails at once with "Its worker stopped before this ended." A run that has attempts left is offered again. Added in 0.14.0.

### `POST /runs/{runId}/logs`

Request: `attempt`, and `entries`: up to 500 of `{time, level, message, fields}`. `level` is `debug`, `info`, `warn` or `error`.

Sizes:

- Send logs in batches, not one request per line. Keep a batch under about 512 KB. A request can hold up to 4 MB, and up to 1 MiB on an older control plane.
- The control plane cuts a line's `message` at 8,000 characters and its `fields` at 32 KB. A note replaces `fields` that are over 32 KB.
- Before it sends a line, a worker cuts the line's `message` well below the body limit. A line at the limit is over it once it is in its JSON envelope.

Masking: the control plane masks the values that a run was given, and secret-looking fields, in what it stores. It masks a message before it cuts it. A worker that cuts a message sends more than 8,000 characters of it. Then a value written across the 8,000th character is whole when it is masked. A line cut to 8,000 characters can keep the first part of such a value, not masked.

An answer of 413: before this limit was stated, a line or a batch over 1 MiB was answered 413. A worker that gets 413 does this, so that one line never holds back the lines after it:

1. It sends the batch again in smaller parts.
2. If a single line is still refused, it sends that line again with its `message` cut to 16,000 characters and large `fields` replaced by a note.
3. If that is refused too, it drops the line and counts it in `logsLost`.

The reference worker keeps 64 KB of a line's message. That is more than the control plane keeps, so a value written across the 8,000th character is still whole when the control plane masks it. It is also small enough that a batch of about 512 KB and one line more stays far under the 4 MB limit. The reference worker sends lines when 512 KB of them wait, and at each heartbeat. It keeps up to 16 MB of lines that wait to be sent. Past that, it drops the oldest lines first and counts them in `logsLost`.

### `GET /runs/{runId}/secrets/{name}?attempt=N`

### `GET /runs/{runId}/variables/{path}?attempt=N`

### `GET /runs/{runId}/connections/{path}?attempt=N`

Read what the running script needs. Each answers only for a name the script declared in its manifest, and 403 otherwise.

- A secret or variable returns `{"value": "..."}`.
- A connection returns `{"connector", "config", "credential"}`. `credential` is absent when the connection has none.
- Since 0.6.0, an `oauth2` connection's `credential` is its current access token, refreshed by the control plane when it is about to run out, and `expiresAt` says when it does. The refresh token and the client's secret are never sent. A connection nobody has authorized, or whose provider refused a refresh, answers 422 with a message for the script to fail with.
- `connector` is `http`, `smtp` or, since 0.6.0, `oauth2`, which a worker builds itself (an `oauth2` client is an `http` client that sends the access token as a bearer token), or, since 0.5.0, the path of a `connector` resource in the run's bundle. For those the worker calls the export named by that connector's `entry` as `create(config, credential, signal)` and hands the script what it returns. A worker that does not know a connector must fail the run with a message that names it.

Fetch these when the script asks, not ahead of time. Do not write the values to logs or to disk.

### `GET /runs/{runId}/connection-groups/{path}?attempt=N`

### `GET /runs/{runId}/connection-group-members/{key}/{path}?attempt=N`

Added in 0.5.0. A connection group is a set of connections of one kind whose members are added per workspace with no deploy, so that a script can choose a credential by data. Both answer only for a group the script declared in `uses.connectionGroups`, and 403 otherwise.

- The first returns `{"items": [{"key", "label"}]}`: the members the group has in the run's workspace, with no credentials.
- The second returns one member as a connection does: `{"connector", "config", "credential"}`. It answers 404 when the group has no member with that key, and the script should fail with that message.

A worker that predates these routes still runs every script that does not use a connection group. Give a script the group through its context only if the worker implements both.

### `POST /runs/{runId}/events`

Publishes an event on behalf of the running script.

Request: `?attempt=N` in the query, then `event` (the event's name) and `payload`.

Response: `{"eventId", "started"}`, where `started` is how many subscribers were started. The event is stored and its subscribers are started before the response is sent.

Answers only for an event the script declared in its manifest, and 403 otherwise. 400 means the payload does not match the event's schema.

This route was added after version 1 was published. A worker that does not offer event publishing to scripts needs no change.

### `POST /runs/{runId}/data`

Reads or writes rows for the running script: in one of the workspace's own tables, or in a table of an external data source.

Request:

| Field | Meaning |
| --- | --- |
| `attempt` | In the query, `?attempt=N`, as for every call for a script. An older worker sends it here, in the body |
| `table` | The table's path. For an external source, the table's name there |
| `source` | Optional. The path of an external data source. Without it, `table` is a workspace table |
| `op` | `find`, `get`, `insert`, `update`, `delete` or `aggregate` |
| `args` | For `find`: `filter`, `sort`, `limit`, `offset`. For `get` and `delete`: `id`. For `insert`: `rows`, 1 to 1,000 of them. For `update`: `id` and `patch`. For `aggregate`: `group` (up to three of `column` or `column:day|week|month|year`), `measure` (up to five of `count`, `count:column`, `sum:column`, `avg:column`, `min:column`, `max:column`), `filter`, `sort`, `limit` |
| `as` | Optional. The ID of a member or an end user of the tenant, usually the run's `startedBy.id`. The table's row policy then applies as it would to that person. An ID that is neither is refused with 400. Without it the script acts as the workspace and reaches every row. Ignored for an external source |

Response: `{"result": ...}`.

| `op` | `result` |
| --- | --- |
| `find` | `{"items": [...], "nextOffset": number or null}` |
| `get` | The row, or `null` |
| `insert` | The inserted rows. Either all are inserted or none |
| `update` | The row as it now is |
| `delete` | `null` |
| `aggregate` | `{"items": [{"by": {...}, "values": {...}}], "truncated": boolean}`, one item for each group, or one item when there are no groups |

A filter is `{"column", "op", "value"}`, or `{"and": [...]}`, or `{"or": [...]}`. Operators: `eq` (the default), `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `contains`, `is_null`. No field accepts SQL.

`aggregate` was added after version 1 was published. A worker that does not offer it to scripts needs no change. A date or a time is gathered into periods that begin at midnight UTC. 422 means the totals took longer than five seconds to work out.

Answers only for a table or a source the script declared in its manifest, and 403 otherwise. 400 means a value does not fit its column, with the column named. 404 means the table or the row is not there. 409 means a value that must be unique is already taken. 502 means an external source could not be reached or refused the request.

### `POST /runs/{runId}/files`

Stores a file in the workspace.

Request: `?attempt=N` in the query, then `name`, `base64` (the bytes), and optionally `contentType`. At most 25 MB.

Response: the stored file: `{"id", "name", "contentType", "sizeBytes", "createdAt"}`. The `id` is what a `file` column holds.

### `GET /runs/{runId}/files/{fileId}?attempt=N`

Response: the stored file as above, plus `base64`. 404 when the workspace has no such file.

The data and file routes were added after version 1 was published. A worker that does not offer them to scripts needs no change.

### `POST /runs/{runId}/tags`

Labels the run, and its flow run when it is a step of one, so it can be found by them.

Request: `?attempt=N` in the query, and `tags`: up to 10 strings of `a-z`, `0-9` and `_.:-`, at most 64 characters each. Response: `{"tags"}`, every tag the run now has; a run keeps at most 10. A bad tag is answered 400 with the tag named.

### `POST /runs/{runId}/complete`

Request: `attempt`, `outputJson`, and optionally `logsLost`. The run succeeds.

- `outputJson` is the output as JSON text, in one string. It is the text that the script's process made, and the worker does not parse it. Text that is not one JSON value is answered 400 "The output is not JSON." A worker older than 0.14.0 sends `output`, the value itself, and that still works.
- `logsLost` is how many log lines the worker held but could not deliver. The run's log then says how many are missing. A control plane that predates it ignores it.

The output can be up to 10 MB as JSON. An output over that is answered 413, so a worker checks first and reports `fail` with the words "The output is larger than 10 MB". 409 means that the attempt was no longer in progress and the output was not recorded.

### `POST /runs/{runId}/fail`

Request: `attempt`, `error`: `{message, stack}`, optionally `retry`, and optionally `logsLost`, as for `complete`.

- Since 0.14.0, the control plane takes a `message` of up to 16,000 characters and a `stack` of up to 64,000. It masks the values that the run was given in each. Then it keeps 8,000 characters of the message and 32,000 of the stack. Send up to 16,000 and 64,000, so that a value written across the place where the control plane cuts is whole when it is masked. A control plane older than 0.14.0 answers 400 to more than 8,000 and 32,000. An older worker sends no more than that.
- `retry: false` says that running the script again would repeat work it already did (its output was too large to report): the run fails now, whatever attempts it has left. A control plane that predates it ignores it and retries as the script says. A worker that omits it is retried as before.

Response: `{"final": false}` when the run will be retried, `{"final": true}` when it has no attempts left.

## Tasks

Added in 0.6.0. A task is work the platform needs done in the tenant's execution context that is not a run of a script: reading what code declares, sending through a tenant's connection, trying a connection. The control plane never runs a tenant's code, and never reaches a tenant's systems, to do these itself (decision 0001). It queues a task, and a worker that takes its kind claims it.

A task is offered before a run: each is short, and a person is often waiting on it. It goes to a worker of the tenant, workspace and pool it belongs to, as a run does. A task that reads a data source (`describe-source`, `extract`) goes only to a worker whose claim named its source's connector: while none of its pool online does, it waits, and when its wait is over it fails saying that no worker of the pool reads that database. A task nobody takes in time, or whose worker stops sending heartbeats for a minute, is failed with the reason.

A task job:

| Field | Meaning |
| --- | --- |
| `kind` | `describe`, `deliver` or `test-connection` |
| `taskId` | Identifies the task in every later request |
| `workspaceId` | The workspace it belongs to |
| `request` | What to do, by kind, below |
| `timeoutSeconds`, `memoryMb`, `heartbeatSeconds` | As for a run |

A task runs as a run does, in a process of its own with the same limits, but it is given what it needs at its start and may ask the control plane for nothing more.

| Kind | `request` | `result` |
| --- | --- | --- |
| `describe` | `bundle` (`id`, `digest`), `entry` | The script's `input` and `output` as JSON Schema, either or both, or `{}` when its code declares neither. A bundle composed by the control plane exports `__vx_describe(entry)`, which returns exactly this |
| `deliver` | `connection` (a path), `payload` | `status`: what the connection's API answered. The connection must be `http`; the payload is posted to its base URL |
| `test-connection` | `connection` (a path), and `bundle` when the workspace has one, for a connector the bundle carries | `ok`, and `status`, `message` and `latencyMs` when known. A connector's own `test` is called when it has one: `http` asks its base URL and treats an answer below 400 as reached, `smtp` connects and signs in. A connection that could not be reached is still a result, with `ok: false`: the task failed only if it could not be tried at all |

### `POST /tasks/{taskId}/heartbeat`

No body. 204. 409 means the task is no longer in progress; stop.

### `GET /tasks/{taskId}/connection`

For `deliver` and `test-connection`: the connection the task names, as for a run, with `connector`, `config` and `credential`. Any other connection, or any other kind, is refused.

### `POST /tasks/{taskId}/complete`

Request: `resultJson`, the result as JSON text in one string, of at most 256 KB in the shape its kind gives. A worker older than 0.14.0 sends `result`, the value itself, and that still works. 409 means the task was no longer in progress.

### `POST /tasks/{taskId}/fail`

Request: `error`: `{message}`. Since 0.14.0, the control plane takes a `message` of up to 16,000 characters, as for a run. It masks the values that the task was given, and keeps 8,000 characters. Send up to 16,000. A control plane older than 0.14.0 answers 400 to more than 8,000.

## What a worker must do

1. Claim. On `null`, claim again.
2. Get the bundle for the job, by digest, from its cache or the control plane.
3. Start sending heartbeats.
4. Run the script named by `script.entry` with `input`, giving it a way to read its declared secrets, variables and connections, a logger, the run's details, and a signal that fires on cancellation or when `timeoutSeconds` has passed. A script that does not stop when the signal fires must be stopped anyway: the reference worker runs each attempt in a process of its own, ends it a few seconds after the signal, and never gives that process the worker credential.
5. Make the calls that the script asks for. The reference worker has at most 16 calls of one script in progress. While 16 are in progress, it reads nothing more from the script's process until one ends. So the next call waits in that process.
6. Send any remaining logs, then report `complete` or `fail`. Keep lines that could not be sent and try them again; report any that are finally given up as `logsLost`.
7. On `cancelled: true` or a 409, stop and report nothing.

A worker that takes tasks does the same for a task job, with the task's routes. A worker that knows no task kinds sends no `kinds`, and is never given one.

## Changes to this contract

Additions that old workers can ignore, such as a new optional field, do not change the version. Anything else is a new version of the protocol under a new path, with the old one kept for a deprecation period.
