# Fact-check record: console/reference/screens/build/pipeline-graph

Rewritten for #676, when a pipeline's page replaced the pipeline graph at the same address, 2026-12-10, branch feat/676-pipeline-page. Paths are under `apps/console/src`. PP = `pipelines/PipelinePage.tsx`, MR = `pipelines/ModelRun.tsx`, RW = `pipelines/runWords.ts`, MC = `pipelines/ModelCard.tsx`. Written by the page's writer against the code of this branch and a walk of a Fernhill seed's Sandbox at `http://localhost:8676`, as Maya Brooks, at 1440, 768 and 390 px; a run of vetbase was started on the walk.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Address `pipelines/p/{pipeline}`; `?tab=`, `?model=`, `?view=`, `?find=` in the address | `screens/Tenant.tsx:776`; PP:143-149 | writer, 2026-12-10 | holds |
| Opened from the list's name and Open, lineage's lanes, chips and cards, the editor's title, a source's count of readers | `pipelines/pipelineRows.ts:172-175`; `screens/Pipelines.tsx`; `pipelines/Lineage.tsx`; `pipelines/SourcePage.tsx` (`graphAt`) | writer, 2026-12-10 | holds |
| Old `pipelines/graph?…` addresses open the new place | `pipelines/pipelineRows.ts:196-204` | writer, 2026-12-10 | holds |
| Heading: name, Pipeline, Draft mark, description edited in place, the facts as the list says them, the read-only bar | PP:296-345, PP:598 (`Facts`) | writer, 2026-12-10 | holds |
| + Model, Run ▾ (Run the pipeline, Backfill…), ⋯ (Pause or Resume this pipeline, Rename…, Remove…) | PP:644 (`HeaderActions`) | writer, 2026-12-10 | holds |
| Rename moves each model and the file in one batch and opens the new name; refused while a draft removes a model | PP:1787 (`RenamePipeline`) | writer, 2026-12-10, and the walk | holds |
| Remove: the impact first, a batch of deletions, the list opens; a pipeline only a draft had is gone at once | PP:1885 (`RemovePipeline`) | writer, 2026-12-10, and the walk | holds |
| Graph: From, Models in run order, Used by; dashed outside cards; "Nothing reads it yet…"; arrow keys between cards; zoom in, out, fit, actual size | PP:918 (`Columns`), PP:949, PP:1058 (`ColumnsRow`), PP:1135 | writer, 2026-12-10, and the walk | holds |
| A card shows what it does, a source not set up, a finding, status, rows, tests, what starts it | MC | writer, 2026-12-10 | holds |
| List columns Model, Status, Rows, Tests, Runs, Reads; "No model matches" | PP:1288 (`ModelList`) | writer, 2026-12-10 | holds |
| Panel: description, notices (#574, #597), status, How it works, Lineage, Columns, footer Open model, Run ▾, ⋯ | PP:1401 (`ModelPanel`), PP:1544 (`PanelFooter`) | writer, 2026-12-10, and the walk | holds |
| Run ▾ checks each choice when it opens and says what it will do; a refused choice is disabled; a run going is said and opened | MR:108-190; RW | writer, 2026-12-10, and the walk | holds |
| Runs tab: the Runs list kept to the pipeline's models; "This pipeline has not run yet" | `screens/Runs.tsx` (`pipeline` prop) | writer, 2026-12-10 | holds |
| Settings: Description, Lives in, Pause with who paused it and when, and the workspace's pause said | PP:1638 (`SettingsTab`); `apps/control-plane/src/routes/pipelines.ts` (`pipelinePauses`) | writer, 2026-12-10, and the walk | holds |
| States: Loading the pipeline, the error, runs not read, No pipeline, Add its first model | PP:380-410, PP:797, PP:815 | writer, 2026-12-10 | holds |
| Statuses follow the stream and are read every 10 s while it is down | PP:168 | writer, 2026-12-10 | holds |
| The picture `console/pipeline-graph` is the revenue pipeline's page | `packages/docs/shots/pipelines.mjs` | writer, 2026-12-10 | holds |
