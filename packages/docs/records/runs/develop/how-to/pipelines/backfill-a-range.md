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
