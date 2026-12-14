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
| A closed sub-pipeline group says "Sub-pipeline · 2 models and 1 sub-pipeline": its own models and its own sub-pipelines, apart | `pipelines/subPipelines.ts` (`pageGroupWords`); `pipelines/PipelinePage.tsx` (`GroupCard`, the list's group row) | writer, 2026-12-13 (#817) | holds |

## Edits for #686 (renamed from pipeline-graph)

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section. This record was `pipeline-graph.md`; the page moved to `pipeline-page` and has `moved_from: console/reference/screens/build/pipeline-graph`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The screenshot is `console/pipeline-page` | `packages/docs/content/console/reference/screens/build/pipeline-page.md` | writer (#686), 2026-12-10 | holds when the shots land |
| A repository-owned pipeline says "Read-only. The repository owns this pipeline; change it there, or take it over to change it here." with **Take over…**; taking it over takes the `pipeline.yaml` alone | `kit/ReadOnlyBar.tsx:54`; `pipelines/PipelinePage.tsx:372,1703` | writer (#686), 2026-12-10 | holds; walked (revenue) |
| The heading's button is **Model** (with a plus), shown when the window is as wide as the rail (1,280 px); narrower, **Add a model** is in **⋯** | `pipelines/PipelinePage.tsx:143,689,722-728` | writer (#686), 2026-12-10 | holds |
| **⋯**: **Pause this pipeline** or **Resume this pipeline** only once a model is deployed; **Rename…** and **Remove…** when writable | `pipelines/PipelinePage.tsx:686-722` | writer (#686), 2026-12-10 | holds |
| **Rename…**: **New name**, "Its models move with it, each table to the new name, as a draft you deploy.", **Rename in a draft**; **Remove…**: "Remove *path*?", **Remove in a draft**, **Keep it** | `pipelines/PipelinePage.tsx:1847-1880,1948-1962` | writer (#686), 2026-12-10 | holds |
| The pipeline's **Backfill…** says "Rewrites the days you pick, in UTC, then what reads them" and is offered when every model reads only new rows with one partition | `pipelines/PipelinePage.tsx:597-605,744-748` | writer (#686), 2026-12-10 | holds |
| A model's **Backfill…** says "Rewrites the days you pick, in UTC", for a model that reads only new rows | `pipelines/PipelinePage.tsx:1616-1625` | writer (#686), 2026-12-10 | holds |
| Run ▾ choices: **Run the pipeline**, **Run this model**, **Run what it reads, then it**, **Run it and what reads it**, **Run a full refresh…** (a model reading only new rows) | `pipelines/ModelRun.tsx:29-35,88-92` | writer (#686), 2026-12-10 | holds |
| **Settings**: **Description** with "Writes pipeline.yaml · description", **Lives in** with Take over…, **Pause**; the paused-workspace sentence | `pipelines/PipelinePage.tsx:1682-1730,1745-1753` | writer (#686), 2026-12-10 | holds; walked |
| The model panel's ⋯ has **Open its table** and **Pause this model** or **Resume this model** | `pipelines/PipelinePage.tsx:1580-1600` | writer (#686), 2026-12-10 | holds |
| Lineage is its own page, linked from **Open pipeline** | `packages/docs/content/console/reference/screens/build/lineage.md` | writer (#686), 2026-12-10 | holds |
| Runs tab: "Each run of this pipeline's models: a run is one request to run one model or several. Kept 30 days." | walked, `/pipelines/p/revenue?tab=runs` | writer (#686), 2026-12-10 | holds; walked |

### #768 part two, 2026-12-13, writer

Lines are current at `origin/main` `19dcc7e0b`. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` where the result says ran or walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The heading: the title from `folder.yaml` (or the path), the path in mono, **Pipeline**, **Draft** | `pipelines/PipelinePage.tsx:266,376-385` | writer (#768), 2026-12-13 | holds; the picture `console/pipeline-page` |
| The description's toast | `pipelines/PipelinePage.tsx:343` | writer (#768), 2026-12-13 | holds |
| **Model** at 768 px and wider, **Add a model** in **⋯** narrower | `pipelines/PipelinePage.tsx:161,783-837`; `kit/layout.tsx:40` | writer (#768), 2026-12-13 | holds |
| **⋯**: Pause or Resume, **Rename…** and **Move…** (also for a repository's pipeline), **Delete…** (only the console's) | `pipelines/PipelinePage.tsx:418-420,794-829` | writer (#768), 2026-12-13 | holds |
| **Rename…** and **Move…** open `MoveFolder`; the page opens at the new path | `pipelines/PipelinePage.tsx:612-621` | writer (#768), 2026-12-13 | holds |
| **Delete…**'s title and words, **Delete** and **Cancel** | `pipelines/pipelinePage.ts:280-296`; `pipelines/PipelinePage.tsx:2318-2335` | writer (#768), 2026-12-13 | holds |
| Settings: "Writes folder.yaml · description"; the take-over words | `pipelines/PipelinePage.tsx:450,2154` | writer (#768), 2026-12-13 | holds |
| The picture `console/pipeline-page` re-taken: the heading "Revenue" | `packages/docs/shots/pipelines.mjs` | writer (#768), 2026-12-13 | holds; taken and looked at, light and dark |
