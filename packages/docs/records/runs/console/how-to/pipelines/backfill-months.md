# Run log: console/how-to/pipelines/backfill-months (0.12.2)

- Instance `http://localhost:8686`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `59ff3e24` (branch build/686-pipelines-docs) plus its uncommitted changes, 2026-12-10. Playwright, Chromium, 1440 x 900, light. Signed in as Maya Brooks (tenant admin) in Fernhill Sandbox (dev workspace).
- The walk used a pipeline `docswalk` where a page says `revenue` and a model of its own, because `revenue` holds Fernhill's models, which other work reads. The models were `docswalk/paid_by_clinic`, `docswalk/daily_by_clinic` and a draft `docswalk/visits_by_clinic`. At the end the pipeline was removed with **Remove…** and the removal deployed, choosing only its models' drafts (two retired tables, 142 rows, are kept as the review says). Nothing in `revenue/*`, `vetbase/*`, `supplies/*` or `practice/*` was changed or deployed.

## Seen

1. `vetbase/daily_visits` (repository, deployed), the header's **Backfill…** opened the sheet **Backfill vetbase/daily_visits**: "Runs the model again over months you pick, oldest first.", **MONTHS** with the quick picks **This month**, **Last 3 months**, **Every month with rows**, "Arrows move, Space picks or lets go, and Shift with an arrow picks every cell on the way.", a grid from 2019 with J F M A M J J A S O N D, "It's stored by month, so you pick whole months; click or drag. Months are in UTC.", **ALSO** "Rebuild what reads it, after · nothing reads it", **WHAT IT WILL DO**, "Last backfill: May 2023, 53 rows", **Cancel**, **Backfill N months**.
2. **Last 3 months**: October 2026, November 2026, December 2026 ("so far"), each "no rows yet"; the button **Backfill 3 months**; the note "Each month is rewritten whole; other months aren't touched. If one fails, the next waits, and Retry starts from it."
3. Cells for March 2023 and May 2023 clicked: "Backfill 1 of 2 / 1 March 2023 ≈ 42 rows", "Backfill 2 of 2 / 2 May 2023 ≈ 53 rows" and "The picks that don't follow one another are 2 backfills, started in order; each waits for the one before."; **Backfill 2 months**.
4. March clicked again (let go): one line "May 2023 ≈ 53 rows", **Backfill 1 month**. **Backfill 1 month** pressed: the sheet closed; after a few seconds **Operate > Runs** listed "vetbase/daily_visits … Backfill, 1 to 31 May 2023, by month", **Succeeded**, **By hand**. (The run rewrote May 2023 of Fernhill's `vetbase/daily_visits` with the same rows; nothing was deployed.)
5. The model's menu **Run ▾**: **Run this model** ("Rewrites Jun 1, 2023 to now, about 106 rows"), **Run what it reads, then it** ("vetbase/visits first, then this one"), **Run it and what reads it** ("No model reads it, so it runs alone"). (**Backfill…** is a separate button on the header.)

## What the page got wrong

- The toast "Started a backfill of vetbase/daily_visits, 1 month." was not caught in the run (the screenshot script read only the page's status region). It is from `Backfill.tsx:317`.
- The first draft said a paused model is run by a backfill; the sentence was not seen and was removed.

## Not run

- Dragging, Shift-click and the keyboard picks; **Clear**; the weeks and days grids; **Each run reads**.
- **Rebuild what reads it, after** ticked, on a model something reads.
- A refusal ("Only a model that reads by a date can be backfilled.", without `model_run:write`), a failed run in the plan, and "No rows yet: run it first, or pick what to fill."
- The entries from the pipeline page and the derived table's Partitions tab.
- The phone and the dark theme.
