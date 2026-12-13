# Fact-check record: develop/how-to/folders/describe-a-folder

Moved from `develop/how-to/pipelines/describe-a-pipeline` (#768). The earlier record, for `pipeline.yaml`, is in this file's git history.

## Claims

Lines are current at `origin/main` `6962e2cf` plus the working tree of #768, 2026-12-13. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked against the code by the writer, and on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` from this branch, where the claim says walked or ran. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The file is `folder.yaml` in the folder it names; its resource path is `revenue/folder`; the fields are on the folder kind | `packages/manifest/src/kinds.ts:2296-2325`; `packages/manifest/src/files.ts:78-83` | writer (#768), 2026-12-13 | holds; ran `volvel build` |
| `title`, `description` (at most 500 characters), `icon` (lowercase letters, digits, `-`, `_`) and `order`; what `order` leaves out comes after it, by title; `order` does not change a run's order | `packages/manifest/src/kinds.ts:2302-2322`; decision 0031 §2, §7 | writer (#768), 2026-12-13 | holds |
| `volvel build` lists `folder     revenue/folder` after the models | ran in a scratch repository: Fernhill's five tables the models read, its two `revenue` models and the file | writer (#768), 2026-12-13 | holds; ran |
| Deploy needs `bundle:write` and `deployment:write`; the file travels as a model does; production gets it by promotion | `apps/control-plane/src/pipeline-file.test.ts`; decision 0031 §3 | writer (#768), 2026-12-13 | holds; the seed deployed Fernhill's 24 folder files to the sandbox and promoted them to Clinics |
| The Pipelines list shows the sentence under the pipeline's name | `screens/Pipelines.tsx`; walked | writer (#768), 2026-12-13 | holds; walked (8768, Clinics, 1440, 768 and 390) |
| The page shows it under the title; **Settings** › **Description** with "Writes folder.yaml · description" | `pipelines/PipelinePage.tsx:2127,2204` | writer (#768), 2026-12-13 | holds; walked |
| A repository's pipeline is read only: "Read-only. The repository owns this pipeline; change it there, or take it over to change it here." | `kit/ReadOnlyBar.tsx:54` | writer (#768), 2026-12-13 | holds |
| On the page of `revenue`, the sub-pipeline is a group called **Forecast**; the run's confirmation and the run's page group the models under **Revenue** and **Forecast** | walked on 8768: the page's graph and list, **Run** › **Run the pipeline** ("It runs 4 models… Revenue revenue … Forecast revenue/forecast 1 model …"), and the run's page | writer (#768), 2026-12-13 | holds; walked |
| The warning for a `pipeline.yaml`; `volvel upgrade --dry-run` says "1 pipeline.yaml file would be renamed to folder.yaml (nothing was changed)"; `volvel upgrade` says "Renamed 1 pipeline.yaml file to folder.yaml"; the body is kept; the warning is gone after | `packages/manifest/src/files.ts:150`; `packages/cli/src/upgrade.ts:168-169` | writer (#768), 2026-12-13 | holds; ran |
| "Say what this pipeline is for", saved as a draft of the file | `pipelines/PipelinePage.tsx:335,385` | writer (#768), 2026-12-13 | holds |
| Each refusal of "If it does not work", word for word | `packages/manifest/src/bundle-check.ts:655`; `packages/manifest/src/files.ts:83,141,146,154`; the schema's `additionalProperties`, `maxLength` and `pattern` in `packages/manifest/src/kinds.ts:2296-2325` | writer (#768), 2026-12-13 | holds; ran `volvel build` for each |
| **New pipeline** saves a draft of the file before the folder holds anything, refused at deploy | `screens/Pipelines.tsx` (New pipeline); `packages/manifest/src/bundle-check.ts:655` | writer (#768), 2026-12-13 | holds |
