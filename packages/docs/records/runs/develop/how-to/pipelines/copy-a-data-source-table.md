# Run log: develop/how-to/pipelines/copy-a-data-source-table.md

- Instance: http://localhost:8532, the walk instance of issue #532 (`walk0110_532`), started from the worktree at commit `80398e30` with `MANAGED_WORKERS=process`, `MANAGED_WORKER_USER=same` and `EGRESS_ALLOW=127.0.0.0/8,::1,localhost`, seeded with `examples/fernhill/setup/setup.mjs`. CLI `volvel` 0.10.0 built from the worktree. Terminal only, on 2026-12-06 (the instance's clock was 7 December UTC).
- Not Fernhill's sandbox for the deploys: a CLI deploy deletes what the repository lacks, and the seeded sandbox holds console resources. The page's commands, written for `--tenant fernhill --workspace sandbox`, were run as `--tenant docs-ingest --workspace dev`: a tenant made for this run by the operator admin (`POST /tenants` with `addCreator`), one dev workspace `dev`, `old-records` bound to Fernhill's `old_records` database as `old_records_reader` (as the seed binds it), and an API key of the operator admin. Only the slugs differ from the page.
- The repository: `examples/fernhill/.platform/docs-run`, holding copies of Fernhill's `old-records.data_source.yaml`, `clinics.table.yaml` and `supplier.connection.yaml`, deployed first (version 1).
- The full refresh in "The result" was run on Fernhill's own sandbox, after the seed (`run vetbase/visits --full-refresh --tenant fernhill --workspace sandbox`), which the seed had deployed from the same file.

## The steps as followed

1. Made `platform/vetbase/visits.model.yaml` first without `zones`. `volvel build` listed `model vetbase/visits`, exit 0. `volvel deploy --preview` printed the review with `` `seen_at` is a time without a time zone: it is read as UTC. Name its zone under `extract.zones` if it is another. `` and the same for `changed_at`.
2. Copied Fernhill's file, with `zones` (the page's file is it, less the column notes and the third test). `volvel deploy`: the review as the page shows it, with `read as America/Los_Angeles`.
3. `volvel run vetbase/visits`: `3207 inserted`, `Read 3,207 rows of old-records.visit as it was at 2026-12-07 01:45:31.528515+00. Read every row: its table held no changed_at to start from. Highest kept: 2023-06-30 07:00:00+00.`, exit 0.
4. Again: `0 inserted, 0 updated, 0 deleted. Read 28 rows … Read changed_at from 2023-06-29 07:00:00+00 to 2023-06-30 07:00:00+00.`, exit 0.
5. Read visit 200001 at the source (`seen_at 2019-03-01 10:45:00`, `updated_at 2019-03-01 12:50:00`) and in the derived table through `GET …/rows/vetbase/visits` (`seen_at 2019-03-01T18:45:00.000Z`, `changed_at 2019-03-01T20:50:00.000Z`).
6. A test with only `C` and `X` as values of `status`, deployed and run with `--full-refresh --downstream`: `vetbase/visits: tests failed. … "status" holds a value not in its list in 145 rows.` and `vetbase/daily_visits: blocked.`, exit 1. Put back.
7. Without `rename`, a deploy of the sandbox was not tried (it refuses first for the console's resources there): the `updated_at` refusal is read from `packages/sql/src/extract.ts:134`.

## The page got wrong (and was corrected)

- A first draft said `zones` takes the derived table's names, like `mergeKey`. The review names the renamed `changed_at`, but `zones` is keyed by the source's names (`updated_at`), as `rename` is (`packages/sql/src/extract.ts:117-129`). The page says "by the source's name".

## Not run

- The refusal for a source not set up, and "No worker answered": read from `apps/control-plane/src/kernel/data/source-descriptions.ts:185-195`.
- A run with no worker (10 minutes): read from `apps/control-plane/src/kernel/data/extract-run.ts:264`.
- `defineModel` with `extract` (read from the SDK's types).
- The console: the extract editor (#527) is not on main yet.
