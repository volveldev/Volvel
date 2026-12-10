# Run log: console/how-to/pipelines/find-out-why-a-run-failed (0.10)

- Instance `http://localhost:8410`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `6c27126c` plus the branch's uncommitted Fernhill `revenue` pipeline, 2026-12-04. Playwright, Chromium, 1440 x 900, light.
- Devi Shah (developer), Fernhill Sandbox.
- The failures were made in `docs_walk`, not in `revenue`: `docs_walk/clinic_check` (reads `docs_walk/paid_by_clinic`, test `accepted_values` on `clinic` with `northside` and `riverside`), `docs_walk/clinic_check_count` (reads `docs_walk/clinic_check`) and `docs_walk/ratio` (`select 1 / (count(*) - count(*)) as ratio from invoices`). The three drafts were made and deployed through the API (`PUT /drafts/...`, `POST /changes/deploy` for those paths), because the walk is of reading a failure, not of writing a model. The page's example text names `revenue/daily_by_clinic` instead.

## Seen

1. **Run with what reads it…** on `docs_walk/paid_by_clinic`: the sheet "change 4 tables, 4 rows. 3 of them are rebuilt from scratch. Read by 3 models." **Run 4 models**; "Started a run of 4 models."
2. **Operate › Runs** `kind=model`: the run was **Failed**, with **Result** `2 models did not succeed. "docs_walk/clinic_check": A test of the rows failed, so they were not kept: the table holds the rows it had. "clinic" holds a value not in its list in 1 row.` The chips said All 7, Failed 1, Succeeded 6.
3. The row's panel: **Failed**, the same sentence, **Asked for** "docs_walk/paid_by_clinic, and every model that reads it", **Started**, **Finished**, **Started by** By hand, **Version** v9, **Run ID**, then "4 models": `docs_walk/paid_by_clinic` Succeeded "0 added, 0 changed, 0 removed"; `docs_walk/clinic_check` Tests failing with the sentence; `docs_walk/clinic_check_count` **Blocked** `"docs_walk/clinic_check", which it reads, did not succeed, so it was not run. Its table keeps the rows it had.`; `docs_walk/paid_total` Succeeded "1 added, 0 changed, 1 removed".
4. **Build › Pipelines** after it: `docs_walk` **Tests failing** "1 of 4" (the worst of its models), **Last cascade** 8s ago.
5. `docs_walk/ratio`, run alone: **Failed**, `"docs_walk/ratio": Postgres refused the write: division by zero. Nothing was written.`; the panel said **Started by** By hand and "1 model".
6. **Data › Tables › docs_walk/clinic_check**: **Derived**, **Status** "Tests failing" "Its last run's tests failed, so its rows were not kept. Readers see an empty table.", **Built by**, **Read by** 1 model, the tabs Rows (0 rows), Schema, History, Tests. **Tests**: "A run checks its rows against these before they are kept. When one fails, the run keeps nothing and readers keep the rows of the last good run. Results of the run that ended 3m ago."; "clinic is one of 2 values." **Failed** "1 row", and the row (`hilltop`, `7978800`). **History**: the run with "Nothing written", "1 of 1 failed", "40 ms", "By hand, from the console", and "Every run of docs_walk/clinic_check is in the run log, under Operate. Open the run log".
7. The fix: in the model's editor the test's **Values** field (`northside, riverside`) was changed to `northside, riverside, hilltop`; **Save**; **Review and deploy** said "Deploying creates 0, changes 1 and removes 0.", "CHANGED Its tests changes.", with `docs_walk/clinic_check_count` listed as a reader; **Deploy the 1 chosen**.
8. **Runs** with `status=failed`: the row's menu had **Open**, **Run again…**, **Only runs of docs_walk/paid_by_clinic**, **Only runs in the pipeline docs_walk**, **Copy the run ID**, **Copy a link to it**. **Run again…**: "Run docs_walk/paid_by_clinic again?" "The same request runs again, on what is deployed now." **Run again**; "Started again." with **Open it**. The new run ended **Succeeded** in 4.5 s with a **Trigger** of Retry.

## What the page got wrong

- The first draft said **Result** names "the first model that did not succeed". The run names the first that failed or failed its tests, and says how many did not succeed. Corrected.
- The first draft said the table's status is **Fresh** after the re-run. In the sandbox a model with a schedule is **Paused**, so the page now says only that it no longer says **Tests failing**.

## Not run

- **Blocked** and **Failed** were read; the other **Failed** messages (more than 1,000,000 rows, a statement over 5 minutes, a repeated merge key) are from `model-run.ts` and were not provoked.
- The model's **Preview** after the failure: its settings are the same as in the first guide's log.
- Another test's failed runs of `revenue/daily_by_clinic` were in the list during the walk; they are not part of this log.

## Check of the run's page (551a5f90)

- Instance `http://localhost:8410`, Fernhill, Maya Brooks, Sandbox, Playwright, Chromium, 1440 and 390 px, light, 2026-12-04. A run of `revenue/daily_by_clinic` with what reads it, started through the API; no `revenue` model was changed.
- **Operate > Runs**, `kind=model`: the first row's panel, **Open full view**, opened `pipeline-runs/<id>`. The page listed `revenue/daily_by_clinic` and `revenue/clinic_summary` (the second "After revenue/daily_by_clinic") with **Status**, **Rows written**, **Tests**, **Took**, and the first model's run beside it: **Open the model**, **Open its table**, **Retry this model**, **Retry from here (2 models)**, **Queued**, **Started**, **Finished**, **Took**, **Writes**, **Rows** (Read: clinics 3 rows, invoices 2,796 rows; Its SELECT gave; Written), **Tests** (each **Passed**), **The statement that ran**.
- The **Re-run** menu held **Again, as asked…** only: nothing had failed, so **Retry what failed** was not offered. **Retry this model** asked "Retry revenue/daily_by_clinic?" "Runs again: revenue/daily_by_clinic. Each model reads its inputs again, on what is deployed now." **Retry**; the new run's page opened, **Started by** "A retry, from the console", with **Retry of a run**.
- **Graph** (`?view=graph`) drew a card for the model with "Took 39 ms", "Merges on its key", "No row changed", "3 passed". At 390 px the page had no tabs, only the list.
- Not run: a run that fails. The texts "Failed at", "Why it failed", "Why its rows were not kept" and the menu's **Retry what failed (N models)…** are from the code (`PipelineRunPage.tsx`).

## Walked again for #686, 2026-12-10

- Instance `http://localhost:8686`, a throwaway Fernhill seed, commit `59ff3e24` plus the branch's uncommitted changes, as Maya Brooks, 1440 x 900, light. The failures were made in a pipeline of the walk's own, `docswalk` (removed at the end; see the other logs of this folder).

### Seen

1. `docswalk/daily_by_clinic` set to **Update rows by key** on `day` only (a slip that is also a good fault): **Run** ended **Failed**: the rail said "Failed", "Last run 11:13", "The key (day) is given more than once by the SELECT: 49 keys, in 139 rows, such as (2026-12-02), … Nothing was written. Change the SELECT so that each key comes once, or merge on more columns." with **Open the run**.
2. With the key corrected, a test `no_big_days` added and the model set to **Rebuild the whole table**, a run ended with the tests failing. **Build > Pipelines**: the header said "Tests failing 1 of 10", the chips **All 5**, **Needs attention 1**, **Has drafts 1**, and the model's row **Last run** "Tests failing".
3. **Operate > Runs**, Kind **Models** (the walk read the list as it was, without choosing the **Failed** chip): the row "docswalk/daily_by_clinic" with **Result** "…A test of the rows failed, so they were not kept: the table holds the rows it had. The test "no_big_days" found 133 rows that break its rule: No day bills more than 100,000…", **By hand**. Pressing the row's state: the panel at `runs?run=<id>` with **Run**, the target, **Failed**, the message, **Asked for** "docswalk/daily_by_clinic", **Started**, **Finished**, **Started by** "By hand, from the console", **Version** "v9" and **Open full view**.
4. The run's page `pipeline-runs/<id>`: the title, **Failed**, "By hand, from the console", "version 9", "This model alone", **Re-run**, "Failed at docswalk/daily_by_clinic: A test of the rows failed, …", **List** and **Graph**, the row "docswalk/daily_by_clinic Tests failing Nothing was kept 1 of 2 failed 28 ms", then the model's panel: **Open the model**, **Open its table**, "Why its rows were not kept", **Retry this model**, Queued/Started/Finished/Took, **Writes** "Updates rows by day + clinic.", **ROWS** (Read clinics 3 rows, invoices 2,761 rows, "Its SELECT gave 139 rows", "Written Nothing was kept: its tests failed, and its table holds the rows it had."), **TESTS** (`paid_not_over_billed` Passed, `no_big_days` Failed 133 rows, **The rule's SQL**, "The first 20 of the 133 rows its SELECT gave." with the rows), **THE STATEMENT THAT RAN**.
5. **Re-run** menu: **Retry what failed (1 model)…** and **Again, as asked…** (not pressed).
6. **Data > Tables > docswalk/daily_by_clinic** (`tables/docswalk/daily_by_clinic`): "DERIVED", **Status** "Tests failing" "Its last run's tests failed, so its rows were not kept. Readers see the rows of its last good run."; **Tests** tab: each test with **Passed**, `no_big_days` **Failed** "133 rows"; **History**: "Rebuilds the whole table. Each run of the model writes its rows in one step: readers see the rows of the last good run until the next one ends." and a row **Tests failing** with the message.
7. The model's editor **Tests** tab: "no_big_days · Failed at 11:43 · 133 rows broke it · Show the rows"; the rail's **Tests** "1 of 6 tests failed at 11:43: its rows were not kept".
8. The same SQL test, left on a model that merges, passed at the next run of an unchanged table: a test checks only the rows a run added or changed.

### What the page got wrong

- **Health** and the **Failing** chip: the list has **Last run** and **Needs attention**. Fixed.
- The fix steps said **Save**, **Review and deploy**, "tick the model's draft" and **Deploy the 1 chosen**. The editor autosaves and has **Deploy draft**. Fixed.
- "open it from Pipelines, and use Preview" now also names **Open model**, **Edit** and **Try it**.
- The bullet "The graph says only a draft makes the model" had no screen behind it. Replaced with the rail's "Never deployed. It runs once you deploy it."
- The example in step 2 quoted the old model's test; replaced with the walk's.

### Not run

- **Retry what failed…** and **Again, as asked…**: only the menu was opened, to leave the walk's models as they were.
- **Blocked**, the entries of **If it does not work**, and the **Everything kept** window.
- The new run's page ("Retry of a run").
