---
"@volvel/sdk": minor
---

### For tenant developers

- **A data source says which pool reads it.** The list of data sources and a source's page say
  "Read by workers of the "clinic" pool · 1 online", or since when no worker of it is online. The
  pool links to its row on the Workers page. A source Volvel reaches itself, whose extracts run on
  a pool other than the default, says so too.
- **Waiting for a worker is said the same everywhere.** Test, a source's table list, a page of its
  rows, a dashboard widget and the extract editor say "Asking a worker of the "clinic" pool…" once
  a read has waited a second. When no worker answers, they say so with what to do: start one, with
  a link to the pool, or try again. The tables still shown are given with their age.
- **"No worker" is said once on a source's page.** Right after a source is set to be read by a
  pool with no worker online, its table list and its rows both waited on one: the page now says it
  once, and **Try again** asks both again.
- **A worker that could not reach the database says so.** The database's own words (cannot
  connect, refused) are shown with "A worker of the "clinic" pool tried to read …", so it is clear
  the worker, on its own network, tried.

### For operators

- **The Workers page lists each pool's data sources.** Each pool lists the data sources it reads,
  by workspace, each linking to its page, with "only through it" for a source only that pool's
  workers reach. A pool that reads data sources and has no worker online is marked, as a pool that
  runs scripts is. A pool a data source names that nobody made is shown, as one a script names is.
- **The queue says what its tasks are.** "Tasks for Volvel waiting too" counts them by kind:
  reads of data sources, reads of their tables, extracts, connection tests, schema reads and alerts.
- **The API says how many workers of a pool are online.** A data source binding's `workers` gains
  `count` and `managed`; a worker pool gains `sources`.
