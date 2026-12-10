# Run log: console/how-to/pipelines/describe-a-models-columns (0.12.2)

- Instance `http://localhost:8686`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `59ff3e24` (branch build/686-pipelines-docs) plus its uncommitted changes, 2026-12-10. Playwright, Chromium, 1440 x 900, light. Signed in as Maya Brooks (tenant admin) in Fernhill Sandbox (dev workspace).
- The walk used a pipeline `docswalk` where a page says `revenue` and a model of its own, because `revenue` holds Fernhill's models, which other work reads. The models were `docswalk/paid_by_clinic`, `docswalk/daily_by_clinic` and a draft `docswalk/visits_by_clinic`. At the end the pipeline was removed with **Remove…** and the removal deployed, choosing only its models' drafts (two retired tables, 142 rows, are kept as the review says). Nothing in `revenue/*`, `vetbase/*`, `supplies/*` or `practice/*` was changed or deployed.

## Seen

1. `docswalk/paid_by_clinic`, **Columns** tab before a preview: types "—" and the strip "Preview to see each column's type."; after **Preview**: `clinic` text, `paid_invoices` and `paid_cents` number (integer after a run). Row controls: "Say what one row of it holds: clinic" (and the others), "Add a test on clinic", the checkboxes "Look rows up by paid_invoices fast", "Look rows up by paid_cents fast" (none for `clinic`, the key), the radios "Show a row as clinic", "Show a row as paid_invoices: not text", "Show a row as paid_cents: not text". The foot: "Volvel adds id, created_at and updated_at. Types come from the SQL; cast a column there to change it." and "Writes columns · display · indexes · tests".
2. The description of `clinic` typed ("The clinic's code: northside, riverside or hilltop.") and kept with Enter; the rail said "3 columns, 1 described" and the tab "1 of 3 described".
3. **Look up fast** on `paid_cents`: **File** showed `indexes:` with `- - paid_cents`.
4. **Add a test on clinic** offered **Not empty**, **Unique**, **One of**; **Not empty** opened "New test: a column that is never empty" with the column set, **Try it**, **Cancel**, **Add test**; after **Add test** the row of `clinic` showed the chip **Not empty**; **File** showed `tests: - type: not_null, column: clinic`.
5. `revenue/daily_by_clinic` (read only): descriptions for `day`, `clinic`, `billed_cents`, `paid_cents`; `invoices` "Not described"; **Tests** chips "Not empty", "One of 3"; **Access** "rule" on `clinic`; **Shown as** on `clinic`.
6. **Deploy draft** > **Deploy** deployed all of it.

## What the page got wrong

- The first draft said a description "shows wherever the column does"; nothing in the walk shows that, so the sentence was taken out.

## Not run

- The **×** beside **Shown as** (back to the default), the **Shown as** radio on a model of the walk's own.
- A `uuid` column's **Type** menu (`references`): no Fernhill model has a `uuid` column.
- "Not in the SQL · Remove", and "Looked up fast together" on a model of the walk's own (Fernhill's models have no multi-column index).
- The phone cards.
