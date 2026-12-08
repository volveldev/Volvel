---
"@volvel/sdk": minor
---

### For tenant developers

- **A time without a zone can be given its zone, whatever the database.** The extract editor
  offered **Time zone of <column>** only for a PostgreSQL `timestamp`. It now offers it for every
  time a source keeps without a zone: a MySQL `datetime`, and a SQL Server `datetime2`, `datetime`
  or `smalldatetime`. A MySQL `timestamp` or a SQL Server `datetimeoffset` is a moment already, and
  is not offered one. `GET …/data-source-reads/<source>` says which columns these are, as `zone`.
- **New pages for the new sources.** "Connect a MySQL or SQL Server database as a data source",
  "Read a source only your own workers reach", "Data source kinds and types" (each kind's settings
  and what each of its column types becomes), "Data source schema history" and "How a data source
  is read" are in the documentation.

### For operators

- **Fernhill reads a MySQL and a SQL Server.** The example's seed now makes VetSupply's catalog in
  MySQL, bound as `vetsupply`, and Riverside's lab in SQL Server, bound as `lab` and reached only by
  the clinic's worker, which the seed runs in Docker from the image `volvel/worker`. Their pipelines,
  written in the repository under `vetsupply/` and `lab/`, run with the others, and `lab` is
  backfilled through the worker. Start the dev stack's engines first:
  `docker compose -f deploy/compose/compose.dev.yaml --profile sources up -d mysql mssql`. Without
  MySQL, SQL Server or Docker, the seed says which it skipped and leaves those pipelines out of the
  deploy. `VETSUPPLY_ADMIN_URL`, `VETSUPPLY_FOR_INSTANCE`, `LAB_ADMIN_URL` and
  `FERNHILL_WORKER_IMAGE` point it elsewhere. See "Set up the Fernhill example".
