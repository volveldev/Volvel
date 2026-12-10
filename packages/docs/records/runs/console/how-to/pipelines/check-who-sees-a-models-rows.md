# Run log: console/how-to/pipelines/check-who-sees-a-models-rows (0.12.2)

- Instance `http://localhost:8686`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `59ff3e24` (branch build/686-pipelines-docs) plus its uncommitted changes, 2026-12-10. Playwright, Chromium, 1440 x 900, light. Signed in as Maya Brooks (tenant admin) in Fernhill Sandbox (dev workspace).
- The walk used a pipeline `docswalk` where a page says `revenue` and a model of its own, because `revenue` holds Fernhill's models, which other work reads. The models were `docswalk/paid_by_clinic`, `docswalk/daily_by_clinic` and a draft `docswalk/visits_by_clinic`. At the end the pipeline was removed with **Remove…** and the removal deployed, choosing only its models' drafts (two retired tables, 142 rows, are kept as the review says). Nothing in `revenue/*`, `vetbase/*`, `supplies/*` or `practice/*` was changed or deployed.

## Seen

1. `revenue/daily_by_clinic` (repository, read only), **Access** tab: "Who sees rows" with the cards **Anyone who can read data** ("Every row, to everyone with data:read."), **Rules decide** ("A reader sees the rows a rule lets them."), **Only the all-rows permission** ("Nobody else sees any row."); the rule "A reader sees a row when its [clinic] [is] [one of] [their groups]" with the column choices `clinic`, `invoices`, `billed_cents`, `paid_cents` and "day — a date: a rule tests text, IDs, whole numbers or choices"; "northside · 49 rows", "riverside · 49 rows", "hilltop · 41 rows"; **Check as**; "`invoices` has its own rules, but this table keeps every row it builds. These rules are what protect them here."; "Nobody writes to it but the model. People with the all-rows permission see every row."; "Writes rules".
2. **Check as** listed people ("Jess Morgan · Front desk, northside", "Omar Haddad · Front desk, riverside", "Lena Fischer · Front desk, hilltop", George Lewis, George Green, Maya Hughes) and groups (Front desk, hilltop, northside, riverside, Billing, Practice managers). Jess Morgan: "sees 1 of 3 clinics, 49 of 139 rows."
3. `docswalk/daily_by_clinic`: **Rules decide** gave "No rule yet: nobody but the all-rows permission sees a row." with **Rule**, **or start from** and the suggestion "clinic is one of their groups"; after a reload with no rule, the choice was not kept (the tab showed **Anyone who can read data** again). The suggestion made the sentence rule; the rail said "A reader sees a row when its clinic is one of their groups."; the tab said "Changed in the draft. Deployed: Everyone who can read data sees every row."
4. **Deploy draft**: "It changes its tests and who sees its rows." (it also had a test change). After **Run**, **Check as** Jess Morgan: "sees 1 of 3 clinics, 49 of 139 rows."

## What the page got wrong

- Nothing from an earlier version: the page is new. The first draft promised a paragraph about the groups' row counts under the sentence, and a "last built" remark for Check as; neither was in the walk and both were taken out.

## Not run

- **or start from** with other columns, an attribute or **equal to** rules, **+ Rule**'s blank rule, a rule's **⋯**.
- Check as as a group; the states "Run it once to check who sees which rows.", "Fix the rule above to check it." and a refusal without `data_all:read`.
- **Only the all-rows permission** on a model.
- The warning with **Start from invoices' rules**.
- Fixed groups, fixed values and "is not" rules are not in 0.12.2 and are not on the page.
