# Decision 0022: the lake — Postgres only for now, and what would reopen it

Status: **proposed**, 2026-12-06. The owner decides it before 0.11.0 is called done.
Date: 2026-12-06.
Prompted by: #514, part of 0.11.0 (#413). The spec leaves open "whether an analytical store beside Postgres is used" (`docs/master-spec.md:449`), "against Postgres being the only required stateful service" (`:128`).
Answers: decision 0003's three objections to "a query engine of its own (DuckDB over exported data)": stale data, a second copy of every table, and row policy written twice (`docs/adr/0003-read-only-sql.md`, Alternatives).

## Summary

DuckDB, reading Parquet in the object store or a DuckLake, builds Fernhill-shaped models 9 to 20 times faster than Postgres and reads a year of a 50,000,000-row fact table 10 to 20 times faster. It does not make what people look at faster: a dashboard reads a model's derived table, and Postgres answers those reads in 20 to 200 ms. And it brings back all three of decision 0003's objections, each with a cost measured below.

1. **Postgres stays the only store of rows.** Models, derived tables, queries and dashboards stay on Postgres. Nothing is built on DuckDB or DuckLake in 0.11, and none is planned for 0.12 or 0.13.
2. **The large-table work stays in Postgres**: incremental runs (decision 0019), partitions (#513, decision 0021 when written) and the model pool's limits (decision 0012 §6). Measured here, partitions alone took a year of the fact table from 4.1–5.0 s to 2.0 s for a person and a 50,000,000-row replace from 65–114 s to 48 s.
3. **If the lake comes later, it is DuckLake, embedded, with Postgres as its catalog**, and it holds derived tables only. The design that would follow is in "If the lake is chosen", so that a later record starts from it.
4. **The signs that reopen it** are written down (section 4), in Fernhill's terms: a fact table past about 100,000,000 rows, a model run past two minutes after incremental runs and partitions, or a dashboard that must read raw facts.

## Context

| Fact | Evidence |
| --- | --- |
| Containers, Postgres and S3-compatible storage are the only requirements; the platform runs offline | `docs/master-spec.md:69` |
| Postgres is "the only required stateful service" | `docs/master-spec.md:128` |
| A person's rows are chosen by row policies that read a signed claim through `vx.claim()` | decision 0003 §5; `packages/db/src/datastore.ts:172-215` |
| A rule through a reference (`clinic.code in groups`) is compiled to a `SECURITY DEFINER` function read once per statement | `apps/control-plane/src/kernel/data/apply.ts:735-850` |
| A derived table is a custom table, so every reader reads it with no new code | decision 0013 |
| The object store is put and get of whole buffers: no listing, no ranged reads, no multipart | `apps/control-plane/src/storage.ts:12-22` |
| Workers reach the control plane and the internet, not the database or the object store | `deploy/image/volvel-worker-host:6-11` |
| A query stops at 15 s; a model statement at 5 minutes; a model run writes at most 1,000,000 rows | `apps/control-plane/src/config.ts:384-387` |
| A backup is a `pg_dump` and a copy of the bucket "taken close together" | `packages/docs/content/self-host/how-to/running/back-up-an-instance.md` |

### What was measured

A database of its own on the dev Postgres 18.6 (`shared_buffers` 128 MB, `work_mem` 4 MB, 2 parallel workers per gather: the defaults the bundled Postgres runs with), with the platform's layout copied: `vx.claim()` and `vx.uuid7()` as `datastore.ts` makes them, a login role standing for the data role, Fernhill's rules compiled as `apply.ts` compiles them, and the writes as decision 0012 builds them.

- **Data, Fernhill scaled up to a chain of 200 clinics over three years:** 200,000 clients; **10,000,000 invoices** (2.2 GB with indexes); **50,000,000 visits** (8.1 GB with one index; 8.6 GB partitioned by month).
- **Models:** M1 is Fernhill's `revenue/daily_by_clinic` as written (merge, 10,000,000 invoices to 219,200 rows). M2 is visits by day, clinic and service (replace, 50,000,000 to 952,972 rows). M3 is each client's invoices and visits (merge, a join of both fact tables, 200,000 rows).
- **Reads, dashboard-shaped**, each as a person whose claim gives 10 of 200 clinics and as an administrator (`all`): D1 the derived `daily_by_clinic`, day × clinic over 2026; D2 the same from raw invoices; D3 raw visits, month × service over 2026; D4 the derived visits by month × clinic; D5 one clinic's month of raw visits by day.
- **DuckDB 1.5.6** from Python, `memory_limit` 2 GB, 4 threads, with `httpfs`, `postgres` and `ducklake`; the dev object store (SeaweedFS) as S3. (c) is DuckDB over Parquet files written by a full copy of the Postgres tables. (d) is DuckLake with its catalog in a schema of the same Postgres and its files in the object store.
- The machine is shared with other builds, so Postgres's times moved by up to 2× between runs; both runs are given. Reads are the median of three, warm.

| | (a) Postgres | (b) Postgres, by month | (c) DuckDB, Parquet | (d) DuckLake |
| --- | --- | --- | --- | --- |
| M1 daily_by_clinic, full merge | 7.5–12.2 s | (same table) | 1.1 s | 0.9 s; 0.44 s unchanged |
| M1, one day's invoices changed | 9.5–18.4 s | | | 0.5 s, after 1.2 s to bring the day's 7,299 rows in |
| M2 visits_daily, replace | 65–114 s | 48 s | 5.1 s | 5.4 s |
| M3 client_summary, merge | 35–56 s; 28–42 s unchanged | 23 s; 22 s unchanged | 4.8 s | 4.3 s |
| D1 derived, person / admin | 101 / 128 ms | 21 / 120 ms | 72 ms | 111 ms |
| D2 raw invoices, person / admin | 1.7 / 2.4 s | 0.9 / 2.1 s | 0.3–0.4 s | 0.2 s |
| D3 raw visits, person / admin | 4.1–5.0 / 7.0–7.5 s | 2.0 / 5.2 s | 0.33 / 0.50 s | 0.24 / 0.30 s |
| D4 derived, person / admin | 77 / 198 ms | 85 / 196 ms | 22 ms | 23 ms |
| D5 one clinic, one month | 47 ms | 7 ms | 207 ms | 134 ms |
| Storage of the four input tables | 10.4 GB | 10.9 GB | 2.7 GB (zstd) | 4.9 GB with the derived tables (default compression); catalog 35 tables, 456 kB |
| Memory | `work_mem` 4 MB per sort or hash | | builds 2.2 GB peak (0.9 GB at a 512 MB limit and 2 threads, same times); reads 0.4 GB | builds 2.6 GB peak; reads 0.6 GB |
| The copy it needs | none | none | 74 s for a full copy (invoices 16 s, visits 57 s) | 71 s first load; then changed rows |

Also measured:

- **DuckDB reading Postgres directly** (the `postgres` extension, no copy): D3 6.8 s, D5 5.1 s, D2 1.6 s. No faster than Postgres, and slower for D5, because it cannot use the index. A lake without a copy gains nothing.
- **A backfill of one month** of the partitioned table: delete and insert 17.3 s; build the month aside and swap the partition 7.0 s (for #513).
- **The rule in DuckDB.** DuckDB has no row policy. A rule kept as a session variable (`set variable groups = [...]`, read by `getvariable`) was undone by the tenant's own SQL: `set variable groups = [three clinics]` took a person from 250,000 rows to 750,000. It is decision 0003's `set_config` hole again. `set allowed_directories = ['s3://…/parquet/']`, `enable_external_access = false` and `lock_configuration = true` did keep a session to one prefix: `/etc/hostname`, another prefix of the bucket and turning access back on were each refused. Before that, `read_csv('/etc/hostname')`, `duckdb_secrets()` and `glob('s3://…/**')` were each allowed.
- **Extensions** are fetched from `extensions.duckdb.org` at `INSTALL` (96 MB for the three), and are native code.

## Decision

### 1. Decision 0003's objections, answered with the measurements

**Stale data.** A lake holds what was copied into it. A full copy of Fernhill at this size takes 74 s and must be redone or followed by changed rows; one changed day took 1.2 s into DuckLake. Someone has to write it: the control plane, after every write to an input, or a model run first copying its inputs. Either way a person who saves an invoice sees it in Postgres at once and in the lake later, and a dashboard reading the lake shows the older number. Incremental copies need a change mark per row (`updated_at`, and deletes are not seen at all), where decision 0014's marks are per table. **Holds.** It falls away only if the lake keeps nothing but derived tables, which a model run writes once: they are as fresh as the run, as in Postgres.

**A second copy.** Copying the inputs adds 2.7 GB of Parquet to 10.4 GB in Postgres here, and a second place to back up, export, clone, restore and purge. If instead the lake holds derived tables only, as their only copy, there is no second copy, but derived tables leave Postgres: the row API, the query views (decision 0003 §3), apps, the assistant's reads, export and import, clone and dedicated databases each gain a second path, which decision 0013 was written to avoid. **Holds for inputs; for derived tables it is traded for every reader learning a second store.**

**Row rules written twice.** DuckDB has no row policy, and a session variable is undone by the SQL it is meant to bound (measured). So the rule has to be in the query: the control plane parses the tenant's SQL with DuckDB's own grammar, walks it against an allowed list of DuckDB's functions (another list, a different dialect, from decision 0003 §2's), and wraps each table it names in its rule, compiled a second time from the same `rules:` to DuckDB SQL, with the groups and attributes as bound values. A rule through a reference (`clinic.code in groups`) needs the referenced table in the lake too. Locking a session to one prefix keeps it to its tenant's files, but inside that prefix any file reads every row. **Holds.** It shrinks, without vanishing, if lake tables are only `open` or `owner` and reads are only the platform's own fixed SQL (dashboards' generated queries), never a person's typed SQL.

### 2. The footprint

DuckDB is a library, not a service: no new container and no new port. DuckLake keeps its catalog in Postgres (35 small tables) and its files in the object store, so an instance would still need only containers, Postgres and S3 storage. But in plain words, an operator would gain:

- **Memory.** 0.4 to 2.6 GB per DuckDB query or build at this size, inside whichever process runs it. The control plane today holds no per-query working set larger than a result.
- **Offline.** The extensions must ship in the image (about 100 MB) and `INSTALL` must never reach the internet.
- **Backups that must agree.** The catalog is in `pg_dump`; the files are in the bucket. A dump taken after a compaction removed files, or a bucket copied before a run's files were written, does not open. Today's "close together" would become "the bucket after the dump, with snapshots kept long enough to cover the gap".
- **The object store's credentials** in whatever runs DuckDB, since DuckDB reads S3 itself, with listing and ranged reads that `ObjectStore` (`storage.ts:12-22`) does not have. Today one key serves the whole instance, so each tenant needs a prefix and, ideally, a key of its own.
- **Dedicated tenant databases** would hold their tenant's catalog; the files would sit under the tenant's prefix of the instance's bucket, or a bucket of the tenant's.

### 3. Who would run it

- **The control plane** could: DuckDB is not tenant code (decision 0001), and the SQL it runs would be checked as above. But a 2 GB build in the control plane's process takes memory from every tenant's requests, and a fault in a native extension takes the process down.
- **Workers** cannot today: they do not reach the object store (`volvel-worker-host:6-11`), and giving them the bucket's key gives them every tenant's files.
- So it would need a **runner of its own**: a process per instance, or per replica, that takes lake jobs from the queue, as model runs do (decision 0014), with a memory limit, one tenant's prefix and key per job, and the control plane checking `data:read` and compiling the rule before a job is sent. It is a new component, if not a new stateful service.

### 4. What not choosing it costs, and what reopens it

At 50,000,000 visits, a chain of 200 clinics over three years, Postgres only is enough: every derived-table read is under 200 ms, the slowest model run is under two minutes against a five-minute limit, and a year of raw visits is 2 to 7.5 s against a 15 s limit. Incremental runs (decision 0019) turn M1 and M2 into a day's window, and partitions (#513) halve the rest. What it costs is that a model over every row is 10 to 20 times slower than it could be, and an analyst's query over a raw fact table takes seconds, not tenths.

Reopen this record when any of these is seen on a real tenant:

- a fact table past about **100,000,000 rows** (a year of raw rows then reaches the 15 s query limit at today's rate);
- a model run **past two minutes**, routinely, after it is incremental and partitioned (the limit is five);
- a model that must write **more than 1,000,000 rows** a run (M2 wrote 952,972 here), so that `MODEL_ROWS_MOST` would have to rise;
- a dashboard that must read **raw facts** rather than a model, for many people at once;
- an operator asking for it.

## If the lake is chosen

So a later record starts from here, not from nothing:

- **DuckLake, embedded,** catalog in the tenant's Postgres (the instance's, or its dedicated database), files under the tenant's prefix.
- **Derived tables only,** as their only copy, written by model runs: no copy of inputs, so no staleness and no second copy. A model marked `store: lake` reads its inputs from Postgres through the `postgres` extension once per run, or from other lake models.
- **Lake tables' rules are `open` or `owner`,** or `rules` compiled into the platform's own generated SQL; a person's typed SQL does not reach the lake until a DuckDB walk and allowed list exist.
- **A lake runner** with its own queue, a memory limit, `allowed_directories` set to the tenant's prefix, `enable_external_access = false` and `lock_configuration = true` before the first tenant statement.
- **Snapshots and compaction** are 0.13's upkeep, as #413 says.

## Consequences

- The spec's "Postgres is the only required stateful service" stays true, and its footprint row can move from "Provisional" to "Locked" if the owner wishes.
- `ObjectStore` gains nothing in 0.11 for the lake.
- Large Fernhill-shaped pipelines lean on incremental runs and partitions. Their own measurements (decision 0019 and #513) are the ones to repeat at 100,000,000 rows when the signs above appear.
- Decision 0003's alternative row stays rejected, with its reasons now measured.

## Rejected

| Alternative | Why not |
| --- | --- |
| DuckDB over Parquet copies of Postgres tables (c) | Stale by the length of a copy (74 s here, or a change feed the platform lacks), a second copy to back up and export, and rules written twice |
| DuckLake as a copy of the inputs (d) | The same, with snapshots and compaction to keep as well. It is the faster of the two, not the safer |
| DuckLake for derived tables now | Every reader of a table (row API, query views, apps, export, clone) learns a second store, and the rule is compiled twice, to speed up builds that incremental runs and partitions already bring within limits |
| DuckDB reading Postgres directly | No copy, but no faster (D3 6.8 s against 4.1 to 7.5 s), and slower where an index serves (D5 5.1 s against 47 ms) |
| DuckDB in the control plane's process | 0.4 to 2.6 GB a query beside every tenant's requests; a native extension's fault ends the process |
| DuckDB on the tenant's worker | Workers do not reach the object store, and the bucket's key would reach every tenant's files |
| A rule as a DuckDB session variable | The tenant's own `set variable` undid it (250,000 rows to 750,000) |

## Open for the owner

1. **Postgres only, with the signs of section 4.** Recommended: yes. The alternative is a DuckLake for derived tables in 0.12 or 0.13, on the design of "If the lake is chosen".
2. **If later: derived tables only, as their only copy, or copies of inputs as well.** Recommended: derived tables only. It answers staleness and the second copy, at the price of a second store for every reader.
3. **If later: whether a person's typed SQL may read the lake.** Recommended: not until a DuckDB walk and allowed list exist; dashboards' generated SQL first.
4. **The footprint row of the spec** (`master-spec.md:701`, "Provisional"). Recommended: leave it provisional until this record is accepted, then lock it.
