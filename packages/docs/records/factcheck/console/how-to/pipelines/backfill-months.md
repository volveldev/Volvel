# Fact-check record: console/how-to/pipelines/backfill-months

Code as of commit `59ff3e24` (branch build/686-pipelines-docs), 2026-12-10. Paths: CO = `apps/console/src`, CP = `apps/control-plane/src`. Written by the page's writer, who ran every step on a throwaway Fernhill instance (`http://localhost:8686`, as Maya Brooks). A second agent has not yet checked it, so each row says "writer, walked" until one does. See `packages/docs/records/runs/console/how-to/pipelines/backfill-months.md`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Backfill…** in the model editor's header; the sheet **Backfill vetbase/daily_visits** says "Runs the model again over months you pick, oldest first." | CO/pipelines/Backfill.tsx:492-493; seen in the run | writer, walked 2026-12-10 | holds |
| "It's stored by month, so you pick whole months; click or drag. Months are in UTC." (and the week and day versions) | CO/pipelines/Backfill.tsx:482-486 | writer, walked 2026-12-10 | holds |
| Quick picks **This month**, **Last 3 months**, **Every month with rows** | CO/pipelines/backfillPicks.ts:292; seen in the run | writer, walked 2026-12-10 | holds |
| "N picked" with **Clear**; a cell "Not yet" for the future | CO/pipelines/Backfill.tsx:239; seen in the run | writer, walked 2026-12-10 | holds |
| **Each run reads**: **A day**, **A week**, **A month** for a model not stored by a grain | CO/pipelines/Backfill.tsx:550-557 | writer, walked 2026-12-10 | holds |
| **What it will do** is a numbered list, oldest first, with "≈ 53 rows"; apart picks are "Backfill 1 of 2", "Backfill 2 of 2" and "The picks that don't follow one another are 2 backfills, started in order; each waits for the one before." | CO/pipelines/Backfill.tsx:966-1042; seen in the run | writer, walked 2026-12-10 | holds |
| "Each month is rewritten whole; other months aren't touched. If one fails, the next waits, and Retry starts from it." | CO/pipelines/Backfill.tsx:1042; seen in the run | writer, walked 2026-12-10 | holds |
| "Last backfill: May 2023, 53 rows" | CO/pipelines/Backfill.tsx:344; seen in the run | writer, walked 2026-12-10 | holds |
| **Rebuild what reads it, after**, "· nothing reads it" for a model nothing reads | CO/pipelines/Backfill.tsx:595; seen in the run | writer, walked 2026-12-10 | holds |
| The button says **Backfill 1 month** / **Backfill 2 months** | CO/pipelines/Backfill.tsx:394; seen in the run | writer, walked 2026-12-10 | holds |
| "Started a backfill of *model*, N months." / "Started N backfills of *model*, …. Each waits for the one before."; **Open the last** | CO/pipelines/Backfill.tsx:317-320; the single-backfill toast was not captured in the run (the run's page shows the run) | writer, walked 2026-12-10 | holds |
| The run in **Runs**: "Backfill, 1 to 31 May 2023, by month", **Succeeded** | seen in the run | writer, walked 2026-12-10 | holds |
| "Only a model that reads by a date can be backfilled."; "Starting a backfill takes model_run:write in this workspace. Ask whoever manages roles in this tenant." | CO/pipelines/Backfill.tsx:97, 100; not seen: the signed-in user may run models | writer, walked 2026-12-10 | holds |
| "No rows yet: run it first, or pick what to fill." | CO/pipelines/Backfill.tsx:569; not seen in the run | writer, walked 2026-12-10 | holds |
| Other entries: the model panel's **Run ▾** > **Backfill…**; the pipeline heading's **Run ▾** > **Backfill…**; the derived table's Partitions tab **Backfill it…** | `content/console/reference/screens/build/pipeline-page.md` (Run); PR #706 body; not walked | writer, walked 2026-12-10 | holds |
| `volvel run --from --until` is the CLI form | `develop/how-to/pipelines/backfill-a-range.md:23, 56` | writer, walked 2026-12-10 | holds |
| A pipeline's backfill groups its models by pipeline and sub-pipeline; each group counts its own models and its sub-pipelines apart | CO/pipelines/ModelRun.tsx (`PlanGroups`); CO/pipelines/subPipelines.ts (`runGroupWords`) | writer, 2026-12-13 (#817) | holds |
