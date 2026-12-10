# Run log: console/how-to/pipelines/set-when-a-model-runs (0.12.2)

- Instance `http://localhost:8686`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `59ff3e24` (branch build/686-pipelines-docs) plus its uncommitted changes, 2026-12-10. Playwright, Chromium, 1440 x 900, light. Signed in as Maya Brooks (tenant admin) in Fernhill Sandbox (dev workspace).
- The walk used a pipeline `docswalk` where a page says `revenue` and a model of its own, because `revenue` holds Fernhill's models, which other work reads. The models were `docswalk/paid_by_clinic`, `docswalk/daily_by_clinic` and a draft `docswalk/visits_by_clinic`. At the end the pipeline was removed with **Remove…** and the removal deployed, choosing only its models' drafts (two retired tables, 142 rows, are kept as the review says). Nothing in `revenue/*`, `vetbase/*`, `supplies/*` or `practice/*` was changed or deployed.

## Seen

1. `docswalk/paid_by_clinic`, the rail's **When it runs** "Only when someone presses Run", "Stale after Not set", "Set", "Not started when invoices or clinics change". Its button opened the popover **When it runs**: "Runs only when someone presses Run.", **Schedules** "No schedule.", **Schedule**, "Also run when invoices or clinics change", **If it falls behind** "Call it stale after [ ] hours days without a good run.", "Not set: it is never called stale.", "Writes triggers · freshness", **Done**.
2. **Schedule** added "Every day at 06:00" with **Every** (**Hour**, **Day**, **Week**, **Month**, **Cron**), **On** (M T W T F S S, **Weekdays**), **At**, **Time zone**; the line said "Runs every day at 06:00, UTC. Anyone can also press Run." and **Next:** listed three days. **Hour** changed it to "Every hour at :00" with "At [ ] : [ ] past the hour"; the line said "Runs every hour at :00, UTC." with **Next:** 19:00, 20:00, 21:00 and "…" and the next 06:00. Its **⋯** (labeled "More for Every day at 06:00") had **Duplicate** and **Remove**.
3. **Also run when invoices or clinics change** on: "After [1] minute without a change, or [10] minutes at most." and the line "…, and when invoices or clinics change."
4. "Call it stale after" 2 hours: "…without a good run," then "Nobody is alerted yet · Set where alerts go" (the instance has no alert destination).
5. **Done**: the rail said "Every hour at :00, UTC", "Paused by the workspace · Resume", "Stale after 2 hours without a good run", "Nobody is alerted yet · Set where alerts go", "Runs when invoices or clinics change, after 1 minute without a change". The popover also said "Paused by the workspace · Resume" and "Once resumed:" before the next runs.
6. **Deploy draft**: "It changes when it runs." **Deploy**; the pipeline's page then said "Every hour at :00 · When invoices, clinics change" and **Paused** (the dev workspace's triggers start paused).
7. The pipeline `revenue`'s page: the card of `revenue/daily_by_clinic` opened a panel with **How it works**, **Lineage** (Reads `invoices`, `clinics`; Read by `revenue/clinic_summary`), **Columns**, **Open model**, **Run**. The panel's **Run ▾** listed **Run this model** ("Rewrites its whole table, about 139 rows"), **Run what it reads, then it** ("It reads no other model, so it runs alone"), **Run it and what reads it** ("This one, then revenue/clinic_summary"). The heading's **Run ▾** listed **Run the pipeline** ("2 models, revenue/daily_by_clinic first") only. **Run it and what reads it**: the window listed "revenue/daily_by_clinic Rewrites its whole table, about 139 rows." and "revenue/clinic_summary Rewrites its whole table, about 3 rows.", **Cancel**, **Run 2 models**; pressed, it started the run. **Operate > Runs** listed it, **Succeeded**, **By hand**.
8. The editor's **Run** (button "Run docswalk/paid_by_clinic"): the same three choices ("No model reads it, so it runs alone"); **Run this model** opened a window "docswalk/paid_by_clinic Rewrites its whole table." with **Cancel** and **Run**.

## What the page got wrong

- The old page said **+ Schedule**, **How often**-style fields and "Run from here to…"; the screens now have **Schedule**, **Every**, **On**, **At** and no **Run from here to…**. Rewritten.
- It said **Run** at the panel's foot opens a menu with **Run it and what reads it** etc. The control is **Run ▾**; the names are as above.

## Not run

- **Cron** and **Month**, a second schedule, **Duplicate** and **Remove** of a deployed schedule (**Remove** was pressed on a draft schedule only).
- Whether the schedule fires: the workspace's triggers are paused.
- The alert destination set to something: the instance has none. "and alerts go to ops-alerts (the workspace's alert setting) · Change" is from the reference page and `ModelRail.tsx`.
- Pausing and resuming a model or a pipeline; **Model runs at once**.
- A schedule the scheduler refuses; a skipped paused model; "A run of the model is already waiting to start."
- **Open full view** of a run was walked in the log of "Find out why a run failed".
