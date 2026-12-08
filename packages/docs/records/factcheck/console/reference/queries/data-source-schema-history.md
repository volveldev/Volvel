# Fact-check record: console/reference/queries/data-source-schema-history

Checked by: writer, 2026-12-08 (#602).

Code as of commit `e9f99200` (branch `feat/602-fernhill-sources`). `SV` = `packages/manifest/src/source-versions.ts`, `KV` = `apps/control-plane/src/kernel/data/source-versions.ts`, `cfg` = `apps/control-plane/src/config.ts`. Decision 0026 is the design, accepted as written on 2026-12-07.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| When tables are read; a table no extract copies only when asked | ADR 0026 §3 and the owner's decision | writer, code | holds |
| Every 6 hours, `SOURCE_SCHEMA_READ_HOURS` 1 to 168 | cfg:397 | writer, code | holds |
| A version per change; what it holds; gone and back | ADR 0026 §1; SV:336-342 | writer, code | holds |
| 400 days and at least 20 kept | KV:723 | writer, code | holds |
| A run reads the version its deploy built from | ADR 0026 §2 | writer, code | holds |
| The change words, as quoted | SV:336-365 | writer, code | holds |
| The finding's words: headline, consequence, action | SV:440-490 | writer, code | holds |
| A broken model's editor line | SV:495 (`modelBrokenWords`) | writer, code | holds |
| The graph and editors show the finding | `apps/console/src/pipelines/PipelineGraph.tsx`, `ExtractEditor.tsx`, `screens/ModelEditor.tsx`; `e2e/pipelines-sources.spec.ts` (graph's list view and `[data-finding="breaks"]`) | writer, code | holds |
| The source's page shows the findings | `apps/console/src/pipelines/SourcePage.tsx:143` (#637); `e2e/pipelines-sources.spec.ts` and `e2e/source-page.spec.ts`, passed on the walk instance | writer, run | holds |
| A finding closes when deployed, changed back, removed, unbound, replaced | KV:338 | writer, code | holds |
| `volvel sources` and `GET …/data-source-schemas/<path>` | `packages/cli/src/sources.ts`; `apps/control-plane/src/routes/source-schemas.ts:205` | writer, code | holds |
| The assistant explains a finding | `e2e/assistant.spec.ts` "#601: a change in Riverside's lab…", passed on the walk instance | writer, run | holds |
