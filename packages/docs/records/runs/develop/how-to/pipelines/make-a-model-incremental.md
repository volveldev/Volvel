# Run log: develop/how-to/pipelines/make-a-model-incremental.md

- Instance, CLI, tenant and repository as in [copy-a-data-source-table](copy-a-data-source-table.md): http://localhost:8532 at commit `80398e30`, `--tenant docs-ingest --workspace dev` for `--tenant fernhill --workspace sandbox`. `vetbase/visits` was deployed and run first (that page's run).
- The file is Fernhill's `platform/vetbase/daily_visits.model.yaml` without its `partition`, its rules, its column notes and its tests, as the page shows it.

## The steps as followed

1. `volvel deploy --preview`: the four review lines the page shows, among them `No index serves its window, …`.
2. `volvel deploy`; `volvel run vetbase/daily_visits` twice: `2304 inserted … Read every row: its table held no day to start from. Highest kept: 2023-06-29.`, then `6 inserted, 0 updated, 6 deleted. Read day from 2023-06-27 to 2026-12-08. Highest kept: 2023-06-29.` The instance's clock was 7 December UTC, so the window ended at 8 December.
3. After the partition page's steps and a backfill, `volvel run vetbase/daily_visits --full-refresh`: `2304 inserted, 0 updated, 2304 deleted. Read every row: a full refresh. Highest kept: 2023-06-29.`

## Not run

- The refusals of a `by` of another type, a lookback that does not fit and an incremental `append`: read from `packages/sql/src/models.ts:970-1022`.
- The pipeline graph's **Run a full refresh…**: read from `.changeset/pipelines-528.md`; the graph is walked for the pull request.
