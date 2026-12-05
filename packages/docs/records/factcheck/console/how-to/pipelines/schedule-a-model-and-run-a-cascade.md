# Fact-check record: console/how-to/pipelines/schedule-a-model-and-run-a-cascade

Code as of commit `6c27126c` (branch feat/410-pipelines-docs-fernhill-e2e), 2026-12-04. Paths: CO = `apps/console/src`, CP = `apps/control-plane/src`. Written by the page's writer; checked by a second agent on 2026-12-04. Run on `http://localhost:8410` as Devi Shah; see `packages/docs/records/runs/console/how-to/pipelines/schedule-a-model-and-run-a-cascade.md`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Pipelines inspector lists **Its models**; a model's name opens its editor in a dev workspace | CO/screens/Pipelines.tsx:243 (inspector footer), 170, 269; `content/console/reference/screens/build/pipelines.md` | second agent, 2026-12-04 | holds |
| **What starts it**: **Add a schedule**; **Schedule 1** with **How often** (**Hourly**, **Daily**, **Weekly**, **Custom**), days, **At** / **At minute**, **Time zone**, **As cron**, **NEXT RUNS**; a new schedule is `0 6 * * *`; **Remove schedule N** | CO/pipelines/ModelSettings.tsx:382-510 (`{ type: "schedule", cron: "0 6 * * *" }` at 501); seen in the run | second agent, 2026-12-04 | holds |
| **Hourly** gives `0 * * * *` and lists the next three times | seen in the run | second agent, 2026-12-04 | holds |
| **When a table it reads changes**, **Quiet for** (value 60 s, shown as 1 minute), **At most** (600 s, shown as 10 minutes) | CO/pipelines/ModelSettings.tsx:386-430 | second agent, 2026-12-04 | holds |
| The saved draft deploys; the review says "Its when it runs changes." | CP/kernel/data/model-review.ts:100; seen in the run | second agent, 2026-12-04 | holds |
| **Started by** on Pipelines reads "Schedule · every hour at :00" | seen in the run; `content/console/reference/screens/build/pipelines.md` | second agent, 2026-12-04 | holds |
| A schedule's or inputs run also runs what reads the model | CP/kernel/execution/triggers.ts:741-756; CP/kernel/pipelines.ts:752-757; instance: Clinics' hourly run of `revenue/daily_by_clinic` ran 2 models | second agent, 2026-12-04 | holds |
| Triggers in a dev workspace start paused; a scheduled model shows **Paused**; a run by hand still works | CO/kit/pipelines.tsx:165-168; instance `/models/status` | second agent, 2026-12-04 | holds |
| The drawer's **Run** buttons: **Run…**, **Run with what reads it…**, **Run from here to…**; the last two are disabled when no model reads it, with "No model reads it, so it runs alone." | CO/pipelines/PipelineGraph.tsx:1279-1306 | second agent, 2026-12-04 | holds |
| The graph is opened from a pipeline's name or **Open the graph**; the card's drawer has **READS** and **READ BY** | CO/screens/Pipelines.tsx; CO/pipelines/PipelineGraph.tsx:1223-1235 | second agent, 2026-12-04 | holds |
| The sheet "Run with what reads it": "This run and the models after it change N tables, N rows. ... are rebuilt from scratch." and **Run N models** | CO/pipelines/PipelineGraph.tsx:709, 842-880; CO/kit/pipelines.tsx:480-530 | second agent, 2026-12-04 | holds |
| "Started a run of N models." with **Open the run** | CO/pipelines/PipelineGraph.tsx:498-499 | second agent, 2026-12-04 | holds |
| Run to: "Run from <model> to the models you choose. What it reaches is highlighted; choose one or more of them." and **What this run changes** | CO/pipelines/PipelineGraph.tsx:759-770 | second agent, 2026-12-04 | holds |
| A run runs what is deployed; a model only a draft makes can be run once deployed | CO/pipelines/PipelineGraph.tsx:848, 1276 | second agent, 2026-12-04 | holds |
| Permission to run is `model_run:write` ("Starting a run of a model needs the model_run:write permission in this workspace."); to pause or resume `trigger:write` | CO/pipelines/PipelineGraph.tsx:93-96, 267-270 | second agent, 2026-12-04 | holds |
| Runs: **Kind** has **Models**; a run is one row with **Target**, **Trigger**, state; the panel shows **Asked for**, **Started**, **Finished**, **Started by**, **Version**, and "N models" each with its state and "N added, N changed, N removed" | CO/screens/Runs.tsx:895-905, 1241-1320 | second agent, 2026-12-04 | holds |
| **Asked for** reads "<model>, and every model that reads it" | CO/screens/Runs.tsx:1250-1254 | second agent, 2026-12-04 | holds |
| **Last cascade** says how long ago the run started | `content/console/reference/screens/build/pipelines.md`;  CO/pipelines/pipelineRows.ts; CO/screens/Pipelines.tsx:170 || second agent, 2026-12-04 | holds |
| The drawer says "Every model in this workspace is paused. It is resumed where it was paused."; **Resume**, **Resume the folder** | CO/pipelines/PipelineGraph.tsx:1379-1465 | second agent, 2026-12-04 | holds |
| A paused model in a run it was not named in is skipped: "It is paused, so it was not run. The models after it ran on the rows it had." | CP/kernel/pipelines.ts:228-236 | second agent, 2026-12-04 | holds |
| One run of a model at a time; 2 model runs at once in a workspace | CP/kernel/pipelines.ts:321-332; CP/config.ts:389 | second agent, 2026-12-04 | holds |
| "A run of the model is already waiting to start." | CP/kernel/pipelines.ts:245 | second agent, 2026-12-04 | holds |
| Blocked, Tests failing | CO/kit/pipelines.tsx:150-170 | second agent, 2026-12-04 | holds |
| **NEXT RUNS** lists the next three times, in the schedule's **Time zone**, which a new schedule takes from the workspace | CO/screens/ScheduleForm.tsx:58, 298-302, 486-505 | second agent, 2026-12-04 | corrected: the page said "the workspace's time zone"; the list is in the schedule's own zone |

## The run's page, the workspace setting and the assistant (551a5f90)

Lines are current at commit `551a5f90`, 2026-12-04. Paths are under the repository root.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Open the run** opens the run's page | apps/console/src/pipelines/PipelineGraph.tsx:508 | writer, from the code | holds |
| **Open full view** opens the page, which lists the models in run order and has **Graph** | apps/console/src/screens/Runs.tsx:1297; apps/console/src/pipelines/PipelineRunPage.tsx:168-196 | writer, in a browser | holds |
| A workspace runs the number of model runs set under **Model runs at once**, 1 to 10, 2 until set | apps/console/src/screens/Environments.tsx:373-385; apps/control-plane/src/routes/workspaces.ts:55-58,451-458 | writer, from the code | holds |
| "Queued: it starts when the workspace runs fewer models than it may at once." | apps/console/src/pipelines/PipelineRunPage.tsx:656-661 | writer, from the code | holds |
| The assistant runs a model alone, with what reads it, or to the models named; its card; recorded as started from the assistant; needs `model_run:write` | `.changeset/pipelines-409-runs.md`; `packages/docs/content/console/reference/assistant.md:189` | writer, from the code | holds |

## Second check of the 0.10.0 edits (becf9530)

Lines are current at commit `becf9530`, 2026-12-04. Paths are under the repository root. Checked against the code by an independent agent, from the code alone (no browser). A row marked corrected names the page's old words.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Open the run opens the run's page; the assistant starts a run recorded as from the assistant, by the person, and needs `model_run:write`; it shows a card unless in Auto with each model (or its folder) listed; a queued model run says the workspace limit, 2 until a tenant admin sets 1 to 10 | apps/console/src/pipelines/PipelineGraph.tsx:523; apps/control-plane/src/kernel/tools/run-models.ts:61-136; apps/control-plane/src/kernel/assistant/tools.ts:131-205; apps/control-plane/src/kernel/pipelines.ts:251-258 | second agent, from the code, 2026-12-04 | holds |
