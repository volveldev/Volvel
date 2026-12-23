---
title: Sizing and scaling an instance
description: "How run slots, the memory floor and the connection budget decide what one machine runs, and what to add when it is not enough."
subjects: [workers, database, monitoring]
---

Every attempt of a script is a process of its own. How many run at once on a machine is a number you can read and change, and the database has a connection budget you can add up.

## Run slots and the memory floor

A machine that runs scripts, the control plane's in `process` mode or a worker host's, shares **run slots** between all its workers and tenants:

- The scripts running there never go past its slots.
- While other tenants are waiting, no tenant takes more than its share.
- Work past that waits in the queue. Nothing fails for it.

On top of the slots:

- No worker takes more work while the machine's free memory is below its **memory floor**.
- If free memory still falls under 5% of the machine's memory (at least 64 MB), the largest script is stopped and its run fails with "The script was stopped: the machine ran low on memory." Its retries apply.
- A script is held to its `memoryMb`: all the memory it holds, Buffers and native memory included, plus 64 MB for Node itself. Past that its run fails with "The script ran out of memory".
- Scripts run at a lower CPU priority than the control plane and the workers, so the console stays quick under heavy scripts.

| Setting | Default | Meaning |
| --- | --- | --- |
| `RUN_SLOTS` | One for each 160 MB past the first 512 MB of memory, at least 2 | Scripts running at once on this machine. |
| `RUN_MEMORY_FLOOR_MB` | A tenth of memory, at least 128 | Free memory below which no worker here takes more work. 0 turns the check off. |
| `MANAGED_WORKERS_MAX` | Twice the run slots | In `process` mode, managed workers alive at once. |

The worker host takes the same settings, as `--run-slots`, `--memory-floor` and `--max-workers`, or from the same variables.

Memory is the smaller of what `/proc/meminfo` reports and the container's own limit (cgroup v2, then v1), less what the container already holds. A container held to 1 GB on a 16 GB machine has 1 GB. Under that rule a 1 GB container gets 3 slots and a 2 GB one gets 9.

A standalone worker has no slots, no floor and no memory guard. It runs as many scripts at once as its `--concurrency` says (4 by default).

Plan on 2 GB for a machine that runs the control plane and scripts together, and give both that machine and the database a dedicated CPU for anything past a trial. A shared CPU serves a burst, not a load: it runs at full speed only until its burst credit is spent.

- A database on a shared CPU with 512 MB spends about all of its allowance when idle, and earns almost no burst back. In the load test of November 2026 the console's slowest twentieth of requests took over a second with four people using it.
- A control plane on two shared CPUs served 160 requests a second on its burst, then 22 to 27.

## How memory is shared between scripts

Slots say how many scripts may run. Memory says whether one more fits:

- Each tenant with work has one managed worker, which holds 65 to 105 MB while it waits. The control plane holds 400 to 800 MB. On 2 GB with twelve tenants at work, 450 to 700 MB is left for scripts.
- A script is started only where the memory it is planned at fits above the floor. The plan is a quarter over the most that script held in its last four runs, 48 MB at least. A script that has never run is planned at 160 MB.
- While a script runs, its worker says what it holds. What it holds already shows in the machine's free memory, so only the rest of its plan stays counted.
- The most each run held is kept with the run, so a restart does not forget it.

A script that takes far more than it ever did before, because of what it was given this time, can still take a machine below its floor. The largest script is then stopped, as above.

## What one machine did

Measured in November 2026 on one dedicated CPU and 2 GB for the control plane and its scripts, and the same for the database, with 24 tenants:

| Load | Result |
| --- | --- |
| People using the console | 72 at once, 150 requests a second, before the slowest twentieth took over a second |
| Reads of tables of 200,000 rows, sorted, filtered and totalled | 24 readers at once, 57 a second. The database's CPU is the limit |
| Scripts that return at once | About four a second: each run is a new process |
| A mix of short scripts and ones that sleep or hold 80 MB for five seconds, over twelve tenants | 139 runs a minute, six scripts at once |
| The console at 50 people and that mix of scripts together | The console kept its speed and the runs waited in the queue: one CPU does not do both |

These are one machine's figures, not a promise. The fixtures that put on the load are `examples/stress` in the repository, so the test can be run again.

## What more hardware buys

Measured on Fly on 28 November 2026 with one instance resized between runs, so that the data, the load and the machine sending it were the same at each size. The control plane ran scripts in `process` mode. The database was always the same size as the control plane, with 12 tenants and a table of 100,000 rows in each. The load came from a machine beside them.

| | 1 CPU, 2 GB | 2 CPUs, 4 GB | 4 CPUs, 8 GB |
| --- | --- | --- | --- |
| Reads and totals of the tables, a second | about 50 | about 115 | about 220 |
| Readers at once before the slowest twentieth took over a second | 8 | 56 | 160, and not yet over |
| Scripts that return at once, finished a second | 2.9 | about 6 | about 13 |
| A mix of short scripts and ones that sleep or hold 80 MB for five seconds | kept up at 2 a second; at 4 a second, 1.6 a second finished | kept up at 4 a second | kept up at 4 a second |

Each doubling a little more than doubled what the instance did, and no request failed at any size. Doubling only the control plane, or only the database, was not measured: reads of large tables are the database's work, and scripts are the control plane's.

The scripts that return at once finished at 2.9 a second here and about four a second in the earlier test: the earlier figure was over 24 tenants and different scripts, and is not this table's.

## The database's connection budget

Every tenant's table requests share one pool of connections per replica, on the instance's database and on each dedicated database. Each tenant has a share of it:

- A tenant's requests past its share wait their turn, so one tenant's slow searches leave the others room.
- After 5 seconds of waiting, a request is answered 503 with `Retry-After`, never 500. Nothing was done, so it is safe to try again. `@volvel/app` and scripts try again by themselves, twice.
- Every data request has a time limit. Past it, the statement is stopped and the request is answered 422 `too_slow`, which says to narrow the filter or add an index. Totals keep their own limit of 5 seconds.

| Setting | Default | Meaning |
| --- | --- | --- |
| `DATABASE_POOL_SIZE` | 10 | Connections for the instance's own work, per replica. |
| `DATA_POOL_SIZE` | 10 | Connections for every tenant's table requests, per replica. |
| `DATA_TENANT_CONNECTIONS` | A third of `DATA_POOL_SIZE`, at least 2 | Table requests one tenant may have open at once, per replica. |
| `DATA_STATEMENT_TIMEOUT_MS` | 15000 | How long one request for rows may take. |
| `SQL_STATEMENT_TIMEOUT_MS` | 15000 | How long one query written in SQL may run. |
| `MODEL_POOL_SIZE` | 2 | Connections for model runs, per database that holds tenants' tables and per replica. A whole number from 1 to 100. |
| `MODEL_STATEMENT_TIMEOUT_MS` | 300000 | How long one statement of a model's run may take, in milliseconds: from 1000 to 3600000. Past it the run fails and its table keeps the rows it had. |
| `MODEL_ROWS_MOST` | 1000000 | The most rows one model run may write: from 1 to 100000000. A run whose SELECT gives more fails, and its table keeps the rows it had. |
| `MODEL_TEMP_FILE_LIMIT_MB` | 1024 | The most disk one statement of a model's run may spill to Postgres's temporary files. Past it the run fails and its table keeps the rows it had. 0 for no limit. |
| `MODEL_RUNS_AT_ONCE` | 2 | Model runs one workspace runs at once, across every replica: from 1 to 64. A tenant admin may set **Model runs at once** (1 to 10) in the workspace's settings, which then holds for that workspace. |
| `MODEL_RUNS_PER_REPLICA` | 2 | Model runs one replica runs at once, whatever workspace they are of. Keep it at most `MODEL_POOL_SIZE`. From 1 to 64. |

Model runs have a pool of their own, so a run that takes minutes never holds a connection a page or a query needs. Its connections are opened only when a model runs.

A model whose SELECT sorts or joins more than fits in memory spills to temporary files on the database's disk. `MODEL_TEMP_FILE_LIMIT_MB` is set on each model connection as `temp_file_limit`. Postgres lets only a superuser set it, unless it was granted: on Postgres 15 and later, Volvel grants it to its data role when its owner role may (`grant set on parameter temp_file_limit`). Where it may not, the log says so once, and model runs are held only by the server's own `temp_file_limit`: set one there.

Each replica opens up to `DATABASE_POOL_SIZE + DATA_POOL_SIZE + MODEL_POOL_SIZE + 3` connections: 2 more for the queue and 1 to listen for changes to runs. While a replica clones workspaces, it opens 1 more. For each tenant that it exports, it opens 1 more, so at most `EXPORTS_AT_ONCE`. A dedicated database adds 5, 5 and `MODEL_POOL_SIZE` for each replica, and a data source adds 4. Keep the total across replicas under the database's `max_connections`.

`volvel_db_pool{pool,state}` shows each pool's total, idle and waiting connections. A `waiting` above 0 that does not go away means a pool too small or a database too slow.

## Replicas

Run more than one control plane when you need it. Every replica runs the background loop, counts its own requests and holds its own pools. What must agree between them is in the database: the queue, the rate limits, which replica does a retention pass, how many exports of one tenant are written. `EXPORTS_AT_ONCE` is for each replica.

When there are several replicas:

- change the master key in two steps. See [Rotate the master key](../../how-to/running/rotate-the-master-key);
- set `AUTH_SECRET` to the same value on all of them;
- add up each replica's counted metrics, as Prometheus does with `sum`.

### What two replicas did

Measured on Fly on 28 November 2026: two control planes of one dedicated CPU and 2 GB each, in `process` mode, sharing a database of the same size, with 12 tenants. For 15 minutes, 12 readers read and totalled tables of 20,000 rows, about 150 reads a second, while scripts were started at 2 a second: short ones, ones that sleep five seconds and ones that hold 80 MB for five seconds. One machine was killed outright, then each was restarted in turn.

| What happened | What it cost |
| --- | --- |
| One machine killed (`SIGKILL`) | Fly started it again within two seconds. 7 of 134,519 reads failed: 6 answered 502, and 1 had no answer for 30 seconds. 1 of 5,601 calls to start or follow a run answered 502. The 3 scripts running on that machine failed 49 seconds later, as not heard from. The queue was whole. |
| The same machine restarted | 5 reads answered 502. No run failed. |
| The other machine restarted | Nothing failed. |

Every one of the 1,811 runs ended: 1,808 succeeded, and the 3 above failed. The slowest twentieth of reads took 129 to 208 ms throughout, and the instance's own check answered every second but one.

What can be said, then: with two replicas, losing one costs a few requests and the scripts it was running, and a restart of each in turn, as a deploy does, costs a few requests and no run. A script that must survive its machine needs retries. The database is still one machine, and losing it is losing the instance, as with one replica.

## What to watch

Alert on a queue that keeps growing (`volvel_queue_oldest_seconds`) rather than on full slots: full slots are the limit doing its work. See [Monitor an instance](../../how-to/running/monitor-an-instance).

Related: [Settings](../../reference/settings), [Workers, users and what a script can reach](managed-workers-and-isolation).
