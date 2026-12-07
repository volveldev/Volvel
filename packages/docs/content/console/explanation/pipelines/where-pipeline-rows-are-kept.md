---
title: Where a pipeline's rows are kept
description: Every derived table is kept in Postgres, beside the tables people fill. What a separate analytical store would have gained and cost, as measured, how large pipelines stay fast without one, and what would reopen the question.
subjects: [pipelines, models, database, operators]
since: "0.11"
---

Every model writes its rows into a table of the workspace's Postgres database: the same database, and the same kind of table, as the tables people fill. This page explains why there is no second store for analytics, what keeps a large pipeline fast in Postgres, and what would change the answer.

## The idea

A derived table is a table. Apps, dashboards, queries, scripts and the assistant read it as they read any table, through the same row rules, and an export, a clone or a backup carries it with the rest. An instance needs containers, Postgres and an object store, and Postgres is the only service that keeps rows.

An analytical engine reading files in the object store (DuckDB over Parquet, or a DuckLake) was measured against Postgres on Fernhill scaled to 200 clinics over three years: 10,000,000 invoices and 50,000,000 visits. It built models 9 to 20 times faster, and read a year of raw visits 10 to 20 times faster. It did not make what people look at faster: a dashboard reads a model's derived table, and Postgres answered those reads in 20 to 200 ms.

## What a second store would cost

It would bring back the three problems that kept queries on Postgres in the first place:

- **Stale data.** A store fed by copies holds what was copied last. A person who saves an invoice would see it in Postgres at once and on a dashboard later.
- **A second copy.** Each copied table is a second place to back up, export, clone, restore and purge, and its backup and the database's must agree.
- **Row rules written twice.** An analytical engine has no row rules of its own, and a rule kept in its session was undone by the SQL it was meant to bound. Each rule would have to be compiled a second time, into every query.

It would also cost an operator memory (0.4 to 2.6 GB for one build or query at that size), extensions shipped in the image for an instance that runs offline, and a runner of its own, since workers do not reach the object store and the control plane should not hold a build's memory.

## How large pipelines stay fast

At 50,000,000 visits, every derived-table read was under 200 ms, the slowest model run under two minutes against a five-minute limit, and a year of raw visits 2 to 7.5 seconds against a query's 15-second limit. Two features of models carry the large tables:

- **Reading only new rows.** An incremental model reads a window past the highest value it holds, so a model over every invoice reads a day's. See [Make a model read only new rows](../../../develop/how-to/pipelines/make-a-model-incremental).
- **Partitions.** A partitioned model rewrites whole days, weeks or months, and a backfill rebuilds them one at a time. Measured, a year of the partitioned visits read in half the time. See [Partition a model's table by day, week or month](../../../develop/how-to/pipelines/partition-a-models-table).

## What would reopen it

The question is reopened when any of these is seen on a real tenant:

- a fact table past about 100,000,000 rows;
- a model run past two minutes, routinely, after it is incremental and partitioned;
- a model that must write more than the 1,000,000 rows one run may (`MODEL_ROWS_MOST`);
- a dashboard that must read raw facts, not a model, for many people at once;
- an operator asking for it.

Until then, an operator runs nothing besides Postgres and the object store for pipelines.

## How it fits

- [How pipelines work](how-pipelines-work): what a model and a derived table are.
- [Sizing and scaling](../../../self-host/explanation/running/sizing-and-scaling): what an instance needs as it grows.
