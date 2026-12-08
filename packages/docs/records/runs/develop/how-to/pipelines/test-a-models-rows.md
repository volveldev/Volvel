# Run log: develop/how-to/pipelines/test-a-models-rows.md

- Instance: a throwaway one at http://localhost:8629, built from the branch of #629 (on `28ec096a`), seeded by `examples/fernhill/setup/setup.mjs`. The CLI was the branch's, as Maya Brooks with an API key of her own, run in `examples/fernhill`, `--tenant fernhill --workspace sandbox`.
- The seed had already deployed `vetbase/daily_visits` with the test. To follow the page from the start, the test was taken out of the file and the repository deployed first. The seed makes eleven resources in the sandbox in the console, which a deploy of the repository would delete; they were let go with `--allow-delete`, as this instance was thrown away after.

## The steps as followed

1. Added the test as the page shows it.
2. `volvel build`: the build listed `model      vetbase/daily_visits` and wrote the bundle. With `from this join visitz on true` in the test's SQL, it failed with the line the page shows, at `55:26`, the place of `visitz` in the file. Put back.
3. `volvel deploy --preview`, then `volvel deploy`: the review's three lines the page shows, `(changed: tests)`.
4. `volvel run vetbase/daily_visits`: `succeeded. 44 inserted, 0 updated, 44 deleted. Read day from 2023-06-01 to 2026-12-09. Highest kept: 2023-06-29.`, then `Succeeded.`
5. The rule turned round (`where completed < visits`), deployed and run: the lines the page shows under **The result**, 6 rows of June 2023, exit 1. The whole table breaks the turned-round rule in 322 rows (the walk's console model over the same table counted them), so the test saw only the run's window. Put back, deployed and run again: `succeeded`.

## The console's steps

- In the sandbox, in a console model `walk/visit_check` over `vetbase/daily_visits`: **Add a test** by the keyboard, **Test** set to **A rule in SQL** by typing its first letter, **Name** and **What it means** by Tab, the SQL typed in the editor. A table that is not there (`nowhere`) was marked while typing, and the alert under **Tests** said so; with a SQL the check takes, no alert. Saved with Ctrl+S, the draft kept the test after a reload. Ctrl+M and then Tab left the editor.
- Deployed and run, the run failed `tests failed` with 322 rows; its page showed the test's name, what it means, **Failed** `322 rows`, **The rule's SQL**, and the first 20 rows in the SELECT's columns' order. The table's rows were the ones of the run before.

## Not run

- The refusals of a test that writes, calls `pg_sleep` or `set_config`, takes `$1`, reads no `this`, or names the model by its path: read from `packages/sql/src/models.ts` and asserted in `packages/sql/src/models.test.ts`. The deploy's "Postgres cannot run the test" was seen on the instance once, by chance: the editor's completion had turned `visits` into `visit_requests`, and the deploy said `column "visit_requests" does not exist`.
