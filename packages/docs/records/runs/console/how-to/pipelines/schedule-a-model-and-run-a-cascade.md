# Run log: console/how-to/pipelines/schedule-a-model-and-run-a-cascade (0.10)

- Instance `http://localhost:8410`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `6c27126c` plus the branch's uncommitted Fernhill `revenue` pipeline, 2026-12-04. Playwright, Chromium, 1440 x 900, light.
- Devi Shah (developer), Fernhill Sandbox (dev workspace; its triggers are paused).
- The walk used `docs_walk/paid_total`, which reads `docs_walk/paid_by_clinic`, for the schedule, and `docs_walk/paid_by_clinic` with what reads it for the cascade, because `revenue/*` is read by another test. The page says `revenue/paid_by_clinic` for the schedule and `revenue/daily_by_clinic` for the cascade.

## Seen: the schedule

1. The pipeline's row on Build › Pipelines opens the inspector; **Its models** lists the models; the model's name opens the editor.
2. **What starts it**: "A person, the CLI or the API can start it at any time. A run of it runs the models that read its table after it.", the checkbox **When a table it reads changes**, **Add a schedule**. **Add a schedule** gave **Schedule 1** with **How often** (Hourly, Daily, Weekly, Custom), the days Mo to Su, **At**, **Time zone** ("This workspace's zone."), **As cron** `0 6 * * *` and **NEXT RUNS** (06:00 UTC on the next three days), and **Remove schedule 1**.
3. **Hourly**: the time field became **At minute**, **As cron** `0 * * * *`, **NEXT RUNS** 21:00, 22:00 and 23:00 UTC.
4. **When a table it reads changes** ticked: **Quiet for** `1` (minutes) and **At most** `10` (minutes) appeared. It was unticked again and not saved.
5. **Save**, then **Review and deploy**: the review said "Deploying creates 0, changes 1 and removes 0.", "Rebuilt from scratch. A replace model writes every row again at its next run.", "CHANGED Its when it runs changes." **Deploy the 1 chosen** deployed it. The Pipelines list then showed "Schedule · every hour at :00" under **Started by** for `docs_walk`.

## Seen: the cascade

1. `pipelines/graph?folder=docs_walk`: the folder's box with `docs_walk/paid_by_clinic` ("Merges on clinic", **Paused**, 0 rows, 1 test, **IN THE CONSOLE**, "On schedule every day at 06:00"), `docs_walk/paid_total` ("Replaces all rows", **Never built**), the tables `invoices` and `clinics`, and the other folder `revenue` collapsed.
2. The card of `docs_walk/paid_by_clinic` opened its drawer: "Its schedule is paused: it runs only when started by hand.", **READS** `invoices`, `clinics`, **READ BY** `docs_walk/paid_total`, "Every model in this workspace is paused. It is resumed where it was paused.", **RUN** "Each shows what the run would change first." with **Run…**, **Run with what reads it…**, **Run from here to…**, and **Open editor**, **Open its table**.
3. **Run with what reads it…**: the sheet "Run with what reads it": "This run and the models after it change 2 tables, 0 rows. 1 of them is rebuilt from scratch. Read by 1 model." with each table, **Run 2 models** and **Close**.
4. **Run 2 models**: "Started a run of 2 models." with **Open the run**. The drawer then said "Last run 12:57:29", "Merges on clinic. Last run: 3 new, 0 changed.", 3 rows.
5. **Run from here to…**: the notice "Run from docs_walk/paid_by_clinic to the models you choose. What it reaches is highlighted; choose one or more of them. None chosen yet." with **Cancel** and **What this run changes**, which stayed disabled until `docs_walk/paid_total` was chosen ("1 model chosen."). The sheet "Run from here to the models chosen" said "change 2 tables, 4 rows. 1 of them is rebuilt from scratch. Read by 2 models." and **Run 2 models** started it.
6. **Operate › Runs** with `kind=model`: one row for each run, the state **Succeeded**, **Target** `docs_walk/paid_by_clinic`, **Trigger** **By hand**, with a duration of 2 to 4 seconds. The row's panel (seen on a later run with four models) showed **Asked for** "docs_walk/paid_by_clinic, and every model that reads it", **Started**, **Finished**, **Started by** By hand, **Version** v9, **Run ID**, and "4 models" each with a state and "0 added, 0 changed, 0 removed" or "1 added, 0 changed, 1 removed".
7. In the Clinics production workspace, a schedule did fire: at 20:00 UTC the pipeline run `01a242a4-6a39-72c5-b6ca-81c98861b2c4` of `revenue/daily_by_clinic` has `trigger: schedule`, `downstream: true` and two succeeded model runs (the model and `revenue/clinic_summary`). That is the page's claim that a schedule's run runs what reads the model.

## What the page got wrong

- The first draft said to add the schedule to `revenue/daily_by_clinic`. That model is kept in the repository, so its editor is read only; and it already has the hourly schedule. The page now schedules a model of the reader's own and only runs Fernhill's models.
- The model's status in the sandbox is **Paused** once it has a schedule, because the workspace's triggers are paused. The page now says so.

## Not run

- A schedule firing in the Sandbox: its triggers are paused, so only the production run of step 7 was seen.
- The **When a table it reads changes** trigger firing. Its fields were read, not saved.
- **Pause**, **Resume**, **Resume the folder**: only the sentence in the drawer was read.
- Nothing in `revenue/*` was run from the graph by this log; the two runs of `revenue/daily_by_clinic` in the sandbox's run list were another test's. The test models of `docs_walk` are left in the sandbox.

## Check of the run's page and the setting (551a5f90)

- Instance `http://localhost:8410`, Fernhill, Maya Brooks, Sandbox, Playwright, Chromium, 1440 and 390 px, 2026-12-04. A run of `revenue/daily_by_clinic` with what reads it (started through the API, the same request as **Run with what reads it…**), and a retry of one model.
- **Runs**, the row, **Open full view** opened the run's page: both models, in run order, each **Succeeded**, with rows written and tests. **Graph** drew the models as cards.
- The workspace's **Model runs at once** was not changed. The text about the setting and "Queued: it starts when the workspace runs fewer models than it may at once." are from `Environments.tsx` and `PipelineRunPage.tsx`; the queued state did not occur in this run.
- The assistant paragraph is from `assistant.md` and its changeset; the assistant was not run.
