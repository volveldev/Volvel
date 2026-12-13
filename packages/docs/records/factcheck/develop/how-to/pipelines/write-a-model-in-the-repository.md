# Fact-check record: develop/how-to/pipelines/write-a-model-in-the-repository.md

Lines are current at commit `6c27126c` (branch feat/410-pipelines-docs-fernhill-e2e, with the working tree of the docs lane). Paths are under `apps/control-plane/src` unless they start with `packages/`, `apps/console/` or `examples/`. Written by the writer, from the code and from a run (see the run log). Checked by a second agent on 2026-12-04, against the code: every claim below was read in its source.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A model is a file `<path>.model.yaml` with the SQL as a `sql:` block; its path is the derived table's path; a folder is a pipeline. | `packages/manifest/src/kinds.ts:1708-1722` (kind description, "Kept in a repository as `<path>.model.yaml`"); `packages/sql/src/models.ts:96,128` (folder is the pipeline) | second agent, 2026-12-04 | holds |
| The two files are Fernhill's: `examples/fernhill/platform/revenue/daily_by_clinic.model.yaml` and `clinic_summary.model.yaml` (the page's YAML is a copy). | `examples/fernhill/platform/revenue/` | second agent, 2026-12-04 | holds |
| `writeMode` default `replace`; `merge` adds a row whose key is new and changes the row that has it; `mergeKey` 1 to 5 columns. | `packages/manifest/src/kinds.ts:1724-1737` | second agent, 2026-12-04 | holds |
| `columns` are notes; columns and types are the SELECT's. | `packages/manifest/src/kinds.ts:1738-1761` | second agent, 2026-12-04 | holds |
| `rules` says who reads the rows (a clinic's group). | `packages/manifest/src/kinds.ts:1768-1772` | second agent, 2026-12-04 | holds |
| `triggers`: a schedule with cron and time zone; none means the model runs only when asked. | `packages/manifest/src/kinds.ts:1778-1836` | second agent, 2026-12-04 | holds |
| `freshness.withinSeconds`: Stale after two hours (7200) with no good run. | `packages/manifest/src/kinds.ts:1837-1851`; `apps/control-plane/src/kernel/pipelines.ts:804-856` | second agent, 2026-12-04 | holds |
| Tests hold the rows back when they fail. | `apps/control-plane/src/kernel/data/model-run.ts:620-720`; run (tests failed, exit 1) | second agent, 2026-12-04 | holds |
| `volvel build` lists the model (`model      revenue/daily_by_clinic`) and writes `.platform/bundle.json`. | run; `packages/cli/src/cli.ts` (build output) | second agent, 2026-12-04 | holds |
| The build refuses SQL that is not one SELECT, a table that is not there, a merge without a key, a column not named or named twice. | `packages/sql/src/models.ts:195-236,360-385,474-520` | second agent, 2026-12-04 | holds |
| A model file whose `sql` is not a literal block (`sql: |`) fails the build with `Write the SQL as a block…`. | `packages/manifest/src/files.ts:164-190,709-713` | second agent, 2026-12-04 | corrected: the page said to write a block so a problem is reported on its line, as if optional; it now says the build refuses another form |
| The refusal text for `invoice` with `Did you mean "invoices"?` at `10:12`. | `packages/sql/src/models.ts:233,303-312`; run | second agent, 2026-12-04 | holds |
| The CLI carries Postgres's own parser, so it can check the SQL. | `.changeset/pipelines-398.md`; `packages/cli/` (libpg-query wasm beside the CLI) | second agent, 2026-12-04 | holds |
| A circle of models is refused in each file with the sentence quoted. | `packages/sql/src/models.ts:273-279`; run | second agent, 2026-12-04 | holds |
| A model reads another model's table by its path, in double quotes. | `packages/manifest/src/kinds.ts:1717-1723`; `packages/sql/src/models.ts:233` | second agent, 2026-12-04 | holds |
| `clinic_summary` has no `writeMode` (replace) and no `triggers`; it runs after `daily_by_clinic` when that is run with what reads it. | `examples/fernhill/platform/revenue/clinic_summary.model.yaml`; `apps/control-plane/src/kernel/pipelines.ts:79-122`; run | second agent, 2026-12-04 | holds |
| `deploy --preview` prints the review: "(new)", "A new derived table: it replaces all its rows at each run, and is empty until its first run.", the `numeric` note, "Read by model …", "Nothing reads it.", and ends `Nothing was changed. Run it again without --preview to deploy.` | `.changeset/pipelines-407.md`; `packages/cli/src/cli.ts:657-690`; run | second agent, 2026-12-04 | holds |
| Deploy prints `Deployed version N to <workspace> (dev)` and makes the two derived tables, empty. | run | second agent, 2026-12-04 | holds |
| A deploy from a repository without a model's file is refused until `--allow-delete <path>`; the model is removed and its table retired with rows kept (`Table revenue/clinic_summary retired. Its rows are kept.`). | `packages/cli/src/cli.ts:463-505,540`; `apps/control-plane/src/kernel/data/plan.ts:417`; run | second agent, 2026-12-04 | holds |
| `volvel run revenue/daily_by_clinic --downstream --tenant --workspace` prints the pipeline run line, one line for each model with rows inserted, updated and deleted, and `Succeeded.` | `packages/cli/src/model-run.ts:42-51,93-125`; run | second agent, 2026-12-04 | holds |
| The second model waits for the first. | `apps/control-plane/src/kernel/pipelines.ts:266-380` | second agent, 2026-12-04 | holds |
| Reading: **Data** › **Tables**, tables marked **Derived**, rows read only. | `apps/console/src/nav.ts:148`; `apps/console/src/kit/pipelines.tsx` (`DerivedTag`) | second agent, 2026-12-04 | holds |
| A write to a derived table's rows through the API is 409 `derived_table`: "Built by revenue/clinic_summary. Change the model, not the rows." | `apps/control-plane/src/kernel/data/rows.ts:52-58`; run (curl POST to `rows/revenue/clinic_summary`) | second agent, 2026-12-04 | holds |
| A merge run again with nothing changed writes `0 inserted, 0 updated, 0 deleted`; a changed invoice gives `1 updated`; a new day gives `1 inserted`. | `apps/control-plane/src/kernel/data/model-run.ts:335-343`; run | second agent, 2026-12-04 | holds |
| A model deployed from the repository is **In the repository**, read only in the console until **Take it over**; a deploy of the repository is then refused until `volvel pull` or `--force`. | `apps/console/src/kit/ownership.ts:29-37`; `apps/console/src/screens/ModelEditor.tsx:451-458`; `.changeset/pipelines-485.md` | second agent, 2026-12-04 | holds |
| `defineModel` takes `path` and the fields of the body; the example builds, and a `deploy --preview` of the code version against the file's deploy shows the body unchanged (only the ownership note). | `packages/sdk/src/index.ts:695-715`; run | second agent, 2026-12-04 | holds |
| A model in code is kept as **Code**, read only in the console. | `apps/console/src/screens/ModelEditor.tsx` (`fromCode`); `.changeset/pipelines-403.md` ("A model kept in the repository's code is shown read-only") | second agent, 2026-12-04 | holds |
| Permissions: `bundle:write`, `deployment:write` to deploy; `model_run:write` to run. Workspace admin holds all three; Developer holds `bundle:write` and `model_run:write`; Deployer holds `deployment:write`. | `packages/manifest/src/permissions.ts:419-428`; `apps/console/src/builtinRoles.ts:8-95`; `packages/db/migrations/0009_execution_roles.sql:1-14`; `0123_pipeline_run.sql:131-142` | second agent, 2026-12-04 | corrected: the page said a workspace admin and a developer hold all three; Developer has no `deployment:write`. The page now says who holds which |
| `There is no deployed model "…" in <workspace>. Deploy it first, or check its path.` | `packages/cli/src/model-run.ts:103-107`; run | second agent, 2026-12-04 | holds |
| A model whose output type cannot be a column is refused with the cast to write. | `apps/control-plane/src/kernel/data/derived.ts:68-77` | second agent, 2026-12-04 | holds |
| The page's two YAML files are the files in `examples/fernhill/platform/revenue/`, line for line; Fernhill has `invoices` (`clinic` reference, `total` integer, `status` enum unpaid/paid/void, `issued_on` date) and `clinics` (`code`). | `examples/fernhill/platform/revenue/*.model.yaml`; `invoices.table.yaml`; `clinics.table.yaml` | second agent, 2026-12-04 | holds |
| The console labels **Data** › **Tables**, **Derived**, **Take it over**, **In the repository**. | `apps/console/src/nav.ts:149`; `kit/pipelines.tsx:204`; `screens/ModelEditor.tsx:458`; `kit/ownership.ts:15` | second agent, 2026-12-04 | holds |
| The circle message, word for word (a 2-cycle gives `"A" reads "B", which reads "A"`). | `packages/sql/src/models.ts:273-279` | second agent, 2026-12-04 | holds |
| `defineModel` exists and takes `path` and the body's fields. | `packages/sdk/src/index.ts:702-715` | second agent, 2026-12-04 | holds |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The file `platform/revenue/daily_by_clinic.model.yaml` on the page is the example's file as it is now: `display: clinic`, two schedules, `freshness`, the rules, four tests and the SQL test `paid_not_over_billed` | `examples/fernhill/platform/revenue/daily_by_clinic.model.yaml` | writer (#686), 2026-12-10 | holds; the block was copied from the file and compared |
| `volvel build` on a repository with the two models builds them | ran, in a scratch repository | writer (#686), 2026-12-10 | holds; ran |


## #768: folders and Fernhill's sub-pipeline

Lines are current at `origin/main` `6962e2cf` plus the working tree of #768, 2026-12-13. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked against the code by the writer, and on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` from this branch, where the claim says walked or ran. A second agent has not yet checked this section. Rows above that say `pipeline.yaml` are replaced by these.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A folder that holds models is a pipeline; a `folder.yaml` beside them gives a title and a sentence | `packages/manifest/src/kinds.ts:2302` | writer (#768), 2026-12-13 | holds |
