# Fact-check record: console/how-to/pipelines/set-when-a-model-runs

Code as of commit `59ff3e24` (branch build/686-pipelines-docs), 2026-12-10. Paths: CO = `apps/console/src`, CP = `apps/control-plane/src`. Written by the page's writer, who ran every step on a throwaway Fernhill instance (`http://localhost:8686`, as Maya Brooks). A second agent has not yet checked it, so each row says "writer, walked" until one does. See `packages/docs/records/runs/console/how-to/pipelines/set-when-a-model-runs.md`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The rail's **When it runs** says "Only when someone presses Run" for a model with no schedule | CO/pipelines/ModelRail.tsx:700 | writer, walked 2026-12-10 | holds |
| The popover **When it runs**: the line "Runs only when someone presses Run." and "Anyone can also press Run." | CO/pipelines/WhenItRuns.tsx:219; seen in the run | writer, walked 2026-12-10 | holds |
| **Schedule** adds one every day at 06:00 in the workspace's zone; **Every** has **Hour**, **Day**, **Week**, **Month**, **Cron**; **On** with a button per day and **Weekdays**; **At**; a time zone | CO/screens/ScheduleForm.tsx:443, 487; seen in the run | writer, walked 2026-12-10 | holds |
| **Hour** reads "Every hour at :00"; the line on top "Runs every hour at :00, UTC." and **Next:** lists the next runs | CO/pipelines/WhenItRuns.tsx:393; seen in the run | writer, walked 2026-12-10 | holds |
| A schedule's **⋯** has **Duplicate** and **Remove**; at most 10 ways to start | seen in the run; `content/console/reference/screens/build/model-editor.md` (When it runs) | writer, walked 2026-12-10 | holds |
| **Also run when … change** names the tables the SQL reads; "After 1 minute without a change, or 10 minutes at most", each number editable | CO/pipelines/WhenItRuns.tsx:651, 672; seen in the run (spinbuttons "Minutes without a change=1", "Minutes at most=10") | writer, walked 2026-12-10 | holds |
| **If it falls behind**: "Call it stale after" a number and **hours** or **days**; "Not set: it is never called stale." | CO/pipelines/WhenItRuns.tsx:691, 721 | writer, walked 2026-12-10 | holds |
| Where the alert goes: "Nobody is alerted yet · Set where alerts go" (or the workspace's alert setting), a link; no alert key on the model | CO/pipelines/ModelRail.tsx:771-773; seen in the run (the instance has no alert destination) | writer, walked 2026-12-10 | holds |
| The rail after Done: "Every hour at :00, UTC", "Stale after 2 hours without a good run", "Runs when invoices or clinics change, after 1 minute without a change" | seen in the run; CO/pipelines/ModelRail.tsx:759, 797 | writer, walked 2026-12-10 | holds |
| The popover's foot says "Writes triggers · freshness" | CO/pipelines/ModelEditors.tsx:15; seen in the run | writer, walked 2026-12-10 | holds |
| Triggers in a dev workspace are paused: "Paused by the workspace · Resume"; a run by hand still works | CO/pipelines/WhenItRuns.tsx:375; seen in the run (a hand run of a paused model ran) | writer, walked 2026-12-10 | holds |
| Deploy dialog: "It changes when it runs." | seen in the run | writer, walked 2026-12-10 | holds |
| The pipeline page: **Run ▾** on the panel's footer; choices **Run this model**, **Run what it reads, then it**, **Run it and what reads it** with their lines ("Rewrites its whole table, about 139 rows", "It reads no other model, so it runs alone", "This one, then revenue/clinic_summary") | CO/pipelines/ModelRun.tsx:30-34; CO/pipelines/runWords.ts:64, 71; seen in the run | writer, walked 2026-12-10 | holds |
| The heading's **Run ▾** has **Run the pipeline**, "2 models, revenue/daily_by_clinic first" | CO/pipelines/ModelRun.tsx:34; seen in the run | writer, walked 2026-12-10 | holds |
| A window lists each model with what it rewrites; **Run 2 models**; "Started a run of N models." with **Open the run** | CO/pipelines/ModelRun.tsx:154; seen in the run (a run of `revenue/daily_by_clinic` and `revenue/clinic_summary`) | writer, walked 2026-12-10 | holds |
| "A run runs what is deployed. Your draft runs once it is deployed." | CO/pipelines/ModelRun.tsx:58, 257 | writer, walked 2026-12-10 | holds |
| "Run from here to…" is not in the console; the CLI has `--to` | seen in the run (menus list three choices); `develop/how-to/pipelines/run-models-from-the-cli.md` (`--to`) | writer, walked 2026-12-10 | holds |
| Runs: **Kind** **Models**; a row opens a panel with **Asked for**, **Started**, **Finished**, **Started by**, **Version**; **Open full view** | CO/screens/Runs.tsx:1262-1379; seen in the run | writer, walked 2026-12-10 | holds |
| 2 model runs at once until a tenant admin sets 1 to 10; "Queued: it starts when the workspace runs fewer models than it may at once." | CO/pipelines/PipelineRunPage.tsx:797; CO/Environments.test.tsx:492 (Model runs at once); carried from the 0.10 record | writer, walked 2026-12-10 | holds |
| Fernhill's `revenue/daily_by_clinic` has two schedules (`0 * * * *` and `30 6 * * 1-5`, America/Los_Angeles) and `freshness.withinSeconds: 7200` | examples/fernhill/platform/revenue/daily_by_clinic.model.yaml:triggers, freshness | writer, walked 2026-12-10 | holds |
