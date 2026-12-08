---
"@volvel/sdk": minor
---

### For tenant developers

- **MySQL data sources are read, read-only.** A `connector: mysql` source (MySQL 8.4 and later)
  is used as a Postgres source is, except that nothing writes to it in this version: **Test**
  answers, its page lists its tables and views and pages, filters, sorts and searches their rows,
  a widget or a query input lists them, and the assistant lists, describes, reads and counts them.
  Add, Edit and Delete are not offered, and its page says why: "MySQL sources are read-only in this
  version." The API refuses a write in the same words (`source_read_only`). Writes come in 0.13.
- **An extract copies a MySQL table** on the workspace's worker, in full, by watermark
  (`incremental: { by, lookback }`) or as a backfill of a range, each read at one moment (a
  consistent snapshot). Each MySQL type becomes a column by one map: `tinyint(1)` and `bit(1)` are
  booleans, `decimal` a number, `datetime` a time read as UTC unless `zones:` names its zone (by
  the same rule as Postgres on the days the clocks change), `timestamp` the moment MySQL keeps,
  `set`, `time` and spatial types their text. A zero date (`0000-00-00`) is read as empty, and
  binary and blob columns are left out; the deploy review says each. A `bigint unsigned` past
  9223372036854775807 fails the run, naming the row's key. A MyISAM table is copied with a warning,
  since it keeps no snapshot, and its run says `isolation: none`.
- **MySQL's refusals are said in plain words**: a wrong password, no password, an unknown
  database, a server that does not offer TLS, a certificate that cannot be checked (choose
  "encrypt" to not check it), a table or column gone since the deploy.
- **One code for a kind of database this version does not read.** `source_not_read` is gone:
  Test, the table list and rows of a SQL Server source answer `source_unsupported`, as the row
  layer does, and its setup is kept until the instance reads it.

### For operators

- **The worker reads MySQL.** Workers of this version say they read `mysql`, and are given MySQL
  sources' extracts and table reads. A worker reaches the MySQL server's port (3306 unless the
  binding names another); a managed worker on a private address does so only inside
  `WORKER_SOURCE_ALLOW` on the worker host, or `EGRESS_ALLOW` for one beside the control plane.
  The instance itself reaches a MySQL source it lists rows of, through its egress guard. MySQL is
  always reached over TLS. A MySQL source may also be reached only by workers (`reach: workers`):
  its Test, health and tables then go through a worker of its pool that reads MySQL.
