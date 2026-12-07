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

## The console's partitions (#529, merged as #567)

Checked by the writer on 2026-12-06, from the code merged from `main` and the walk instance of #532. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Partitions** (By day, By week, Monday to Sunday, By month), **Keep only recent partitions**, **Keep the last**; offered only when they apply, saying why | `apps/console/src/pipelines/ModelSettings.tsx:1100-1230`; `.changeset/pipelines-529.md` | writer, 2026-12-06 | holds |
| The **Partitions** tab, `?view=partitions`, `&through=`, **Newer**, **Older**, **All**, **Only failed**, `&only=failed`, `&cell=` | `apps/console/src/screens/Data.tsx:2096-2167`; `apps/console/src/pipelines/DerivedPartitions.tsx:49-124`; `apps/console/src/pipelines/PartitionGrid.tsx:152-153` | writer, 2026-12-06 | holds |
| "Cut by month on day…"; "No partition built in these days"; "Inputs changed since its last run" | `apps/console/src/pipelines/DerivedPartitions.tsx:124,151`; `apps/console/src/pipelines/PartitionGrid.tsx:83-93` | writer, 2026-12-06 | holds |
| The states of the legend; a cell named model, partition, state | `apps/console/src/kit/pipelines.tsx` (`partitionState`); `apps/console/src/pipelines/PartitionGrid.tsx:562`; walk (the picture) | writer, 2026-12-06 | holds |
| Keyboard: arrows, Home, End, Enter, Space, Escape, Shift for a range | `.changeset/pipelines-529.md`; `apps/console/src/pipelines/PartitionGrid.tsx` | writer, 2026-12-06 | holds |
| **Open its last run**, **Run it…**, **Run it and what reads it…**, **Run these N partitions…**, preview first, from 768 px; a list below | `apps/console/src/pipelines/PartitionGrid.tsx:698-717,748-788` | writer, 2026-12-06 | holds |
| The **Slices** tab of a backfill's run page, "The slices of this backfill, by model" | `apps/console/src/pipelines/PipelineRunPage.tsx:121-235` | writer, 2026-12-06 | holds |
| March and April 2023 Succeeded on the tab after a backfill | `e2e/pipelines-ingestion.spec.ts` (passed on the walk instance) | writer, 2026-12-06 | holds |
