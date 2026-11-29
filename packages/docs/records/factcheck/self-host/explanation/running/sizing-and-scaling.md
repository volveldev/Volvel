# Fact-check: self-host/explanation/running/sizing-and-scaling.md

Written at commit `14f7d5b9`. Lines are those of that commit. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Slots = max(2, floor((MB - 512) / 160)); floor = max(128, 10%); critical = max(64, 5%). | `packages/worker/src/machine.ts:132-150` | writer, 2026-11-23 | holds |
| Memory is the smaller of meminfo and the cgroup limit less what the container holds. | `packages/worker/src/machine.ts:51-81` | writer, 2026-11-23 | holds |
| A script is held to `memoryMb` plus 64 MB. | `packages/worker/src/machine.ts:129` (`NODE_OVERHEAD_MB`) | writer, 2026-11-23 | holds |
| A standalone worker has no slots, floor or guard; `--concurrency` 4. | `packages/worker/src/bin.ts`; inventory HOST-24 | writer, 2026-11-23 | holds |
| Connections per replica: `DATABASE_POOL_SIZE + DATA_POOL_SIZE + 3`; dedicated adds 5 and 5, data source 4. | `docs/self-hosting.md` "Sizing: the database"; `packages/db/src/database.ts` | writer, 2026-11-23 | carried from the old guide; not re-derived |
| A request waits up to 5 s for a connection, then 503 with `Retry-After`. | `packages/db/src/database.ts:12` (`CONNECTION_WAIT_MS`) | writer, 2026-11-23 | holds for the 5 s; `Retry-After` carried from the old guide |
| 422 `too_slow` past the statement timeout; totals 5 s. | `apps/control-plane/src/kernel/data/rows.ts:776` | writer, 2026-11-23 | holds for the 5 s totals |
| Defaults: pool 10, 10, `DATA_TENANT_CONNECTIONS` a third (at least 2), timeouts 15000. | generated settings reference (Database) | writer, 2026-11-23 | holds |
| 1 GB container gets 3 slots, 2 GB gets 9. | `packages/worker/src/machine.test.ts` "a container held to 1 GB"; (2048-512)/160 = 9 | writer, 2026-11-23 | holds |

## Second check (2026-11-23)

Every claim read against the code and matched; commands and messages were also run in the drill (see the run log).

## Two replicas, run on Fly (issue #33, 2026-11-28)

Run, not read. Image from `main` at the merge of #99; app `volvel-proof33` with `--ha=true` (two machines, performance-1x 2 GB, `MANAGED_WORKERS` process), Fly Postgres app performance-1x 2 GB, region lax; `examples/stress` setup with `--tenants 12 --fill 20000`. Load from a machine on a home connection: `scripts/load/run.mjs table-read --fixed 12 --seconds 900 --stage-seconds 10` and `run-start --rate 2 --seconds 900` with the mix quick ×2, sleep 5 s, hold-memory 80 MB 5 s, item. `readyz` asked every second. Events: kill (`fly machine kill`) at 180 s, `fly machine restart` of it at 480 s, of the other at 630 s. Every app, database and bucket destroyed after.

| Claim | Source | Verdict |
| --- | --- | --- |
| Restarted within two seconds | `fly machine status` every 2 s: `started` at the first sample after the kill | holds |
| 7 of 134,519 reads failed at the kill (6 × 502, 1 status 0 after 30 s) | table-read result, stage at the kill and the next | holds |
| 1 of 5,601 run calls answered 502 | run-start result | holds |
| 3 scripts failed 49 s after the kill, "its worker stopped responding" | each tenant's `GET /runs?status=failed`, started 2 s before to 2 s after the kill | holds |
| 5 reads answered 502 at the restart of the killed machine; none at the other's | table-read stages | holds |
| 1,811 runs, 1,808 succeeded | each tenant's runs, counted | holds |
| p95 of reads 129 to 208 ms | the 90 stages' p95 | holds |
| `readyz` failed once (502), in the second of the kill | probe log | holds |

## Three sizes, run on Fly (issue #34, 2026-11-28)

Run, not read. Image from `main` at `bb69325d`; app `volvel-proof34` and Fly Postgres app `volvel-proof34-db`, both resized together with `fly machine update --vm-size performance-Nx --vm-memory` between runs; region lax; `examples/stress` with 12 tenants, `load/records` filled to 100,000 rows each. Load from a performance-2x machine in the same region running `scripts/load/run.mjs`: `table-read` ramp from 8 readers by 8 every 45 s to 160, p95 limit 1000 ms; `run-start` with `load/quick` at 4, 8, 16 and 32 a second for 60 s each; the mix (quick ×2, sleep 5 s, hold-memory 80 MB 5 s, item) at 2 and 4 a second for 120 s. Between script tests every tenant's queue was drained, and "finished a second" is runs started over the time from the start to the last ending. A first 1x pass ran two copies of the script at once and was thrown away; the 1x script tests were run again after the queues were drained. Every app, database and bucket destroyed after.

| Claim | Run | Verdict |
| --- | --- | --- |
| Reads a second: 47–54, 106–116, 207–231 | the table-read stages at each size | holds |
| Readers before p95 over 1000 ms: 8 (p95 1219 at 16), 56 (1033 at 64), 160 (991) | knee of each ramp | holds |
| Quick scripts finished a second: 2.9 (426 in 146 s, 765 in 275 s, 1,476 in 510 s), ~6 (851 in 133 s, 1,535 in 268 s), ~13 (1,717 in 134 s) | runs started and drain times | holds |
| Mix: 1x 239 in 126 s at 2/s, 424 in 262 s at 4/s; 2x and 4x drained within 5 s at 4/s | the same | holds |
| No request failed | `errorShare` 0 in every result | holds |
