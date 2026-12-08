---
title: How a data source is read
description: "Who reads a data source, the instance or a worker, why MySQL and SQL Server are read and not written, what one moment means for a copy on each kind of database, and what the network must allow."
subjects: [data-sources, workers, models]
---

A data source is a database that belongs to someone else: an old practice system, a supplier's catalog, a lab analyser's server. Volvel connects to it, or has a worker connect to it, and reads it where it is. Nothing is copied unless an extract copies it, and Volvel never changes a source's structure.

## Two readers: the instance and a worker

Two different things read a source.

- **The instance** answers a person or a page: the source's tables and rows on its page, **Test** and the health check every 10 minutes, a widget's rows, a query's input, the assistant. It connects itself, holds at most 4 connections per source, and stops a statement after 15 seconds.
- **A worker** reads for a pipeline: an extract's run, its backfill, and a deploy's read of the tables it copies. The run is long, so it is a worker's, never the instance's, and the worker is given the source's password for that one read. Which worker is the source's pool: the one its connection names, else its declaration's `worker:`, else the default pool.

A source connected with **Reached by** set to **Workers only** has one reader: a worker of its pool. Everything the instance would have read goes to that worker as a task, and the page waits for its answer, up to 30 seconds. This is for a database the instance cannot reach and should not: a server in a clinic, behind a firewall, that a worker on the clinic's network reaches by a name only that network knows. The worker opens no port; it asks the instance for work. Fernhill's `lab` is read this way, by the worker of the `riverside-clinic` pool.

## Why MySQL and SQL Server are read, not written

Volvel reads MySQL and SQL Server sources and does not write to them. A PostgreSQL source's rows can be changed on its page, by scripts and by widgets, when its user may; a MySQL or SQL Server source's cannot, and the API refuses a write with `source_read_only`. Neither can a source reached by workers only, of any kind. These databases are copied from: a pipeline brings their rows into the workspace, where they are joined, tested and shown. The user you connect with should also only read, because a worker is given its password for each copy.

## One moment per copy

A copy that reads a table while it changes can hold half of a change. Each kind of database is asked to read the whole table as one moment, as it can:

- **PostgreSQL** reads in a read-only `repeatable read` transaction.
- **MySQL** reads with a consistent snapshot, in UTC, when the table is InnoDB. A MyISAM table keeps no snapshot: its copy may miss or repeat rows written during it, and its run's record says `isolation: none`.
- **SQL Server** reads with snapshot isolation when the database allows it. A database that allows only read committed snapshot gives one moment per statement, and one that allows neither reads committed rows as they come. Either way, the source's page and the run say so, with the line its administrator runs to allow snapshot reads. Volvel never changes that setting: it makes every write in the database keep row versions, which is the database owner's choice.

An incremental extract reads only the rows changed since its last copy, by a column such as `updated_at`. Its window is the same on every kind: from the highest value it has, less its lookback, so a late row is read again.

## Times without a zone

PostgreSQL's `timestamp`, MySQL's `datetime` and SQL Server's `datetime2` hold a clock time without saying where. A copy reads it as UTC unless the extract names its zone: VetSupply keeps Chicago time, Riverside's lab analyser Los Angeles time. A time that happens twice or never in a zone's change of clocks is read as PostgreSQL reads it, on every kind.

## The network

The instance and a worker each have their own guard.

- **The instance** refuses loopback, private and link-local addresses, cloud metadata among them, unless its operator lists them in `EGRESS_ALLOW`. A source it reaches on such an address needs that.
- **A worker on the instance's own worker host** reaches a private address only inside the host's `WORKER_SOURCE_ALLOW`, only for the tenant that bound the source, and only on the source's port.
- **A worker of your own**, run with the image `volvel/worker` in another network, reaches what that network reaches.

See [What an instance reaches](../../../self-host/explanation/running/egress-and-offline) and [Workers, users and what a script can reach](../../../self-host/explanation/running/managed-workers-and-isolation).

## When the source changes

Volvel keeps a version of a source's table each time a read finds it changed, and checks a change against the extracts that copy it and the models after them. A dropped or retyped column is said before the next run fails, with the models it would break. See [Data source schema history](../../reference/queries/data-source-schema-history).

## Related

- [Data source kinds and types](../../reference/queries/data-source-kinds-and-types)
- [Connect a MySQL or SQL Server database as a data source](../../how-to/queries/connect-a-mysql-or-sql-server-database)
- [Read a source only your own workers reach](../../how-to/queries/read-a-source-only-workers-reach)
