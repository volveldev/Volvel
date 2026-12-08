---
"@volvel/sdk": minor
---

### For tenant developers

- **A script reads a data source reached by workers only.** `ctx.source("lab").table("results")`
  with `find` and `get` now works for a source whose connection says only workers reach it, such
  as a database on a clinic's own network. Each read is asked of a worker of the source's pool,
  whatever pool the script runs on, and the script gets the same rows it would from a source
  Volvel reaches itself. The script's own process is never given the source's password. `find`
  gives at most 200 rows at a time; page with `offset`. Before, such a read was refused.
- **Only read.** `insert`, `insertMany`, `update` and `delete` on such a source are refused before
  anything reaches it (`409 source_read_only`), and `aggregate` is refused with words that say to
  read the rows with `find`.
- **Said when no worker is there.** With no worker of the source's pool seen in the last minute,
  the read fails at once, naming the pool and when one was last seen. Otherwise it waits up to 30
  seconds, and a read still waiting after a second says so in the run's log: "Waiting for a worker
  of the "clinic" pool to read "lab"."
- **A run that failed reading a data source says so.** Its page's suggestion names the data source
  and what to do (start a worker of its pool, only read its rows, or check it under Data sources),
  instead of "The service failed on its side".
- **Audited.** Each time a worker is given the source for a script's read, the audit log's
  `data_source.served` names the run and the script, never the password.

### For operators

- A worker of this release reads a source for a script; a worker of an earlier release asked to do
  so fails the read, saying to run a worker of the same release as the control plane.
