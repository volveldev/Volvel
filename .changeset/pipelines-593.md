---
"@volvel/sdk": minor
---

### For tenant developers

- **A data source can be reached by workers only.** A database on a client's own network, which
  only a worker inside that network reaches, is connected with **Reached by: Workers only** under
  **Data sources** (or `reach: "workers"` on `PUT …/data-source-bindings/<path>`, or the
  assistant's set-up card). Volvel then never connects to it itself: its **Test**, its health
  check and its tables are asked of a worker of its pool, and it is read-only. Its page shows its
  tables as a worker last read them, with when, and **Read the tables again**. Adding, changing or
  deleting its rows is refused (`409 source_read_only`), from the console, the API and scripts
  alike.
- **No worker online is said at once.** With no worker of the source's pool seen in the last
  minute, **Test** answers at once, naming the pool and when one was last seen
  (`503 no_worker`), instead of "could not be reached". Otherwise it waits up to 30 seconds for a
  worker. Its health is **Not checked**, not failing, while none is online, and scheduled checks
  do not pile up meanwhile.
- **A workspace can name its own pool for a source.** **Worker pool** on a source's connection
  (`pool` in the API) is the pool of workers that reads it in that workspace, for its extracts
  too, over the `worker:` its definition names: dev's source on the office network, production's
  at the clinic. A deploy says when a workspace's connection names another pool than the
  definition, and warns when no worker of that pool has ever connected.

### For operators

- **A worker host opens a source only to the workers of its pool.** A managed worker is given
  only the addresses of the sources its pool reads, inside `WORKER_SOURCE_ALLOW`: a source read by
  another pool is no longer opened to it.
- **A worker keeps one slot for short reads.** A worker of more than one slot keeps one for
  reading a source's tables, testing a source and testing a connection, so a person's read never
  waits behind a long extract or script. Run workers of this release with this control plane: an
  older worker does not take the new reads, and a read waits for one that does.
