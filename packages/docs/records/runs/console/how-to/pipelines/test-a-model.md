# Run log: console/how-to/pipelines/test-a-model (0.12.2)

- Instance `http://localhost:8686`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `59ff3e24` (branch build/686-pipelines-docs) plus its uncommitted changes, 2026-12-10. Playwright, Chromium, 1440 x 900, light. Signed in as Maya Brooks (tenant admin) in Fernhill Sandbox (dev workspace).
- The walk used a pipeline `docswalk` where a page says `revenue` and a model of its own, because `revenue` holds Fernhill's models, which other work reads. The models were `docswalk/paid_by_clinic`, `docswalk/daily_by_clinic` and a draft `docswalk/visits_by_clinic`. At the end the pipeline was removed with **Remove…** and the removal deployed, choosing only its models' drafts (two retired tables, 142 rows, are kept as the review says). Nothing in `revenue/*`, `vetbase/*`, `supplies/*` or `practice/*` was changed or deployed.

## Seen

1. `docswalk/daily_by_clinic` (the SQL of Fernhill's `revenue/daily_by_clinic`, key `day` + `clinic`): **Tests** tab "Checked after a run writes and before its rows are kept. A failing test keeps the rows from before." and, with no test yet (seen on `docswalk/paid_by_clinic`), "No tests yet. A test keeps bad rows out:" with **Test**.
2. The add control (labeled "Add a test") offered **Not empty** "a column", **Unique** "columns", **One of** "a list", **Points to** "a table", **SQL** "a query". **SQL** opened "New test: rows the query returns break it", **Try it**, **Name**, **Says**, the SELECT `select * from this where false`, "this is the rows the run just wrote; another table is named by its path.", **Cancel**, **Add test**, "Writes tests".
3. Name `paid_not_over_billed`, Says "A day's paid cents are never more than its billed cents.", the SQL typed; after **Preview**, **Try it** said "On the preview: 0 rows break it". **Add test**: the test showed **Draft**, "paid_not_over_billed · Not run yet", **SQL**.
4. A second SQL test `no_big_days` (`billed_cents > 100000`): **Try it** said "On the preview: 133 rows break it · Show them"; **Show them** listed the rows (day, clinic, billed_cents).
5. **Not empty** (column `day`), **Unique** (both columns; the columns control is a multi-pick), **One of** (`clinic`: the preview's values with "northside 38 rows", "riverside 35 rows", "hilltop 27 rows", "Add values", "Choose or type at least one value."; the date `day` is "Not offered"), **Points to** (`clinic`, `clinics`, **By its column** `code`; with `code` empty it defaults to `id` and **Try it**/**Run tests on the preview** said 139 rows break it). The list read "day is never empty", "Each day + clinic appears once" ("the key already makes this true"), "clinic is northside, riverside or hilltop", "clinic is the code of a row of clinics", each with "also on the Columns tab" where it fits.
6. **Run tests on the preview**: each test said "On the preview: 0 rows break it" or "no value appears twice", and "On the preview: over the rows you can see, and the whole result. A run reads every row."
7. **Deploy draft** ("It changes its tests.") and **Run**: "Passed at 11:39" on each of the 5 tests, the rail's "5 tests passed at 11:39".
8. A failing run: with `no_big_days` added and the model on **Update rows by key**, the next run changed no row and the tests passed; with the model set to **Rebuild the whole table** the next run said, on the Tests tab, "No day bills more than 100,000 cents. no_big_days · Failed at 11:43 · 133 rows broke it · Show the rows", and the rail "1 of 6 tests failed at 11:43: its rows were not kept".
9. Each test's **⋯** (labeled "More for the test …") had **Edit**, **Duplicate**, **Remove**.

## What the page got wrong

- The first draft said **Points to** takes only a table and offered the sentence "`clinic` is a row of clinics". Without `code` in **By its column** the test breaks on every row; the page now says to type `code`, and quotes the sentence the screen gives.
- It said **+ Test**; the control's accessible name is "Add a test" and its label is a plus and **Test**.

## Not run

- **Edit**, **Duplicate** and **Remove** (with the toast's **Undo**) on a deployed test: only the **Remove** menu was pressed on a draft test.
- The 50-test limit; a test written in SQL that Postgres refuses.
- Fernhill's `revenue/daily_by_clinic` was read, not changed: its four tests passed at the instance's last run.
