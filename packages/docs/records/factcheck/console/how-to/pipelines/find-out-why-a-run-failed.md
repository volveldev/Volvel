# Fact-check record: console/how-to/pipelines/find-out-why-a-run-failed

Code as of commit `6c27126c` (branch feat/410-pipelines-docs-fernhill-e2e), 2026-12-04. Paths: CO = `apps/console/src`, CP = `apps/control-plane/src`. Written by the page's writer; checked by a second agent on 2026-12-04. Run on `http://localhost:8410` as Devi Shah; see `packages/docs/records/runs/console/how-to/pipelines/find-out-why-a-run-failed.md`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Pipelines shows **Failed** or **Tests failing** under **Health**, and the **Failing** chip counts it | `content/console/reference/screens/build/pipelines.md`; CO/kit/pipelines.tsx:119-135 | second agent, 2026-12-04 | holds |
| Reading model runs needs `model_run:read`, running again `model_run:write` | CP/routes/operations.ts:124; CO/screens/Runs.tsx:405-422 | second agent, 2026-12-04 | holds |
| Runs: **Kind** **Models**, the **Failed** chip; a pipeline run with a model that did not succeed is **Failed** | CO/screens/Runs.tsx:895-905; CP/kernel/pipelines.ts:340-366; ADR 0014 section 2; seen in the run | second agent, 2026-12-04 | holds |
| **Result** names the first model that did not succeed: "2 models did not succeed. "<model>": <message>" | seen in the run (`/activity` summary); CP/kernel/pipelines.ts:355-362 | second agent, 2026-12-04 | holds |
| The run's panel: state, error, **Asked for**, **Started**, **Finished**, **Started by**, **Version**, **Run ID**, "N models" each with state and message | CO/screens/Runs.tsx:1262-1320 | second agent, 2026-12-04 | holds |
| Failed: "Postgres refused the write: <message>. Nothing was written." | CP/kernel/data/model-run.ts:566-570 | second agent, 2026-12-04 | holds |
| Failed on time: "The run took longer than 5 minutes, the most one statement may take (MODEL_STATEMENT_TIMEOUT_MS), and was stopped." | CP/kernel/data/model-run.ts:541-547 | second agent, 2026-12-04 | holds |
| Failed on rows: "The SELECT gives more than 1,000,000 rows, the most one run may write (MODEL_ROWS_MOST)." | CP/kernel/data/model-run.ts:494-498 | second agent, 2026-12-04 | holds |
| A repeated merge key: "The key (...) is given more than once by the SELECT: N keys, in N rows, such as ..." | CP/kernel/data/model-run.ts:588-607 | second agent, 2026-12-04 | holds |
| Tests failing: one sentence per failed test (`"col" is empty in N rows.`, `N values of (cols) are held by more than one row.`, `"col" holds a value not in its list in N rows.`, `"col" holds a value not in "table"'s "to" in N rows.`) | CP/kernel/data/model-run.ts:515-520, 610-625 | second agent, 2026-12-04 | holds |
| A tests-failed run writes nothing: "A test of the rows failed, so they were not kept: the table holds the rows it had." | CP/kernel/data/model-run.ts:515-523; seen in the run | second agent, 2026-12-04 | holds |
| Blocked: `"<model>", which it reads, did not succeed, so it was not run. Its table keeps the rows it had.`; blocked by failed, tests failed, blocked or canceled | CP/kernel/pipelines.ts:39, 294 | second agent, 2026-12-04 | holds |
| A derived table's page: **Status**, **Tests** tab ("clinic is one of 2 values.", **Failed**, "1 row", the rows), **History** tab ("Nothing written", "1 of 1 failed") | CO/pipelines/DerivedTable.tsx:119, 243-290, 356-420; seen in the run | second agent, 2026-12-04 | holds |
| The run keeps a few of the rows that broke each test | CP/kernel/data/model-run.ts:43, 671, 719 | second agent, 2026-12-04 | holds |
| **Preview** shows the rows a model gives | CO/pipelines/ModelPreview.tsx | second agent, 2026-12-04 | holds |
| Row menu **Run again…**; dialog "Run <target> again?" with "The same request runs again, on what is deployed now."; **Run again**; "Started again." | CO/screens/Runs.tsx:625-665 | second agent, 2026-12-04 | holds |
| **Run again** is offered for a model run that is not going, to someone who may run models | CO/screens/Runs.tsx:638-640 | second agent, 2026-12-04 | holds |
| The new run's **Started by** reads **Retry** | CO/kit/starts.ts:17; CO/screens/Runs.tsx:1282; seen in the run | second agent, 2026-12-04 | holds |
| **When** defaults to the last 24 hours; **Everything kept**; runs are kept 30 days unless the tenant sets another number | CO/screens/Runs.tsx:110-115; CP/config-vars.ts:327-331 (`RETENTION_RUNS_DAYS`, "unless a tenant says otherwise") | second agent, 2026-12-04 | corrected: the page said runs are kept 30 days without the tenant's own number |
| **Stale**: an input changed after the last run read it, or the last good run is older than the freshness | CO/kit/pipelines.tsx:98-110; CP/kernel/pipelines.ts:801-853 | second agent, 2026-12-04 | holds |
| "Only a draft makes this model: it can be run once it is deployed." | CO/pipelines/PipelineGraph.tsx:1276 | second agent, 2026-12-04 | holds |

## The run's page and the retry choices (551a5f90)

Lines are current at commit `551a5f90`, 2026-12-04. Paths are under the repository root.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Open full view** in the Runs panel opens the run's page, on the model that failed; "Failed at *model*:" | apps/console/src/screens/Runs.tsx:1297; apps/console/src/pipelines/PipelineRunPage.tsx:79-86,141-160 | writer, in a browser (the page and **Open full view**; the failure notice is from the code, the run succeeded) | holds |
| **Why it failed**, **Why its rows were not kept**, **Rows**, **Tests**, **The statement that ran**, **Graph** | apps/console/src/pipelines/PipelineRunPage.tsx:610-625,752-849,168-196 | writer, in a browser (all but the two failure titles) | holds |
| A **Blocked** model's notice reads "A model it reads did not succeed, so it was not run." unless the run stored a message; the list's **After** names what it reads | apps/console/src/pipelines/PipelineRunPage.tsx:453-457,626-631 | writer, from the code | corrected: the page no longer says the model names what it waits on in its notice |
| Re-run choices: **Retry what failed (N models)…**, **Again, as asked…**, **Retry this model**, **Retry from here (N models)**; the dialog text; the new run says **Retry of a run** | apps/console/src/pipelines/PipelineRunPage.tsx:356-389,714-725; apps/console/src/screens/runAgain.ts:137-158 | writer, in a browser (**Retry this model**, the dialog, the new run with Retry of a run) | holds |
| **Retry what failed** is not offered when no model failed, failed its tests, was blocked or was canceled; a skipped model is not retried | apps/console/src/pipelines/runs.ts:90-95; apps/control-plane/src/kernel/pipelines.ts:478-518 | writer, from the code | holds |
| A run still going cannot be retried (409) | apps/control-plane/src/kernel/pipelines.ts:492 | writer, from the code | holds |

## Second check of the 0.10.0 edits (becf9530)

Lines are current at commit `becf9530`, 2026-12-04. Paths are under the repository root. Checked against the code by an independent agent, from the code alone (no browser). A row marked corrected names the page's old words.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The run page opens on the failed model and says "Failed at *model*:"; the Re-run menu, Retry this model and Retry from here; the new run says Retry of a run; the row menu has Retry what failed… and Run again…; Retry what failed leaves out a skipped model; each retry from the run page names the models | apps/console/src/pipelines/PipelineRunPage.tsx:79-86,141-163,236-394,700-728; apps/console/src/screens/Runs.tsx:661-684; apps/control-plane/src/kernel/pipelines.ts:477-518 | second agent, from the code, 2026-12-04 | holds |

## Checked again for #686, 2026-12-10

Code as of commit `59ff3e24` (branch build/686-pipelines-docs). Written by the page's writer, who walked it on `http://localhost:8686`; a second agent has not yet checked these rows. The rows above stand unless a row below replaces it.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Pipelines shows the status as **Last run** (**Tests failing**), the list's chips are **All**, **Needs attention**, **Has drafts**; **Needs attention** counted the failing pipeline (replaces the **Health** and **Failing** claim) | CO/kit/status.tsx:148; CO/screens/Pipelines.tsx:276; CO/kit/pipelines.tsx:108, 583; seen in the run | writer, walked 2026-12-10 | holds |
| A SQL test's failure: "The test "no_big_days" found 133 rows that break its rule: No day bills more than 100,000 cents." in the run's **Result** | seen in the run (`/runs`, Kind Models) | writer, walked 2026-12-10 | holds |
| Operate > Runs: pressing a row's **State** cell opens the panel (`?run=`) with **Asked for**, **Started**, **Finished**, **Started by** ("By hand, from the console"), **Version**, then **Open full view** | CO/screens/Runs.tsx:668-672, 1379; seen in the run | writer, walked 2026-12-10 | holds |
| The run's page: "Failed at *model*: …", **List** / **Graph**, a model's **Why its rows were not kept**, **Retry this model**, **ROWS** (Read, Its SELECT gave, Written), **TESTS** with **The rule's SQL**, the failing rows "The first 20 of the 133 rows its SELECT gave.", **THE STATEMENT THAT RAN** | CO/pipelines/PipelineRunPage.tsx:176, 218, 719; seen in the run | writer, walked 2026-12-10 | holds |
| **Re-run** menu: **Retry what failed (1 model)…**, **Again, as asked…** | CO/pipelines/PipelineRunPage.tsx:303, 436; seen in the run | writer, walked 2026-12-10 | holds |
| A derived table whose last run's tests failed: **Status** "Tests failing", "Its last run's tests failed, so its rows were not kept. Readers see the rows of its last good run."; its **Tests** tab lists each test with **Passed**/**Failed**, "133 rows", **The rule's SQL**; **History** shows **Tests failing** and the message | CO/kit/pipelines.tsx:231; CO/pipelines/DerivedTable.tsx:565; seen in the run | writer, walked 2026-12-10 | holds |
| The editor's **Tests** tab: "Failed at 11:43 · 133 rows broke it · Show the rows"; the rail "1 of 6 tests failed at 11:43: its rows were not kept" | CO/pipelines/ModelTests.tsx:937; seen in the run | writer, walked 2026-12-10 | holds |
| A model that merges tests only the rows a run adds or changes; a run that wrote no row passes | `develop/reference/pipelines/models-in-detail.md` (Tests); seen in the run (a failing test passed on a rerun of a merge model) | writer, walked 2026-12-10 | holds |
| The editor autosaves; **Deploy draft** then **Deploy**; **Review** at the top | CO/pipelines/ModelRun.tsx:302; seen in the run (replaces **Save**, **Review and deploy**, **Deploy the 1 chosen** in the fix steps) | writer, walked 2026-12-10 | holds |
| The rail says "Never deployed. It runs once you deploy it." for a model only a draft makes | CO/pipelines/ModelRail.tsx:376 | writer, walked 2026-12-10 | holds |
| "Failed" with "The key (day) is given more than once by the SELECT: 49 keys, in 139 rows, … Nothing was written." in **Result** and on the rail (**Open the run**) | seen in the run (CP/kernel/data/model-run.ts) | writer, walked 2026-12-10 | holds |
