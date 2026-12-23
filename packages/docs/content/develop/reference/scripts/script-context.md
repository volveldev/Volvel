---
title: The script context
description: "Every member of ctx, the second argument of a script: connections, secrets, variables, tables, files, events, the log and the run."
subjects: [scripts, sdk]
---

A script's function is called with its input and a `ctx`: what the run is allowed to reach and what it knows about itself. The type is `ScriptContext` from `@volvel/sdk`. A script reaches only what it declared: asking for anything else fails. Every call to the instance goes over the worker's own channel and is limited to the run's own connections, secrets, variables, data, files, events and tags.

This page is the same for a script written in the console, whose function is `export default async function (given, ctx)`, and for one made with [`defineScript`](define-script), whose function is `run(input, ctx)`.

## Members

| Member | What it gives |
| --- | --- |
| `ctx.connection<Client>(path)` | A client for a connection the script declared. An `http` or `oauth2` connection gives an `HttpClient`; a connector of your own gives what its `create` returns. |
| `ctx.connections(group)` | `.get(key)` is a client for the member of a connection group with that key, and throws when the group has none. `.keys()` is the members, as `{ key, label }`, at most 1,000. |
| `ctx.secret(name)` | The value of a secret the script declared, as a string. Do not return it or write it into a file. Volvel stores exactly what a script returns and writes (see [How secrets and credentials are kept](../../../administer/explanation/configure/how-secrets-are-kept#masking)). |
| `ctx.variable(path)` | The value of a variable the script declared. Always a string. |
| `ctx.table(table)` | A `TableClient` for a table the script declared. Typed when given the table's definition. |
| `ctx.source(path).table(name)` | A `TableClient` for a table of a data source the script declared. `as` has no effect there. For a source reached only through workers, see below. |
| `ctx.files` | `put(name, content, contentType?)` stores a file in the workspace and gives `{ id }`, at most 25 MB. `get(id)` gives `{ name, contentType, content }`. |
| `ctx.events.publish(event, payload)` | Publishes an event the script declared, with a payload checked against the event's schema. Its subscribers are started before the call returns. |
| `ctx.log` | `debug`, `info`, `warn` and `error`, each `(message, fields?)`. Each line is kept with the run. |
| `ctx.run` | What the script knows about its run. See below. |
| `ctx.signal` | An `AbortSignal` that aborts when the run is canceled or runs out of time. Pass it to anything slow. |

`console.log`, `console.info`, `console.debug`, `console.warn`, `console.error` and `console.trace` are also written to the run's log.

### `ctx.run`

| Member | What it holds |
| --- | --- |
| `id` | The run's ID. |
| `attempt` | 1 on the first attempt. A retry is a new attempt of the same run. |
| `idempotencyKey` | The same across all attempts of one run. If a caller started the run with a key, it is that key, as the caller sent it. Two callers can send the same key, so two runs can have the same value. For other runs, Volvel makes the key, such as `flow:…` for a flow step. To give another system a key that is different for each run, use `id`. |
| `trigger` | `{ type, … }`: what started the run, such as `manual`. If a webhook, the API or `volvel run --remote` sent numbers with too many digits, `roundedNumbers` has `paths` (where they are in the input, at most 20) and `count`. The input then has other numbers. The sender must send them as text. |
| `startedBy` | `{ type, id }`: `member`, `end_user` or `service_account` with their ID, or `system` for a schedule, a webhook or an event. |
| `tag(...tags)` | Labels the run so it can be found by them. At most 10 per run, each 1 to 64 characters of `a-z`, `0-9` and `_.:-`. A step of a flow labels its flow run too. |

### A table client

`ctx.table(…)` gives these methods. Without `.as(...)` a script acts as the workspace and reaches every row.

| Method | What it does |
| --- | --- |
| `find(options?)` | Rows that match. `filter`, `sort` (column names, a leading minus sorts down), `limit` (default 50, at most 1,000) and `offset`. |
| `get(id)` | The row with that ID, or null. |
| `insert(row)` | Adds a row and gives it. |
| `insertMany(rows)` | Adds 1 to 1,000 rows. Either all are added or none. |
| `update(id, changes)` | Changes a row and gives it. |
| `delete(id)` | Removes a row. |
| `aggregate(options?)` | Counts, sums, averages, least and most, over the rows or over groups. `group` up to 3 columns (a date can be gathered with `created_at:month`, `day`, `week` or `year`), `measures` up to 5 (`count`, `count:column`, `sum:column`, `avg:column`, `min:column`, `max:column`), `filter`, `sort`, and `limit` (default 200, at most 1,000). Gives `{ items, truncated }`. |
| `as(principalId)` | The same table as one person sees it: its row rules apply as they would to that person. Use `ctx.table(orders).as(ctx.run.startedBy.id)` in a script started from an app. |

#### Long numbers in a `json` column

A script holds a number as JavaScript does, with about 15 digits. A longer number, such as the ID `1234567890123456789`, comes to the script rounded, as `1234567890123456800`. When the script writes that JSON back, Volvel repairs what it can:

- When a script or a flow changes a row, Volvel keeps a long number of the stored JSON where the new JSON has what it rounds to.
- Two long numbers of that JSON can round to the same number, or the new JSON can have the rounded number more often than the row did. Volvel then keeps a long number only when it is clear what it belongs to: each of them is still at its place, and the list and the object that hold it did not change. The others stay rounded.
- Volvel keeps at most 1,000 long numbers in one value. The others stay rounded, also when you changed another key.

The run's log says it once for each column, with the path of the number: that a long number was kept, or that a number can be rounded. The API does the same when a program changes a row. Its answer names the numbers that it kept in the header `volvel-kept`.

To store exactly the rounded number where the row has the long one, make the column empty first:

```ts
await ctx.table("orders").update(id, { extra: null });
await ctx.table("orders").update(id, { extra: { id: 1234567890123456800 } });
```

To keep each digit of a new number, write it as text: `"1234567890123456789"`.

### A source reached only through workers

A data source whose connection in the workspace says it is reached by **workers only** (a database on a client's network) is read through a worker of its pool, whatever pool the script runs on. The script's own process is never given the source's password. The same calls work, with these differences:

| Call | Through a worker |
| --- | --- |
| `find(options?)` | Read by a worker of the source's pool. At most 200 rows at a time, whatever `limit` says; page with `offset`. Rows of more than about 240 KB at once fail: ask for fewer. |
| `get(id)` | Read by a worker of the source's pool. |
| `insert`, `insertMany`, `update`, `delete` | Refused before anything reaches the source: `409 source_read_only`. Volvel only reads such a source. |
| `aggregate(options?)` | Refused: read the rows with `find` and total them in the script. |

The columns are the ones a worker last read of the table. A read is answered at once when no worker of the pool has been seen for a minute: 'No worker of the "clinic" pool is online to read "lab" (last seen …). Start one, then try again.' Otherwise it waits up to 30 seconds for one, and a read still waiting after a second says so in the run's log: 'Waiting for a worker of the "clinic" pool to read "lab".' Each time a worker is given the source for a read, the audit log says `data_source.served` with the run and the script.

A filter is a condition `{ column, op?, value? }` or `{ and: [...] }` or `{ or: [...] }`. `op` is `eq` (the default), `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `has`, `contains`, `not_contains` or `is_null`. A row with no value in the column is not found by `ne`, and is found by `not_contains`. To find both with `ne`, write `{ or: [{ column, op: "ne", value }, { column, op: "is_null" }] }`.

### An `HttpClient`

A connection of the `http` or `oauth2` kind gives an `HttpClient`:

| Method | What it does |
| --- | --- |
| `request(path, options?)` | A request with `method`, `headers`, `query`, `json`, `body` and `allowFailure`. |
| `get(path, options?)` | A GET. |
| `post(path, json?, options?)` | A POST of `json`. A `body` in `options` is ignored. |

A response that is not successful throws an `HttpError` with `status` and `response`, whose message is `GET https://… answered 401.` The query is left out of the message so that a key in it is not written to the log. With `allowFailure: true` the response is returned instead. A connection reaches only its own address: a redirect to another origin is refused, and at most 5 redirects are followed. The client has no `put`, `patch` or `delete` method; use `request` with `method`.

## What does not exist

| Not there | Use |
| --- | --- |
| `ctx.query`, `ctx.rows` | `ctx.table(…).find(…)` |
| `ctx.sources` | `ctx.source(path).table(name)` |
| `ctx.http`, `ctx.smtp`, `ctx.oauth2` | A connection: `ctx.connection(path)` gives an `HttpClient`, a mail client or an OAuth client. |
| `ctx.state` | A table. |
| `ctx.idempotency` | `ctx.run.idempotencyKey` |
| `ctx.logging` | `ctx.log` |

## What a run is limited to

- A script sees an environment of `PATH`, `TZ`, `LANG`, `TMPDIR` and `NODE_EXTRA_CA_CERTS`, and no credential of the worker.
- A script written in the console may import `@volvel/sdk` and `node:` modules only.
- Without `.as()`, a script reaches every row of a table it declared.
- A script is trusted with files: it may read a file of the workspace by its ID, declared or not.

## Related

- [Scripts in code](define-script)
- [Test scripts in code](../../how-to/scripts/test-scripts-in-code)
- [How scripts run](../../explanation/scripts/how-scripts-run)
- [The generated SDK reference](../sdk/sdk)
