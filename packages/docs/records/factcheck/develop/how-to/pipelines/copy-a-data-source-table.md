# Fact-check record: develop/how-to/pipelines/copy-a-data-source-table.md

Lines are current at commit `80398e30` (branch `issue-532-pipelines-docs`). Written and checked by the writer, from the code and from the run (see the run log), on 2026-12-06. No second agent checked it: the owner asked that this build start no helpers. A reviewer of the pull request is the second reader.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| An extract names a data source by path and a table by its name in the bound schema; it has no `sql`; `columns` picks, and left out every column a table's column can hold is copied | `packages/manifest/src/kinds.ts:2177-2205`; `packages/sql/src/models.ts:697-701` | writer, 2026-12-06 | holds |
| `id`, `created_at`, `updated_at` must be renamed; the refusal's words | `packages/sql/src/extract.ts:130-135` | writer, 2026-12-06 | holds |
| Every other name (`mergeKey`, `incremental.by`, tests) is the derived table's | `packages/manifest/src/kinds.ts:2206` | writer, 2026-12-06 | holds |
| `zones` is keyed by the source's name; left out, a time without a zone is read as UTC; the review's two sentences | `packages/manifest/src/kinds.ts:2208-2215`; `packages/manifest/src/source-types.ts:161`; run | writer, 2026-12-06 | holds |
| An extract takes no `inputs` trigger: a data source does not say when its tables change | `packages/sql/src/models.ts:646-649` | writer, 2026-12-06 | holds |
| The build does not know the source's columns; the deploy has a worker read them | `apps/control-plane/src/kernel/data/source-descriptions.ts:1-10,231-240`; run (build passed without `rename`) | writer, 2026-12-06 | holds |
| The review's lines for a new incremental merge extract | `apps/control-plane/src/kernel/data/model-review.ts:579`; run | writer, 2026-12-06 | holds |
| The run's line: rows read of the source, the snapshot's moment, "Read every row: its table held no changed_at to start from", the window, "Highest kept" | `packages/cli/src/model-run.ts:55-80`; run | writer, 2026-12-06 | holds |
| `10:45` Pacific is `18:45Z` in the table | run (visit 200001) | writer, 2026-12-06 | holds |
| An incremental read does not see deletes; a full refresh reads every row and replaces the table | `.changeset/pipelines-521.md`; `packages/docs/content/develop/reference/pipelines/models-in-detail.md` (Extract runs); run (`3207 deleted`) | writer, 2026-12-06 | holds |
| `defineModel` takes `extract` with the file's fields | `.changeset/pipelines-520.md`; `packages/sdk/src/index.ts` (`defineModel`, `ModelBody`) | writer, 2026-12-06 | holds |
| A source not set up: a warning in a dev workspace, no table for the extract or what reads it, its runs fail in the same words, readers Blocked; production refuses the deploy or promotion (#574) | `apps/control-plane/src/kernel/execution/deploy.ts:180-190`; `apps/control-plane/src/kernel/data/source-descriptions.ts:219`; `apps/control-plane/src/kernel/data/extract-run.ts:70-75`; `apps/control-plane/src/extract-unset-source.test.ts` | builder, 2026-12-06 | holds |
| "No worker answered…"; the deploy waits 30 seconds; a deploy with an earlier answer goes on with it | `apps/control-plane/src/kernel/data/source-descriptions.ts:23`; `.changeset/pipelines-520.md` | writer, 2026-12-06 | holds |
| A run waits Queued for a worker, and fails after 10 minutes with "No worker took the read of old-records.visit in time." | `apps/control-plane/src/kernel/data/extract-run.ts:264`; `apps/control-plane/src/kernel/execution/tasks.ts` (`WAIT`) | writer, 2026-12-06 | holds |
| A worker host needs `WORKER_SOURCE_ALLOW` for a private address; a worker beside the instance uses `EGRESS_ALLOW` | `packages/worker/src/source.ts:39-50,240-262`; `.changeset/pipelines-519.md` | writer, 2026-12-06 | holds |
| A failed test keeps the rows; the `accepted_values` sentence; readers Blocked | `apps/control-plane/src/kernel/data/model-run.ts` (tests in the run's transaction); run | writer, 2026-12-06 | holds |
| Deploy needs `bundle:write` and `deployment:write`; run needs `model_run:write` | `packages/manifest/src/permissions.ts`; the 0.10 record of write-a-model-in-the-repository | writer, 2026-12-06 | holds |

## The console's section (after #564)

Checked by the writer on 2026-12-06, from the code merged from `main` and the walk. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| New model, **Written in**, **Extract from a data source**; **Data source**; **Read the tables**; the table list; the name starts as the table's; **Make the model**; the key starts as the table's own | `apps/console/src/screens/ModelEditor.tsx`; `apps/console/src/pipelines/model.ts` (`starterExtract`); `packages/docs/content/console/reference/screens/build/model-editor.md` (An extract); walk | writer, 2026-12-06 | holds |
| **Models that copy it** and **Make an extract** on a data source's page | `packages/docs/content/console/reference/screens/data/data-sources.md`; `.changeset/pipelines-527.md` | writer, 2026-12-06 | holds |
| `updated_at` starts as `changed_at`; **Time zone of** a column | `apps/console/src/pipelines/model.ts` (`platformRename`); `apps/console/src/pipelines/ExtractEditor.tsx:458,486`; walk | writer, 2026-12-06 | holds |
| **Each run reads**, **By**, **Looking back** 1 day by default; the sentence about rows deleted at the source | `apps/console/src/pipelines/ModelSettings.tsx`; `.changeset/pipelines-527.md` | writer, 2026-12-06 | holds |
| **Preview**: 20 rows, the source's own text, nothing written | `apps/console/src/pipelines/ExtractEditor.tsx:638-720`; walk | writer, 2026-12-06 | holds |
| The source's table is a card before the extract, with **Open the data source** | `.changeset/pipelines-527.md` | writer, 2026-12-06 | holds |
| `data_source:read` to read the tables and preview | `packages/docs/content/console/reference/screens/build/model-editor.md` (permissions) | writer, 2026-12-06 | holds |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A pipeline's page shows the source's table as a dashed card under **From**, with its source's name; the editor's tabs are **SQL** and **File** | `pipelines/PipelinePage.tsx:1331-1333,1453-1460`; `screens/ModelEditor.tsx:1092-1097` | writer (#686), 2026-12-10 | holds |
| `vetbase/` is a folder of the repository | `examples/fernhill/platform/vetbase/` | writer (#686), 2026-12-10 | holds |
