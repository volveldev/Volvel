# Fact-check record: console/how-to/pipelines/test-a-model

Code as of commit `59ff3e24` (branch build/686-pipelines-docs), 2026-12-10. Paths: CO = `apps/console/src`, CP = `apps/control-plane/src`. Written by the page's writer, who ran every step on a throwaway Fernhill instance (`http://localhost:8686`, as Maya Brooks). A second agent has not yet checked it, so each row says "writer, walked" until one does. See `packages/docs/records/runs/console/how-to/pipelines/test-a-model.md`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The Tests tab says "Checked after a run writes and before its rows are kept. A failing test keeps the rows from before." | CO/pipelines/ModelTests.tsx:1056 | writer, walked 2026-12-10 | holds |
| **Add a test** menu: **Not empty** (a column), **Unique** (columns), **One of** (a list), **Points to** (a table), **SQL** (a query); at most 50 tests | CO/pipelines/testWords.tsx:16; CO/pipelines/ModelTests.tsx:850; seen in the run | writer, walked 2026-12-10 | holds |
| The SQL form: "New test: rows the query returns break it", **Name**, **Says**, a SELECT of the rows that break it, from `this`; the starting text is `select * from this where false` | CO/pipelines/ModelTests.tsx:390; seen in the run | writer, walked 2026-12-10 | holds |
| **Try it** on the preview: "On the preview: 0 rows break it", "133 rows break it · Show them"; needs a preview | CO/pipelines/ModelTests.tsx:294-320; seen in the run | writer, walked 2026-12-10 | holds |
| **Add test** adds without a try; the test is marked **Draft** and says "Not run yet" | CO/pipelines/ModelTests.tsx:679; CO/kit/pipelines.tsx:583; seen in the run | writer, walked 2026-12-10 | holds |
| **Not empty** reads "day is never empty"; **Unique** reads "Each day + clinic appears once" and "the key already makes this true"; **One of** lists the preview's values with row counts and "Add values"; **Points to** has "Points to a row of" and "By its column" (left empty `id`) and reads "clinic is the code of a row of clinics" | CO/pipelines/model.ts:445; CO/pipelines/ModelTests.tsx:581, 606, 620, 915; CO/pipelines/testWords.tsx:86; seen in the run | writer, walked 2026-12-10 | holds |
| A test on one column says "also on the Columns tab" | CO/pipelines/ModelTests.tsx:916; seen in the run | writer, walked 2026-12-10 | holds |
| **Run tests on the preview** tries every test and says each result under its last run's | CO/pipelines/ModelTests.tsx:8, 874; seen in the run | writer, walked 2026-12-10 | holds |
| After a deploy and a run the tests say "Passed at …"; the rail's **Tests** says "5 tests passed at …" | seen in the run | writer, walked 2026-12-10 | holds |
| A failing test: "Failed at … · 133 rows broke it · Show the rows"; the rail says "1 of 6 tests failed at …: its rows were not kept" | CO/pipelines/ModelTests.tsx:937; seen in the run | writer, walked 2026-12-10 | holds |
| A model that merges tests only the rows the run added or changed, and a run that wrote no row passes | `develop/reference/pipelines/models-in-detail.md` (Tests); seen in the run (a failing SQL test passed on the next run of a merge model, and failed after the model was set to rebuild the whole table) | writer, walked 2026-12-10 | holds |
| The YAML keys: `not_null`, `unique`, `accepted_values`, `references` (`column`, `table`, `to`), `sql` (`name`, `description`, `sql`) | `develop/reference/pipelines/models-in-detail.md` (Tests); examples/fernhill/platform/revenue/daily_by_clinic.model.yaml:tests | writer, walked 2026-12-10 | holds |
| "Writes tests" at the foot | CO/pipelines/ModelEditors.tsx:15; seen in the run | writer, walked 2026-12-10 | holds |
| `revenue/daily_by_clinic` already holds `paid_not_over_billed` | examples/fernhill/platform/revenue/daily_by_clinic.model.yaml; seen in the run | writer, walked 2026-12-10 | holds |
