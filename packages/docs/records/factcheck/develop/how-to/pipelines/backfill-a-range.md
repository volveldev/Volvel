# Fact-check record: develop/how-to/pipelines/backfill-a-range.md

Lines are current at commit `80398e30`. Written and checked by the writer, from the code and the run, on 2026-12-06. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Only an incremental model by a timestamp or a date is backfilled; the refusal's words | `apps/control-plane/src/kernel/pipelines.ts:164`; run | writer, 2026-12-06 | holds |
| `--from`/`--until`, both included; `--until` because `--to` names models | `packages/cli/src/model-run.ts:175-190,338-370` | writer, 2026-12-06 | holds |
| Slices at midnight UTC, a day each unless `week` (Monday to Sunday) or `month`; each a run of its own with no lookback, oldest first | `.changeset/pipelines-524.md`; `packages/docs/content/develop/reference/pipelines/models-in-detail.md` (Incremental models) | writer, 2026-12-06 | holds |
| A partitioned model goes a partition at a time, the range widened; another slice refused with the quoted words | `apps/control-plane/src/kernel/pipelines.ts:105-112`; run | writer, 2026-12-06 | holds |
| `--downstream`: an incremental reader runs the same slices on its own column; others run once after the last | `.changeset/pipelines-524.md`; run | writer, 2026-12-06 | holds |
| The output lines | `packages/cli/src/model-run.ts:229,329`; run | writer, 2026-12-06 | holds |
| API: `range: { from, to }` with `slice` on `POST …/models/run`; `model_run:write` | `apps/control-plane/src/routes/pipelines.ts`; `.changeset/pipelines-524.md` | writer, 2026-12-06 | holds |
| One row in Runs: "Backfill, 1 March to 31 May 2023, by month"; the page names each run by its slice | `apps/console/src/pipelines/runs.ts:141-164`; `apps/console/src/screens/Runs.tsx:827-828` | writer, 2026-12-06 | holds |
| A failed slice stops those after it; retry with `only: "failed"` runs only those | `.changeset/pipelines-524.md`; `apps/control-plane/src/routes/pipelines.ts` (retry) | writer, 2026-12-06 | holds |
| `--until` missing, `--full-refresh` with `--from`: the quoted words | `packages/cli/src/model-run.ts:356,369`; run | writer, 2026-12-06 | holds |
| `BACKFILL_SLICES_MOST`, 366 by default | `.changeset/pipelines-524.md`; `apps/control-plane/src/config.ts` | writer, 2026-12-06 | holds |
| A backfill before what `keep` keeps is refused | `.changeset/pipelines-525.md` | writer, 2026-12-06 | holds |

## The console and `--check` (#530, merged as #566)

Checked by the writer on 2026-12-06, from the code merged from `main` and a run. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Backfill…** on the graph's Run section, in the model editor and on the derived table's page, only for a model that reads only new rows; a range of Partitions cells opens it | `apps/console/src/pipelines/PipelineGraph.tsx:1488`; `apps/console/src/pipelines/ModelBackfill.tsx:103-118`; `apps/console/src/screens/ModelEditor.tsx:49`; `apps/console/src/screens/Data.tsx:84`; `packages/docs/content/console/reference/screens/data/derived-table.md` | writer, 2026-12-06 | holds |
| **From**, **To, included**, **Last 7 days**, **Last month**, **Slice**, **With what reads it**, the partitioned note, the limit, **Backfill N slices** | `apps/console/src/pipelines/Backfill.tsx:326-450`; the picture | writer, 2026-12-06 | holds |
| The run page's panel, **Show the slices**, the **Slices** view | `apps/console/src/pipelines/BackfillProgress.tsx:47`; `apps/console/src/pipelines/PipelineRunPage.tsx:121-235` | writer, 2026-12-06 | holds |
| Started from a tablet's width up; followed at every width | `packages/docs/content/console/reference/screens/operate/pipeline-run.md` (A backfill's progress) | writer, 2026-12-06 | holds |
| `--check` output; `check: true` on the API | `.changeset/pipelines-530.md`; run | writer, 2026-12-06 | holds |

## The grid (#685)

Checked by the writer on 2026-12-10, from the code and a walk on a Fernhill instance. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Backfill…** on the table's page, in the model editor and the pipeline's **Run** menu; every width, full-screen on a phone | `apps/console/src/pipelines/ModelBackfill.tsx`; `apps/console/src/pipelines/Backfill.tsx` (`SideSheet width={480}`); walk at 390 px | writer, 2026-12-10 | holds |
| Months by year, weeks by month, days as a calendar with **Previous** and **Next**; has rows, no rows, last backfill ringed | `apps/console/src/pipelines/backfillPicks.ts` (`monthRows`, `weekRows`, `dayRows`); `Backfill.tsx` (`PickGrid`, `Legend`) | writer, 2026-12-10 | holds |
| Click, drag, Shift-click; arrows, Space, Shift with an arrow; the quick picks | `Backfill.tsx` (`PickGrid`); `backfillPicks.ts` (`quickPick`); walk | writer, 2026-12-10 | holds |
| UTC, nothing widened; a model not stored by a grain cut by **Each run reads** | `backfillPicks.ts` (`slicesOf`); `apps/control-plane/src/kernel/backfill.ts` (`slicesOf`) | writer, 2026-12-10 | holds |
| **What it will do**: one numbered line per run, about how many rows, then each model that reads it; picks apart are backfills of their own | `Backfill.tsx` (`PlanBox`, `startBackfill`) | writer, 2026-12-10 | holds |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Backfill…** is in the model editor's header, on a pipeline's page (**Run ▾**, for a model or the pipeline) and on the derived table's page | `pipelines/ModelBackfill.tsx:94-106`; `pipelines/PipelinePage.tsx:744-748,1616-1625`; `pipelines/PartitionGrid.tsx:694` | writer (#686), 2026-12-10 | holds |
| By month the grid is a row of months per year; by week a year of weeks with **Previous** and **Next**; by day a calendar month with **Previous** and **Next** | `pipelines/Backfill.tsx:436-480` | writer (#686), 2026-12-10 | holds; walked (months) |
| The console guide is `console/how-to/pipelines/backfill-months` | written by the other writer of #686 | writer (#686), 2026-12-10 | link target to check when that page exists |
