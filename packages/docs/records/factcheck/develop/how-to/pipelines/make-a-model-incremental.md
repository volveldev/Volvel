# Fact-check record: develop/how-to/pipelines/make-a-model-incremental.md

Lines are current at commit `80398e30`. Written and checked by the writer, from the code and the run, on 2026-12-06. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `by` a timestamp, date or integer column the SELECT gives; the window from the highest value less `lookback` to the run's start | `packages/sql/src/models.ts:958-1022`; `packages/manifest/src/kinds.ts:1954-1975` | writer, 2026-12-06 | holds |
| Lookback forms: days or weeks for a date, also minutes and hours for a timestamp, a number for an integer; default 1 day | `packages/manifest/src/kinds.ts:1698-1714`; `packages/sql/src/models.ts:990-1022` | writer, 2026-12-06 | holds |
| `replace` rewrites the window, `merge` merges it, an incremental `append` is refused | `packages/manifest/src/kinds.ts:1957`; `.changeset/pipelines-522.md` | writer, 2026-12-06 | holds |
| `count(*)` gives bigint and `sum` numeric, kept as a number | the 0.10 reference's type table; run (the review's numeric note before the casts) | writer, 2026-12-06 | holds |
| The review's lines, and "No index serves its window…" | `apps/control-plane/src/kernel/data/model-review.ts:566,579`; run | writer, 2026-12-06 | holds |
| The two runs' lines; a date's window ends at tomorrow (UTC) | `packages/cli/src/model-run.ts:55-68`; run | writer, 2026-12-06 | holds |
| A full refresh reads every row and replaces the table, whatever the mode | `.changeset/pipelines-522.md`; run | writer, 2026-12-06 | holds |
| The run's page, `volvel run` and `GET …/pipeline-runs/{id}` show the window and the highest kept; the derived table's page shows the last window | `.changeset/pipelines-522.md`; `.changeset/pipelines-528.md` | writer, 2026-12-06 | holds |
| **Run a full refresh…** on the graph's Run menu | `.changeset/pipelines-528.md`; `apps/console/src/pipelines/PipelineGraph.tsx` | writer, 2026-12-06 | holds |
| The refusal for a `by` of another type | `packages/sql/src/models.ts:979-988` | writer, 2026-12-06 | holds |
| A full read past `MODEL_ROWS_MOST` fails and says to backfill | `packages/docs/content/develop/reference/pipelines/models-in-detail.md` (Incremental models); `apps/control-plane/src/kernel/data/model-run.ts` | writer, 2026-12-06 | holds |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Run a full refresh…** is on **Run ▾** of a model's panel on its pipeline's page, for a model that reads only new rows; it says "Reads every row and replaces its table whole" | `pipelines/ModelRun.tsx:33,50-51,88-92` | writer (#686), 2026-12-10 | holds |
