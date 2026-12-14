# Fact-check record: console/explanation/pipelines/how-pipelines-work

Code as of commit `6c27126c` (branch feat/410-pipelines-docs-fernhill-e2e), 2026-12-04. Paths: CP = `apps/control-plane/src`, CO = `apps/console/src`, MK = `packages/manifest/src/kinds.ts`. Written by the page's writer; checked by a second agent on 2026-12-04. The examples are Fernhill's `examples/fernhill/platform/revenue/*.model.yaml`. The scheduled-cascade claim was also seen on the instance `http://localhost:8410` on 2026-12-04: the hourly run of `revenue/daily_by_clinic` in Clinics (pipeline run `01a242a4-6a39-72c5-b6ca-81c98861b2c4`) has `trigger: schedule`, `downstream: true` and two succeeded model runs.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A model is one SELECT with write mode, column notes, `rules`, triggers, freshness and tests; kept as `<path>.model.yaml` with `sql: \|` | MK:1700-1720, 1724-1860 | second agent, 2026-12-04 | holds |
| A derived table is at the model's path; its columns are the SELECT's, and Postgres describes the types at deploy | MK:1693-1700; `.changeset/pipelines-399.md` | second agent, 2026-12-04 | holds |
| A write to a derived table is refused with `409 derived_table`, "Built by <model>. Change the model, not the rows." | CP/kernel/data/rows.ts:52-57 | second agent, 2026-12-04 | holds |
| A pipeline is a folder of models; the top of the workspace is **Top level** | CO/pipelines/pipelineRows.ts:91-92, 188-192 | second agent, 2026-12-04 | holds |
| An input is a table a model reads (a table or another model's table); a model runs after the models it reads | CP/kernel/pipelines.ts:12-18, 294-312 | second agent, 2026-12-04 | holds |
| Fernhill's `revenue` pipeline: `daily_by_clinic` merges on day and clinic, hourly, America/Los_Angeles, freshness 7200 s, three tests; `clinic_summary` replaces (the default) and reads the first | `examples/fernhill/platform/revenue/daily_by_clinic.model.yaml`, `clinic_summary.model.yaml` | second agent, 2026-12-04 | holds |
| A model is kept In the repository or In the console, where it was last deployed from; a draft deployed keeps it in the console | CO/kit/ownership.ts:11-30; CP/kernel/execution/deploy.ts:585-598; CP/model-kept.test.ts:123-170 | second agent, 2026-12-04 | holds |
| After a take-over, a repository deploy is refused until `volvel pull` or `--force` | CO/kit/ownership.ts:36-37; CP/kernel/execution/deploy.ts:486-490; CP/model-kept.test.ts:150-163 | second agent, 2026-12-04 | holds |
| A production workspace shows models read only; models are promoted | CO/screens/ModelEditor.tsx:473-476 | second agent, 2026-12-04 | holds |
| `replace`, `append` and `merge` do what the table says; default `replace`; a merge changes a row only where a value changed and keeps its ID; the key is 1 to 5 columns | MK:1724-1735; `.changeset/pipelines-400.md` | second agent, 2026-12-04 | holds |
| Console labels **Replace all rows**, **Add rows**, **Merge on a key** | CO/pipelines/ModelSettings.tsx:58-60 | second agent, 2026-12-04 | holds |
| A merge whose key the SELECT repeats writes nothing, and says which key and how many rows | CP/kernel/data/model-run.ts:588-607 | second agent, 2026-12-04 | holds |
| The write is one transaction, so readers see the old rows until the run is done | CP/kernel/data/model-run.ts:16-18, 418-421 | second agent, 2026-12-04 | holds |
| A run that changed the table sends one `platform/table-changed` event | CP/kernel/data/model-run.ts:18, 206 | second agent, 2026-12-04 | holds |
| Tests are `not_null`, `unique`, `accepted_values`, `references`, worded **Never empty**, **Unique**, **One of a list**, **Found in another table** | MK:1681; CO/pipelines/ModelSettings.tsx:63-68 | second agent, 2026-12-04 | holds |
| Tests run in the run's transaction, on the rows the run wrote; `unique` on the whole table | CP/kernel/data/model-run.ts:508-520, 626-630 | second agent, 2026-12-04 | holds |
| A failing test keeps nothing; the run ends `tests_failed`, shown **Tests failing**, with a few rows kept for each test | CP/kernel/data/model-run.ts:515-523; CO/kit/pipelines.tsx:60-70, 160-161; CO/pipelines/DerivedTable.tsx:380-420 | second agent, 2026-12-04 | holds |
| Freshness `withinSeconds`, least 60; a model whose last good run is older is stale and the failure alert is sent once until a run succeeds; it starts no run | MK:1837-1850; CP/kernel/pipelines.ts:801-853 | second agent, 2026-12-04 | holds |
| A model is Stale when an input changed after its last run read it | CO/kit/pipelines.tsx:98-110 | second agent, 2026-12-04 | holds |
| Triggers: schedule (cron, time zone), inputs (`quietSeconds` 60, `longestWaitSeconds` 600), manual | MK:1681-1685, 1800-1835; CP/kernel/pipelines.ts:736-737 | second agent, 2026-12-04 | holds |
| A burst of writes starts one run; every way of writing counts (row API, scripts, page actions, apps, import, clone) | `.changeset/pipelines-401.md` and the table-change-mark changeset; ADR 0014 section 5 | second agent, 2026-12-04 | holds |
| A schedule's run also runs what reads the model | CP/kernel/execution/triggers.ts:741-756; seen on the instance, see above | second agent, 2026-12-04 | holds |
| An inputs-changed run also runs what reads the model | CP/kernel/pipelines.ts:752-757 | second agent, 2026-12-04 | holds |
| A run by a person runs one model unless `downstream` or `to` is asked; both together are refused | CP/kernel/pipelines.ts:75-110 | second agent, 2026-12-04 | holds |
| Graph buttons **Run…**, **Run with what reads it…**, **Run from here to…**; each shows the tables the run would change first | CO/pipelines/PipelineGraph.tsx:1287-1301, 700-760, 842-880 | second agent, 2026-12-04 | holds |
| A model whose input failed, failed its tests or was canceled is Blocked and keeps its rows; the others go on; the run is failed if any model did not succeed | CP/kernel/pipelines.ts:39, 286-300; ADR 0014 section 2 | second agent, 2026-12-04 | holds |
| A paused model or folder is skipped in a run a schedule or an inputs change starts, and in a person's run that did not name it; the models after it run on the rows it had; a person's run that names it runs it | CP/kernel/pipelines.ts:168-176, 171-173 (`automatic \|\| !start.models.includes(path)`), 228-236 | second agent, 2026-12-04 | corrected: the page said "a run that did not name it", which left out that an automatic run holds a paused model even when it is the model asked for |
| A dev workspace starts with triggers paused; its scheduled models show **Paused** | CO/kit/pipelines.tsx:130-141, 165-168; instance: `/models/status` in sandbox says `paused: true, pausedBy: "workspace"` | second agent, 2026-12-04 | holds |
| One run of a model at a time; a second waits behind the first; an automatic start that finds a run waiting does not make another | CP/kernel/pipelines.ts:144-157, 321-332 | second agent, 2026-12-04 | holds |
| A model reads every row of its inputs; its table has its own `rules` and `data:read` | CP/kernel/data/model-run.ts:418-421; MK:1750-1760 | second agent, 2026-12-04 | holds |
| The deploy review warns when a derived table's row rules are looser than an input's (open over non-open; rules over an owner's rows; differing rules) | CP/kernel/data/model-review.ts:140-175 | second agent, 2026-12-04 | superseded by #505 (below): differing rules are a note, not a warning |
| Preview reads as you do, so hidden rows are left out of it | CO/pipelines/ModelPreview.tsx:150-165 | second agent, 2026-12-04 | holds |
| Limits: 5 min a statement (`MODEL_STATEMENT_TIMEOUT_MS`, at most 1 h), 1,000,000 rows (`MODEL_ROWS_MOST`), 2 model runs at once (`MODEL_RUNS_AT_ONCE`) | CP/config.ts:386-389; CP/kernel/data/model-run.ts:496, 545 | second agent, 2026-12-04 | holds |
| SQL at most 20,000 characters; at most 50 tests | MK:1688, 1854 | second agent, 2026-12-04 | holds |
| A run over the time or the rows fails, says which limit, and leaves the table as it was | CP/kernel/data/model-run.ts:494-498, 541-547 | second agent, 2026-12-04 | holds |
| The first three limits are operators' settings, described on the sizing page | `packages/docs/content/self-host/explanation/running/sizing-and-scaling.md` | second agent, 2026-12-04 | holds |
| `defineModel` writes the same SELECT model in TypeScript; a model that runs code is not in this release; a model reads its own workspace's tables | `packages/sdk/src/index.ts:698-713`; ADR 0014 "Consequences"; MK:1693-1700 | second agent, 2026-12-04 | holds |
| Each group of a run's plan counts its own models and its sub-pipelines apart ("3 models and 1 sub-pipeline"), so the groups add up to the run | `apps/console/src/pipelines/subPipelines.ts` (`heldWords`, `runGroupWords`); `subPipelines.test.ts` "what a group holds (#817)" | writer, 2026-12-13 (#817) | holds |

## Second check

- Preview reads as the caller does: `apps/control-plane/src/routes/models.ts:183-190` (the route's description says "with the caller's row rules") and `:230-247` (`scopeFor` the principal, `runQuery` with `mayRead`). Holds.
- "Every way of writing a table counts": the change mark is set by a statement trigger on every workspace table (ADR 0014 section 5), and `apps/control-plane/src/change-marks.test.ts:229-330` covers the row API, a write the platform makes, a promotion and a clone. Scripts, page actions, apps and import write through those same statements. Holds.

## Model runs at once and who may run models (551a5f90)

Lines are current at commit `551a5f90`, 2026-12-04. Paths are under the repository root.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Model runs at once: set per workspace from 1 to 10, until then the instance's `MODEL_RUNS_AT_ONCE` (2) | apps/control-plane/src/routes/workspaces.ts:55-58,99,451-458; apps/console/src/screens/Environments.tsx:373-385 | writer, from the code | holds |
| A person can start a run from the graph, `volvel run`, the API, or the assistant; each needs `model_run:write` | apps/control-plane/src/routes/pipelines.ts:270-283; `packages/docs/content/console/reference/assistant.md:189,428` | writer, from the code | holds |
| In Auto the assistant runs without a card only listed models or folders; a run of several only when all are listed | `.changeset/pipelines-497.md`; `packages/docs/content/console/reference/assistant.md:178,189` | writer, from the code | holds |
| A run that ended can be run again from its page: as asked, only what did not succeed, or from one model | apps/console/src/pipelines/PipelineRunPage.tsx:356-389,714-725 | writer, in a browser | holds |

## Second check of the 0.10.0 edits (becf9530)

Lines are current at commit `becf9530`, 2026-12-04. Paths are under the repository root. Checked against the code by an independent agent, from the code alone (no browser). A row marked corrected names the page's old words.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The limits table (statement time, rows, runs at once with the tenant admin's number) and the list of ways a person starts a run, including the assistant's Auto rule | apps/control-plane/src/config.ts:386-389; apps/control-plane/src/kernel/assistant/tools.ts:131-205 | second agent, from the code, 2026-12-04 | holds |

## When the rules warning fires (#505)

Lines are current on the branch of #505, 2026-12-05. Paths are under the repository root. Written by the change's writer from the code and its tests.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Check before deploying** warns when the model's table shows every row (open, or a rule for everyone) and an input's does not, or when it has rules and an input keeps each person to their own rows | apps/control-plane/src/kernel/data/model-review.ts:151-187; apps/control-plane/src/model-review.test.ts ("looser") | writer, from the code | holds |
| An input that lets everyone read hides nothing, and a model whose rules are each one of an input's is as strict: neither is warned of or noted | apps/control-plane/src/kernel/data/model-review.ts:151-153, 172, 188-192; apps/control-plane/src/model-review.test.ts ("stricter", "equal") | writer, from the code | holds |
| Rules that differ otherwise are noted under **Rules to check**, not warned of: the review cannot tell which is stricter | apps/control-plane/src/kernel/data/model-review.ts:193-195; apps/console/src/pipelines/ModelReview.tsx:100-140; apps/control-plane/src/model-review.test.ts ("undecidable") | writer, from the code | holds |
| `revenue/daily_by_clinic` reads `invoices`, whose rules go through `clinic.code` and also let a client read their own, so it is noted; its file says why its rules differ; `clinics` lets everyone read | examples/fernhill/platform/revenue/daily_by_clinic.model.yaml; examples/fernhill/platform/invoices.table.yaml; examples/fernhill/platform/clinics.table.yaml | writer, from the code | holds |

## The 0.11.0 edits of #532 (80398e30)

Lines are current at commit `80398e30`, 2026-12-06. Written and checked by the writer. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A model's rows come from a SELECT, code on the tenant's worker, or a data source's table read by a worker; Volvel writes them in one transaction with the write mode and tests; a worker never writes a table | `packages/manifest/src/kinds.ts:1792`; `docs/adr/` (0016, 0017, 0018) | writer, 2026-12-06 | holds |
| A data source is read only by an extract | `packages/sql/src/models.ts:617-660` | writer, 2026-12-06 | holds |
| Fernhill's `supplies/vetsupply_orders`, `supplies/order_lines`, `vetbase/visits`, `practice/clinic_hours` | `examples/fernhill/platform/` | writer, 2026-12-06 | holds |
| A window read, a backfill in slices, partitions rewritten whole | `.changeset/pipelines-522.md`, `-524.md`, `-525.md` | writer, 2026-12-06 | holds |
| Every derived table is in the workspace's Postgres; no second store | `docs/adr/0022-the-lake-postgres-only-for-now.md` | writer, 2026-12-06 | holds |
| "What is not there": custom SQL tests are not there; only an extract reads a data source | `packages/manifest/src/kinds.ts` (tests); `packages/sql/src/models.ts` | writer, 2026-12-06 | holds |
| Removed: "a model that runs code is not in this release" and "a model does not read a data source", which 0.11 made false (POLISH-009) | — | writer, 2026-12-06 | corrected |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A pipeline is the models directly in one folder (`platform/revenue/`), with an optional `pipeline.yaml`; the screens call the models at the top **Not in a pipeline** | `packages/manifest/src/kinds.ts:2298`; `pipelines/Lineage.tsx:594`; `pipelines/NewModel.tsx:342,999` | writer (#686), 2026-12-10 | holds |
| The console words the tests **Not empty**, **Unique**, **One of**, **Points to**, and a test of your own **SQL**; the kinds are `not_null`, `unique`, `accepted_values`, `references`, `sql` | `pipelines/testWords.tsx:12-17`; `packages/manifest/src/kinds.ts` (model `tests`) | writer (#686), 2026-12-10 | holds |
| `daily_by_clinic` runs at the top of every hour and at 06:30 on weekdays, both in America/Los_Angeles | `examples/fernhill/platform/revenue/daily_by_clinic.model.yaml` (`triggers`) | writer (#686), 2026-12-10 | holds; walked ("Every hour at :00 and weekdays at 06:30, Pacific") |
| A tenant admin lists models and pipelines the assistant may run in Auto | `screens/AssistantSettings.tsx:86,108,786` | writer (#686), 2026-12-10 | holds |
| A paused pipeline skips its models in a run a schedule starts | `apps/control-plane/src/routes/pipelines.ts` (`pipelinePauses`); `pipelines/PipelinePage.tsx:1717-1730` | writer (#686), 2026-12-10 | holds |


## #768: folders and Fernhill's sub-pipeline

Lines are current at `origin/main` `6962e2cf` plus the working tree of #768, 2026-12-13. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked against the code by the writer, and on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` from this branch, where the claim says walked or ran. A second agent has not yet checked this section. Rows above that say `pipeline.yaml` are replaced by these.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A pipeline is a folder that holds models (`platform/revenue/`); its optional `folder.yaml` gives a title and a sentence; the screens list it by its path; models at the top are **Not in a pipeline** | `pipelines/pipelineRows.ts`; `packages/manifest/src/kinds.ts:2302` | writer (#768), 2026-12-13 | holds; walked (the Pipelines list on 8768) |
| Fernhill's `revenue` has three models of its own and the sub-pipeline `revenue/forecast` | `examples/fernhill/platform/revenue/` | writer (#768), 2026-12-13 | holds; walked (the page says Models 4, with the group Forecast) |
| Fernhill's `revenue/forecast/next_month` reads `revenue/daily_by_clinic`, and `revenue/outlook` reads `revenue/forecast/next_month` and `revenue/clinic_summary`; a run of `revenue` runs the daily figures first, then the summary and the forecast side by side, then the outlook | `examples/fernhill/platform/revenue/forecast/next_month.model.yaml`; `examples/fernhill/platform/revenue/outlook.model.yaml`; `packages/cli/src/examples.test.ts` | writer (#768), 2026-12-13 | holds; ran (model runs: daily_by_clinic 08.575-08.605, clinic_summary 10.571, next_month 10.573, outlook 14.574) |
