# Run log: develop/how-to/pipelines/backfill-a-range.md

- Instance and CLI as in [copy-a-data-source-table](copy-a-data-source-table.md): http://localhost:8532 at commit `80398e30`.
- Step 1 and the refusals were run in the tenant `docs-ingest`, workspace `dev`, for `--tenant fernhill --workspace sandbox`, with `vetbase/daily_visits` partitioned by month (the partition page's run). Step 2 was run on Fernhill's own sandbox, after the seed, which deploys the same files.

## The steps as followed

1. `volvel run vetbase/daily_visits --from 2023-03-01 --until 2023-05-31`: the five lines on the page, three slices a month each, exit 0.
2. On Fernhill's sandbox, `volvel run vetbase/visits --from 2023-03-01 --until 2023-03-31 --slice month --downstream`: the four lines on the page, exit 0. With `--slice week` instead: `Could not run vetbase/visits. "vetbase/daily_visits" is partitioned by month, so it is backfilled a month at a time: ask for slice month, or leave the slice out.`, exit 1.
3. The refusals: `practice/clinic_hours --from … --until …` (`… is not incremental …`), `--from` without `--until` (`A backfill needs its last day too …`), `--from … --until … --full-refresh` (`--full-refresh and --from cannot be used together. …`), and `vetbase/daily_visits --slice week` (`… is partitioned by month …`), each exit 1.
4. The seed itself backfills May 2023 of `vetbase/daily_visits` in both workspaces through `POST …/models/run` with `range`; `GET …/pipeline-runs` listed its range as `{ from: 2023-05-01, to: 2023-05-31, slice: month }`.

## Not run

- A slice that fails, and the retry of what failed: read from `.changeset/pipelines-524.md` and `apps/control-plane/src/routes/pipelines.ts` (retry `only`).
- More slices than `BACKFILL_SLICES_MOST`, and a range before what `keep` keeps: read from the code.
- The console's backfill dialog (#530) is not on main yet. The Runs row's words were read from `apps/console/src/pipelines/runs.ts:141-153`.

## After #566 merged (the backfill sheet and `--check`)

- The instance rebuilt with `main`. `volvel run vetbase/daily_visits --from 2023-03-01 --until 2023-05-31 --check` in Fernhill's sandbox printed the two lines on the page, exit 0, and started nothing.
- The sheet: on `vetbase/daily_visits`'s table page, **Backfill…**, **Last month**: the picture `console/backfill-sheet` (the pictures' clock, 2 March 2026, so February 2026), with "It is partitioned by month, so it is backfilled a month at a time, and the range is widened to whole months.", **With what reads it** unticked with "No model reads it, so it is backfilled alone.", and **Backfill 1 slice**. It was not started from the sheet; the backfills of the e2e and of step 1 went through the API and the CLI.
- Walked at 1440, 768 and 390, light and dark (see the pull request).

## Seen, and not changed here

- The sheet's impact line says "This backfill changes 1 table, about 2,300 rows" for one month: the shared impact preview counts the table's rows, while the line under it says the slice rewrites its month. Raised in the pull request.

## Walked again for #686, 2026-12-10

- Instance: a throwaway one at http://localhost:8686 on the branch `build/686-pipelines-docs` (on `7be4f4d5`), Fernhill's sandbox, Maya Brooks, 1440 px, light.
- Opened `pipelines/edit/vetbase/daily_visits`: **Backfill…** is in the header beside **Run**. It opened the side sheet "Backfill vetbase/daily_visits", "Runs the model again over months you pick, oldest first.", with **This month**, **Last 3 months** and **Every month with rows**, a row of months for each year from 2019 to 2026, the legend (**Has rows**, **No rows**, **Picked**, **Last backfill**), "It's stored by month, so you pick whole months; click or drag. Months are in UTC.", **Rebuild what reads it, after** with "· nothing reads it", **What it will do** with "Pick the months to rebuild.", "Last backfill: May 2023, 53 rows", **Cancel** and **Backfill**. **This month** picked one cell and said "1 picked" with **Clear**.
- The page says a model stored by week has a year of weeks with **Previous** and **Next**, and by day a month. Read from `pipelines/Backfill.tsx:436-480`; not walked.

### Not run

- Starting a backfill from the sheet, **Show the slices** and the **Slices** view: not run, to leave Fernhill's runs as seeded. The CLI steps are those of the earlier runs.
- Backfill from **Run ▾** on the pipeline's page: read from `pipelines/PipelinePage.tsx:744-748`; the pipeline `revenue` has no model that reads only new rows, so the menu does not offer it there.
