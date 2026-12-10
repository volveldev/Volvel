# Fact-check record: console/reference/screens/operate/runs.md

Lines are current at commit `5ebf1c80` (branch phase-31-write-the-docs). Paths are under the repository root. Written by the writer; "Checked by" is for the second agent.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Windows: Last hour, Last 24 hours (default), Last 7 days, Between…, Everything kept. | apps/console/src/screens/Runs.tsx:103-109,169 | writer, run on the instance 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as run |
| Status chips and their labels; a later run counts under Waiting for a time. | apps/console/src/screens/Runs.tsx:124-133; apps/control-plane/src/kernel/execution/state.ts runState | writer, run on the instance 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as run |
| Search placeholder, 300 ms, 200 characters, what it finds. | apps/console/src/screens/Runs.tsx:765-771; apps/console/src/kit/addressBox.ts; apps/control-plane/src/routes/operations.ts activity route | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Between… : From and To fields, From defaults to 24 h ago, empty To is until now, backwards window notice 'The end is before the start.' | apps/console/src/screens/Runs.tsx:237-242,791-830,834 | writer, run on the instance 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as run |
| Cancel N queued: shown only with All/Queued chip, not Flows, queued>0, run:write; its text and notice. | apps/console/src/screens/Runs.tsx:407-435,870-877 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Cancel by age…: shown when a run is in progress and run:write or flow_run:write; dialog texts; 10,000 per request; script runs narrowed by search/tags/target, not window. | apps/console/src/screens/Runs.tsx:373,878-882,903-915; apps/console/src/screens/CancelOlder.tsx:23-155; apps/control-plane/src/kernel/execution/bulk-cancel.ts:10 | writer, run on the instance 2026-11-23 (dialog opened); second agent, 2026-11-23 (see the second check below) | holds as run |
| Columns, order and what each shows; Attempt only when attempt>1; unfinished duration shows a dash. | apps/console/src/screens/Runs.tsx:642-740 | writer, run on the instance 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as run |
| Row menu items and when each shows. | apps/console/src/screens/Runs.tsx:553-640 | writer, run on the instance 2026-11-23 (Open, Run again…, Only runs of…, Copy; Cancel); second agent, 2026-11-23 (see the second check below) | holds as run |
| Checked-row bar: N selected, Cancel, Run again, Clear; texts of both questions. | apps/console/src/screens/Runs.tsx:484-543; apps/console/src/kit/DataTable.tsx:425-440 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| API takes at most 100 per kind; console sends slices of 100. | apps/control-plane/src/routes/batch.ts:19,34; apps/console/src/kit/BatchResult.tsx | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Batch failure dialog: 'N done, M not done.', request ID, Retry the M not done. | apps/console/src/kit/BatchResult.tsx:132,168 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Header text 'Scripts and flows that ran here…', Kept N days, Updated HH:MM, asked again every 5 s. | apps/console/src/screens/Runs.tsx:749-761 | writer, run on the instance 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as run |
| Page size 100, Load more, 'N new runs' button, 5 s poll without the stream. | apps/console/src/screens/Runs.tsx:243,333-342,986-1003,1057-1065 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Inspector tabs Logs / Input and output / Details, fields of the Details tab. | apps/console/src/screens/Runs.tsx:1242-1375 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Flow run inspector fields. | apps/console/src/screens/Runs.tsx:1073-1105 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Unknown ID: 'No run has this ID.'; step of a flow run notice. | apps/console/src/screens/Runs.tsx:942-974 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Keys. | apps/console/src/kit/DataTable.tsx:283-359; apps/console/src/kit/keys.ts:41 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Address keys status, kind, when, from, to, q, tag, target, sort, dir, cols, run; ?status=cancelled still works. | apps/console/src/screens/Runs.tsx:166-179,210 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Empty state 'Nothing ran in this time'; filtered 'Nothing matches these filters', Clear filters. | apps/console/src/screens/Runs.tsx:1046; apps/console/src/kit/DataTable.tsx:401-412 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Saved views menu items; 50 per list, 16,384 bytes, name 1-80. | apps/console/src/kit/views.tsx:140-170; apps/control-plane/src/routes/preferences.ts:19-37 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Permissions: activity needs workspace:read; cancel/rerun run:write at workspace or script; bulk cancel run:write; flow runs flow_run:write. | apps/control-plane/src/routes/operations.ts:204; routes/execution.ts:1373,1768; routes/flows.ts:1533 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |
| Row menu counts a grant on the script or flow; batch bar and Cancel N queued use workspace-level permission. | apps/console/src/screens/Runs.tsx:376-388 | writer, read from the code 2026-11-23; second agent, 2026-11-23 (see the second check below) | holds as read |

## Second check (2026-11-23)

Checked by: second agent, 2026-11-23. Method: every bold label and quoted text of the page was searched in apps/console/src and apps/control-plane/src (all found, except the templated ones with a name or a number in them, whose templates were read); the constants (100 a page, 300 ms, 50 views, 16,384 bytes, 80 characters, 100 a batch) and the row menu, the toolbar conditions and the CancelOlder dialog were read; the rest was run on the instance in a workspace of my own (Operate check, in Fernhill's tenant, with scripts of mine).

| Claim | Source | Result |
| --- | --- | --- |
| Cancel N queued: offered with 5 queued runs, asked "Cancel 5 queued runs?" with "Every queued script run from the last 24 hours is canceled, whether or not this page has loaded it. Runs already going carry on, and a flow's steps are left to their flow."; the Queued count went to 0 and Canceled to 5. | Runs.tsx:395-435; run on the instance | corrected: the page now gives the sentence with what narrows it |
| Cancel by age, Script runs: with q=opchk/slow, Amount 5 seconds, Continue showed "This cancels every script run started more than 5 seconds ago that has not finished. It cannot be undone."; 9 runs (queued and the one going) were canceled. | CancelOlder.tsx:56-165; run | corrected: the answer reads "N script runs canceled." (the page said only flow) |
| Cancel by age, Flow runs: "1 flow run canceled." | CancelOlder.tsx:76; run | holds as run |
| Checked rows: "2 selected", Cancel, Run again, Clear; "Cancel 2 runs?" ("opchk/slow, opchk/slow. Runs that have finished are left as they are."), "Run 2 runs again?" with the sentence about scripts and flows. | Runs.tsx:484-543; run | holds as run |
| Load more after 100 runs added the rest (117 rows of the hook shown after it). | Runs.tsx:243; run | holds as run |
| Saved views: Save this view…, Copy a link to this view; after saving, Rename "name"… and Delete "name". | views.tsx; run | holds as run |
| Row menu conditions. | Runs.tsx:553-640 | holds as read |
| At 390 px, 768 px, light and dark: no horizontal scroll, the toolbar wraps. | run | holds as run |

Not run: the 10,000 limit, the failure dialog "N done, M not done".

## Model runs (0.10, added 2026-12-04)

Lines are current at commit `6c27126c` (branch feat/410-pipelines-docs-fernhill-e2e), paths under `apps/console/src` unless given. Walked in Sandbox of a Fernhill seed at `http://localhost:8410`, as Maya Brooks, 1440 and 390 px, Kind set to Models. Written by the page's writer; checked by a second agent on 2026-12-04, against the code at this commit. Issue #406 (the run page of a model run) is not built: the page describes the inspector only.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Header line "Scripts, flows and models that ran here; a flow's steps are part of its run, and a model's run is a request to run one model or several." | screens/Runs.tsx:866-869 | second agent, 2026-12-04 | holds |
| Kind options Scripts, flows and models / Scripts / Flows / Models | screens/Runs.tsx:899-904 | second agent, 2026-12-04 | holds |
| A model run is a pipeline run: one row for a request to run one model or several; Target is the model asked for; icon "Model" | screens/Runs.tsx:68-70,191-200,757-775; `apps/control-plane/src/routes/operations.ts:206-222` | second agent, 2026-12-04 | holds |
| Chips "In the pipeline *folder*" and "Writing *table*" with ✕; set from the row menu or `?folder=` and `?table=`; they apply to model runs only (the server's conditions are on `model_run`) | screens/Runs.tsx:974-995,736-744; `apps/control-plane/src/routes/operations.ts:216-227` | second agent, 2026-12-04 | holds |
| Cancel N queued is not offered for Kind Flows or Models, and cancels script runs only | screens/Runs.tsx:1009-1016,430-440 | second agent, 2026-12-04 | holds |
| Cancel by age… is offered with `run:write`, `flow_run:write` or `model_run:write` and cancels flow and script runs | screens/Runs.tsx:1018-1022; screens/CancelOlder.tsx | second agent, 2026-12-04 | holds. Confirmed: the button is offered on `mayAnyRun` (screens/Runs.tsx:422,1018) and its dialog cancels flow and script runs only, so someone with only `model_run:write` is offered a button that cancels no model run (reported) |
| Trigger words for a model run: By hand, Schedule, Inputs changed, Retry | kit/starts.ts:7-18; `apps/control-plane/src/routes/pipelines.ts:68-74` | second agent, 2026-12-04 | holds |
| Row menu for a model run: Run again… ("Run *model* again?", "The same request runs again, on what is deployed now.", toast "Started again." with Open it), Cancel text, Only runs in the pipeline *folder* | screens/Runs.tsx:638-670,709-715,736-745 | second agent, 2026-12-04 | holds |
| Checked rows: Cancel and Run again include model runs, each asked on its own; the Run again text names models | screens/Runs.tsx:488-526,567-585 | second agent, 2026-12-04 | holds |
| The inspector of a model run: state, error, Asked for, Started, Finished, Started by, Version (link), Run ID, "N models" with each model's state, error or "N added, N changed, N removed"; "No model has started yet."; no Cancel run | screens/Runs.tsx:1224-1325 | second agent, 2026-12-04 | holds |
| Permissions: a kind the person may not read is left out; model runs need `model_run:read` and, to cancel or run again, `model_run:write` at the workspace | `apps/control-plane/src/routes/operations.ts:114-129`; `apps/control-plane/src/routes/pipelines.ts:322,366,395,431`; screens/Runs.tsx:405-424 | second agent, 2026-12-04 | holds |
| Address parameters `kind=model`, `folder`, `table` | screens/Runs.tsx:178-182,232-233 | second agent, 2026-12-04 | holds |
| The header names, the chip "Of *path*" and the ✕ chips, the "Asked for" wordings ("*model*, to a, b", "*model*, and every model that reads it"), "N models", the Version link to `deployments`, Cancel "Models still waiting do not run…", the batch "Cancel N runs?" and "Run N runs again?" texts, and Model runs being canceled one at a time (`pipeline-runs/{id}/cancel` and `/retry`) | screens/Runs.tsx:515-543,596-600,702-715,970-995,1249-1300; screens/Tenant.tsx:714-719 | second agent, 2026-12-04 | holds |
| A model run's Open opens the run in the inspector: the address `pipeline-runs/{id}` redirects to `runs?run={id}` | screens/Tenant.tsx:714-719 | second agent, 2026-12-04 | holds |

## Pipeline run page (551a5f90)

Lines are current at commit `551a5f90`, 2026-12-04. Paths are under the repository root.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The earlier claim that `pipeline-runs/{id}` redirects to `runs?run={id}` is replaced: the address is the pipeline run page | apps/console/src/screens/Tenant.tsx:718-730 | writer, in a browser | corrected: the page says a model run's page is described in the pipeline run page |
| **Open full view** in a model run's inspector opens the pipeline run page | apps/console/src/screens/Runs.tsx:1297-1299 | writer, in a browser | holds |
| Each model in the inspector links to its own run on that page | apps/console/src/screens/Runs.tsx:1277-1281 | writer, from the code | holds |
| **Retry what failed…** in the row menu: a model run that is failed or canceled; asks to retry what failed; "Started again." with **Open it** | apps/console/src/screens/Runs.tsx:643-665; apps/console/src/screens/runAgain.ts:137-158 | writer, from the code | holds |
| Cancel N queued is offered only with Kind not Flows or Models, a queued script run in the list, and `run:write`; Cancel by age... only with `run:write` or `flow_run:write` | apps/console/src/screens/Runs.tsx:1025-1039 | writer, from the code | holds |

## Second check of the 0.10.0 edits (becf9530)

Lines are current at commit `becf9530`, 2026-12-04. Paths are under the repository root. Checked against the code by an independent agent, from the code alone (no browser). A row marked corrected names the page's old words.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Run again…** on a model run asks "Run *model* again?" with "The same request runs again. Each model reads its inputs again, on what is deployed now." | apps/console/src/screens/runAgain.ts:127-155 | second agent, from the code, 2026-12-04 | corrected: the page quoted "The same request runs again, on what is deployed now." |
| **Retry what failed…** from the row menu asks "Retry what failed?" and does not name the models (the menu gives no list); it says "Each model reads its inputs again, on what is deployed now." | apps/console/src/screens/Runs.tsx:661-672; apps/console/src/screens/runAgain.ts:144-155 | second agent, from the code, 2026-12-04 | corrected: the page said it names the models that run again |
| Cancel on a model run says "…has its statement canceled, and its table keeps the rows it had." | apps/console/src/pipelines/runs.ts:77-78; apps/console/src/screens/Runs.tsx:722-726 | second agent, from the code, 2026-12-04 | corrected: the page said "and keeps its last rows" |
| The inspector lists each model's rows as "N new, N changed, N removed", "No row changed", "Nothing written" or "Nothing was kept" | apps/console/src/screens/Runs.tsx:1307; apps/console/src/pipelines/DerivedTable.tsx:116-134 | second agent, from the code, 2026-12-04 | corrected: the page said "N added, N changed, N removed" |
| Cancel N queued needs Kind not Flows or Models, a queued script run and `run:write`; Cancel by age needs a script or flow run in progress and `run:write` or `flow_run:write`; model runs are canceled and run again one at a time; the kind, folder and table filters; the Kind and Trigger words; `model_run:read` leaves a kind out | apps/console/src/screens/Runs.tsx:415-438,505-558,1025-1039; apps/control-plane/src/routes/operations.ts:125,176-177,327-344 | second agent, from the code, 2026-12-04 | holds |

## The row menu's retry names the models (fix after #406)

Lines are current at this fix's branch, 2026-12-04. Paths are under the repository root.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Retry what failed…** from the row menu asks "Retry what failed?", finds the run's models while it asks and names them as the run page does ("Runs again: *model*, *model*."), with "Each model reads its inputs again, on what is deployed now."; until then "Finding the models that run again…"; on a failure, why, that the retry still runs every model that failed, failed its tests, was blocked or was canceled, and **Look again** | apps/console/src/screens/Runs.tsx:661-672; apps/console/src/screens/runAgain.ts:150-168; apps/console/src/screens/ModelsAgain.tsx:10-59; apps/console/src/pipelines/runs.ts:98-100 | writer, from the code and in a browser | corrected: the page said the row menu does not name them |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The chip says **In the pipeline** and the row menu **Only runs in the pipeline** *name*; the address key stays `folder` | `screens/Runs.tsx:791,1053` | writer (#686), 2026-12-10 | holds |
