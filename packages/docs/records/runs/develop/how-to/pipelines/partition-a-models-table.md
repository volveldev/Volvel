# Run log: develop/how-to/pipelines/partition-a-models-table.md

- Instance, CLI, tenant and repository as in [copy-a-data-source-table](copy-a-data-source-table.md): http://localhost:8532 at commit `80398e30`, `--tenant docs-ingest --workspace dev` for `--tenant fernhill --workspace sandbox`. `vetbase/daily_visits` was deployed incremental, unpartitioned, and run twice first (the incremental page's run), so it held 2,304 rows.

## The steps as followed

1. Added `partition: month`. `volvel deploy --preview`: the three review lines the page shows.
2. `volvel deploy`; `volvel run vetbase/daily_visits`: `44 inserted, 0 updated, 44 deleted. Read day from 2023-06-01 to 2026-12-08.` The run before partitioning had read from 2023-06-27.
3. `GET …/models/vetbase/daily_visits/partitions?from=2023-03-01&to=2023-06-30` (through the session, first): June `succeeded` with 44 rows and its runs; May, April and March `built_no_record` with 53, 41 and 42 rows. After the backfill page's run, the `curl` on the page with the run's API key answered all four `succeeded`.
4. `keep: 24 months` added and previewed: the two lines on the page, among them the `Warning:` with `about 2,304 rows`. Not deployed: it would have deleted every row. The file was put back.

## Not run

- The refusals for `partition` without `incremental`, with `append` or `history`, and on an extract or a code model: read from `packages/sql/src/models.ts:520-540`.
- A partition past `MODEL_ROWS_MOST`: read from the reference.
- The console's partition grid (#529) is not on main yet.
