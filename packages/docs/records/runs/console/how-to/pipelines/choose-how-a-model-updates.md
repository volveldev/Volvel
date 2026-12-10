# Run log: console/how-to/pipelines/choose-how-a-model-updates (0.12.2)

- Instance `http://localhost:8686`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `59ff3e24` (branch build/686-pipelines-docs) plus its uncommitted changes, 2026-12-10. Playwright, Chromium, 1440 x 900, light. Signed in as Maya Brooks (tenant admin) in Fernhill Sandbox (dev workspace).
- The walk used a pipeline `docswalk` where a page says `revenue` and a model of its own, because `revenue` holds Fernhill's models, which other work reads. The models were `docswalk/paid_by_clinic`, `docswalk/daily_by_clinic` and a draft `docswalk/visits_by_clinic`. At the end the pipeline was removed with **Remove…** and the removal deployed, choosing only its models' drafts (two retired tables, 142 rows, are kept as the review says). Nothing in `revenue/*`, `vetbase/*`, `supplies/*` or `practice/*` was changed or deployed.

## Seen

1. `docswalk/paid_by_clinic`: the rail's **How it updates** "Rebuilds the whole table." with "Reads every row of its inputs each run. Not stored by date." Pressing the sentence (the button named "How it updates") opened the popover **How each run updates its table** with "The next run reads every row of its inputs and replaces every row of its table." and the five options, "Takes effect on the next run. Old rows aren't rewritten; Backfill does that.", "Writes writeMode · mergeKey · history · incremental · partition · keep", **Done**.
2. **Update rows by key**: **Key** with the buttons `clinic`, `paid_invoices`, `paid_cents` (each a toggle with `aria-pressed`), **Each run reads** (**Every row**, **Only rows newer than…**), **Store by** (**Nothing**, **Day**, **Week**, **Month**) with "Pick Rewrite recent days or a By column first." Before a key: "A merge needs a key: the columns that say which row a row of the SELECT is, as `mergeKey: [day, region]`." and "Pick the columns that say which row a row is."
3. `clinic` pressed, **Done**: the rail said "Updates rows by clinic." **File** showed `writeMode: merge` and `mergeKey: [clinic]`. Choosing **Update rows by key** with `day` and `clinic` on `docswalk/daily_by_clinic` gave "Updates rows by day + clinic."
4. **Rewrite recent days** showed **By** (the columns), **Look back** (a number and **minutes/hours/days/weeks**), "Only date and time columns are offered. Rows with no day are read only by a full rebuild.", **Store by**; moving from a key to it said "Took out its key clinic. Picking the option again puts it back."; **Add new rows** said "Took out its key clinic, reading only rows newer than its newest clinic. Picking the option again puts it back."
5. **Keep every version** showed **Key**, **Each run reads**, **By**, **Look back**, "Opens a version when these change" ("Left empty: any column but the key."), **Dated by** ("The time of each run"), **A key no longer given** (**Close its version**, **Keep it current**), "Volvel adds valid_from, valid_to and is_current to every row."
6. Read-only popover of `vetbase/daily_visits` (a repository model): the bar and **Take over…**, the live line "The next run rewrites Jun 1, 2023 to now: the whole month that holds Jun 27, 2023, 2 days before the newest day it has, Jun 29, 2023. Older months stay.", **By** listing `day · date` and the others "· text, needs a date", **Look back** in days or weeks, "Partitions are months in UTC.", **Delete months older than** "off".
7. The page's own change (**Update rows by key**, key `clinic`) was deployed with **Deploy draft** > **Deploy**. Setting `docswalk/daily_by_clinic` to **Rebuild the whole table** and deploying made its next run test every row (see the test page's log).

## What the page got wrong

- Two clicks on `day` and `clinic` in quick succession, sent by the script with no wait, left only `day` in the key; with a wait each registered. A person does not click that fast. Noted in the report as a possible race.

## Not run

- **Each run reads** > **Only rows newer than…** and **Rewrite recent days** with a chosen **By** on a model of the walk's own: only seen read only on `vetbase/daily_visits`.
- **Keep every version** was opened but not deployed.
- The sheet at under 1,280 px and the phone screen.
