# Fact-check record: develop/how-to/pipelines/partition-a-models-table.md

Lines are current at commit `80398e30`. Written and checked by the writer, from the code and the run, on 2026-12-06. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `partition` needs `incremental` by a date or timestamp and `replace` or `merge`; history, code models and extracts are not partitioned | `packages/manifest/src/kinds.ts:1976-1980`; `packages/sql/src/models.ts:520-535` | writer, 2026-12-06 | holds |
| Grains `day`, `week` (Monday to Sunday), `month`, at midnight UTC | `packages/manifest/src/kinds.ts:1716-1721` | writer, 2026-12-06 | holds |
| The review's lines when partitioning is turned on | `apps/control-plane/src/kernel/data/model-review.ts:355-360`; run | writer, 2026-12-06 | holds |
| The window starts at the start of the partition that holds its lower bound | `.changeset/pipelines-525.md`; run (27 June to 1 June) | writer, 2026-12-06 | holds |
| `GET …/models/{path}/partitions`, the states, rows, the run; `built_no_record` before a run writes them | `.changeset/pipelines-525.md`; `apps/control-plane/src/routes/pipelines.ts` (partitions); run | writer, 2026-12-06 | holds |
| `keep` forms; the review's lines and its warning; deleted rows counted; backfill before refused; taking it out deletes nothing more | `packages/manifest/src/kinds.ts:1723-1736,1981-1986`; `apps/control-plane/src/kernel/data/model-review.ts:375,380`; run | writer, 2026-12-06 | holds |
| No partition is marked stale; turning `partition` on, off or to another grain changes no row | `.changeset/pipelines-525.md`; `apps/control-plane/src/kernel/data/model-review.ts:359` | writer, 2026-12-06 | holds |
| "Only a SQL model is partitioned for now" | `packages/sql/src/models.ts:531` | writer, 2026-12-06 | holds |
| A partition past `MODEL_ROWS_MOST`: "Partition the model by week or day, so that each run writes fewer rows." | `packages/docs/content/develop/reference/pipelines/models-in-detail.md` (Partitions); `apps/control-plane/src/kernel/data/model-run.ts` | writer, 2026-12-06 | holds |
| The API key works as `Authorization: Bearer` | `packages/cli/src/cli.ts:126`; run | writer, 2026-12-06 | holds |
