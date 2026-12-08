---
title: Read a source only your own workers reach
description: "Connect a database that only a worker in its own network reaches, such as a clinic's server, so that Volvel reads its tables, rows and extracts through that worker and never connects to it."
subjects: [data-sources, workers]
---

## Read a source only your own workers reach

By the end a database that the instance cannot reach, such as Riverside's lab server inside the clinic, is a data source of the workspace. A worker of your own, in the database's network, reads it: its tables, its rows as you browse, **Test**, its health and its extracts. Volvel never connects to it, and nothing has to be opened toward the clinic: the worker only makes outbound requests to the instance.

Fernhill's seed sets this up for `lab`: Riverside's lab analyser keeps its results in SQL Server, and a worker of the pool `riverside-clinic` reads it.

## Before you start

- You hold `worker:write` in the tenant to create a worker's credential, `data_source:write` to connect the source and `resource:write` to declare it. `workspace_admin` has the last two.
- A machine in the database's network that runs Docker, and reaches the instance over HTTPS.
- A user in the database that may only read, as in [Connect a MySQL or SQL Server database as a data source](connect-a-mysql-or-sql-server-database#make-a-user-that-may-only-read). PostgreSQL, MySQL and SQL Server can each be reached this way.

## Run a worker in that network

:::steps
1. Open **Workers** in the tenant and create a credential with a pool of its own, such as `riverside-clinic`. The token is shown once.
2. On the machine in the clinic, run the worker's image, `volvel/worker`, with that token, as [Run a standalone worker in another network](../../../self-host/how-to/running/run-a-standalone-worker) says. The worker reaches what its own network reaches.
3. On **Workers**, the worker is listed as online with its pool and "reads MySQL, PostgreSQL, SQL Server". A worker older than 0.12 reads PostgreSQL only.
:::

## Declare it with its pool

Give the declaration the pool, so that every workspace reads it there unless its connection says another:

```yaml title=platform/lab.data_source.yaml
schemaVersion: 1
body:
  connector: sqlserver
  worker: riverside-clinic
  description: "Riverside's lab analyser: the SQL Server in the clinic where it keeps each pet's results. Only a worker of the riverside-clinic pool, on the clinic's own network, reaches it, and Volvel only reads it."
```

Deploy it, or declare it in the console with **Declare source** as for any source.

## Connect it through the worker

:::steps
1. Open **Data**, then **Data sources**, and press **Connect** on the source's row.
2. Set **Reached by** to **Workers only**. The line under it says that only a worker on the database's own network reaches it, and that Volvel then never connects to it.
3. Type **Worker pool**, `riverside-clinic`, or leave it empty to use the declaration's `worker:`. Dev and production can name different pools.
4. Fill in the address as the worker reaches it. Fernhill's worker knows the lab as `lab.riverside-clinic.internal`, a name the instance cannot even look up. Then the user or sign-in and its password, as for any source.
5. Press **Connect <path>**. The notice says Volvel no longer connects to it, and a worker of its pool is asked to read its tables.
6. Press **Test**. The worker answers, and **Health** says **Reached**.
7. Open the source. 'Read by workers of the "riverside-clinic" pool' with how many are online, then "Tables as a worker of the "riverside-clinic" pool read them <time ago>." with **Read the tables again**. The chosen table's rows are read by the worker as you browse, with "Reached only through a worker: read-only."
:::

From a terminal, `volvel sources bind lab --reach workers --pool riverside-clinic …` does the same, with the settings of [Flags, environment and exit codes](../../../develop/reference/command-line/flags-and-exit-codes#the-settings-of-sources-bind).

## The result

The source is read only by workers of its pool: its tables, its rows, **Test**, its health every 10 minutes, a widget's reads, the assistant's and an extract's runs. Each time a worker is given the source's password for a read, the audit log says `data_source.served`. An extract of one of its tables is made and run as any other: see [Copy a data source's table](../../../develop/how-to/pipelines/copy-a-data-source-table). No row of it can be added, changed or deleted, whatever its kind.

## If it does not work

- **'No worker of the "<pool>" pool is online (last seen <time>).'** Start the worker, or check that its credential's pool is the one the source names.
- **'No worker of the "<pool>" pool answered in 30 seconds…'** A worker of the pool is online and took nothing: it may be busy with as many runs as `VOLVEL_WORKER_CONCURRENCY` allows.
- **"No worker of the pool "<pool>" reads SQL Server sources. Upgrade the worker to 0.12 or later."** The pool's workers are older than 0.12.
- **'A worker of the "<pool>" pool tried to read <path>, and could not'**, with the database's own words. The worker reaches the database from its own network: check the address from that machine.
- **The worker's Azure identity is refused on a source this instance reaches.** That sign-in is offered only while **Reached by** is **Workers only**.
