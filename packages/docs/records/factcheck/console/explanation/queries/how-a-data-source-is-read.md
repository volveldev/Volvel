# Fact-check record: console/explanation/queries/how-a-data-source-is-read

Checked by: writer, 2026-12-08 (#602).

Code as of commit `e9f99200` (branch `feat/602-fernhill-sources`). The page explains; each fact it states is the same as on a reference page checked here or before.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The instance's reads: health every 10 minutes, 4 connections, 15 seconds | `data-sources.md` "Network and time limits" (checked before) | writer, code | holds |
| A worker reads for a pipeline, given the password for that read; the pool's order | `data-sources.md` "Read by a worker"; ADR 0018 | writer, code | holds |
| Workers only: every read a task, up to 30 seconds' wait; no port opened | `data-sources.md` "A source reached by workers only"; ADR 0024 | writer, code | holds |
| Fernhill's `lab` read by the `riverside-clinic` worker | `examples/fernhill/setup/setup.mjs`, seed run on the walk instance | writer, run | holds |
| MySQL and SQL Server not written; nor a workers-only source | `kernel/data/dialect.ts:240`, `kernel/data/source-reach.ts:103` | writer, code | holds |
| One moment per kind; Volvel never sets snapshot isolation | ADR 0023 §5; `data-source-kinds-and-types` record | writer, code | holds |
| The incremental window | ADR 0019 §9, ADR 0023 §6 | writer, code | holds |
| Times without a zone, UTC unless named; Chicago and Los Angeles in Fernhill | `packages/manifest/src/source-zones.ts`; `examples/fernhill/platform/vetsupply/*.model.yaml`, `lab/results.model.yaml` | writer, code | holds |
| `EGRESS_ALLOW`, `WORKER_SOURCE_ALLOW`, a standalone worker reaches its network | `egress-and-offline.md`, `managed-workers-and-isolation.md` (checked before); `packages/worker/src/reach.ts:25` | writer, code | holds |
| Versions and findings | `data-source-schema-history` record | writer, code | holds |
