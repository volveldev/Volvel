# Fact-check record: develop/how-to/pipelines/describe-a-pipeline

## Claims

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `pipeline.yaml` is `schemaVersion: 1` with a `body` that holds `description` | `examples/fernhill/platform/revenue/pipeline.yaml`; `packages/manifest/src/kinds.ts:2298` | writer (#686), 2026-12-10 | holds; ran `volvel build` |
| The file's folder is the pipeline's path, and its one key is `description`, 500 characters at most | `packages/manifest/src/kinds.ts:2298`; `packages/cli/src/build.test.ts:681-702` | writer (#686), 2026-12-10 | holds; ran |
| `volvel build` lists the file as `pipeline   revenue` beside the models | ran; `packages/cli/src/build.test.ts:683-689` | writer (#686), 2026-12-10 | holds; ran |
| Deploy needs `bundle:write` and `deployment:write`; a deploy carries the file like a model; production gets it by promotion | `develop/how-to/pipelines/write-a-model-in-the-repository.md`; `apps/control-plane/src/pipeline-file.test.ts` | writer (#686), 2026-12-10 | holds |
| The Pipelines list and lineage show the sentence under the pipeline's name | `pipelines/Lineage.tsx:683-687`; walked | writer (#686), 2026-12-10 | holds; walked |
| The pipeline's page shows it under the title and on **Settings** as **Description**, "Writes pipeline.yaml · description" | `pipelines/PipelinePage.tsx:319-326,1682-1690,1753` | writer (#686), 2026-12-10 | holds; walked |
| A repository's pipeline is read only: "Read-only. The repository owns this pipeline; change it there, or take it over to change it here." | `kit/ReadOnlyBar.tsx:54`; walked | writer (#686), 2026-12-10 | holds; walked |
| Where a person may change it, "Say what this pipeline is for" and the change is a draft of the file | `pipelines/PipelinePage.tsx:274,323` | writer (#686), 2026-12-10 | holds |
| "vetbase has a pipeline.yaml and no models. Add a model, or remove the file."; models only in a folder inside it do not count | `packages/manifest/src/bundle-check.ts:652` | writer (#686), 2026-12-10 | holds; ran ("lab has a pipeline.yaml and no models…") |
| "platform/lab/pipeline.yaml: the path lab is already used by platform/lab.data_source.yaml." | `packages/manifest/src/files.ts:812,883` | writer (#686), 2026-12-10 | holds; ran |
| "revenue (pipeline): /body must NOT have additional properties (schedule)"; "…/body/description must NOT have more than 500 characters" | `packages/cli/src/build.test.ts:699-702` | writer (#686), 2026-12-10 | holds; ran |
| "platform/revenue.pipeline.yaml: a pipeline's file is platform/revenue/pipeline.yaml, in the folder of its models." | `packages/manifest/src/files.ts:55` | writer (#686), 2026-12-10 | holds; ran |
| "platform/pipeline.yaml: a pipeline.yaml is kept in the folder of its models, as <folder>/pipeline.yaml. The models at the top are in no pipeline." | `packages/manifest/src/files.ts:57-59` | writer (#686), 2026-12-10 | holds; ran |
| The console's **New pipeline** saves a draft of the file with no model, refused at deploy | `screens/Pipelines.tsx:788-870` | writer (#686), 2026-12-10 | holds |
| Fernhill's `lab` and `vetsupply` pipelines have no `pipeline.yaml`: data sources hold those paths | `examples/fernhill/platform/lab.data_source.yaml`; `examples/fernhill/platform/vetsupply.data_source.yaml`; `ls examples/fernhill/platform/*/pipeline.yaml` lists practice, revenue, supplies, vetbase | writer (#686), 2026-12-10 | holds |
