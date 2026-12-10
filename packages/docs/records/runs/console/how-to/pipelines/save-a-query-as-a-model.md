# Run log: console/how-to/pipelines/save-a-query-as-a-model (0.12.2)

- Instance `http://localhost:8686`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `59ff3e24` (branch build/686-pipelines-docs) plus its uncommitted changes, 2026-12-10. Playwright, Chromium, 1440 x 900, light. Signed in as Maya Brooks (tenant admin) in Fernhill Sandbox (dev workspace).
- The walk used a pipeline `docswalk` where a page says `revenue` and a model of its own, because `revenue` holds Fernhill's models, which other work reads. The models were `docswalk/paid_by_clinic`, `docswalk/daily_by_clinic` and a draft `docswalk/visits_by_clinic`. At the end the pipeline was removed with **Remove…** and the removal deployed, choosing only its models' drafts (two retired tables, 142 rows, are kept as the review says). Nothing in `revenue/*`, `vetbase/*`, `supplies/*` or `practice/*` was changed or deployed.

## Seen

1. **Data > Queries**: a new query typed (`select clinic, sum(visits) as visits from "vetbase/daily_visits" group by clinic`). **Save** (a button with an arrow) opened a menu: **Save query…** "Keep it under Saved queries to run again." with Ctrl+S, and **Save as a model…** "Builds a table from it and keeps it current in a pipeline."
2. **Save as a model…**: the dialog **Save as a model** with the SQL read only (numbered line 1), **Pipeline** (docswalk, practice, revenue, supplies, "vetbase · where the table it reads is built", **Not in a pipeline**, **New pipeline…**), **Name** with the prefix `vetbase/`, "The query stays as it is. The model is a copy of its SQL that builds vetbase/… and runs after vetbase/daily_visits.", **Cancel**, **Create draft and open**.
3. Pipeline set to `docswalk`, name `visits_by_clinic`: the note became "… builds docswalk/visits_by_clinic and runs after vetbase/daily_visits." **Create draft and open**: the editor opened at `pipelines/edit/docswalk/visits_by_clinic`. The draft was discarded with the walk's pipeline.

## What the page got wrong

- The first draft showed the **New model** screenshot for this dialog; the picture was taken out, since it is not this dialog.
- It said the name starts as the query's; the walk showed an empty name (the query was unsaved, so it had none). Taken out.

## Not run

- A query with parameters (the menu's refusal) and an empty query ("Write the query first.").
- A taken name; **New pipeline…** from this dialog.
- The guessed pipeline was `vetbase` (the dialog marked it); the model was made in `docswalk` to leave `vetbase` alone.
- The toast "… is made as a draft. The query is as it was." was not captured.
