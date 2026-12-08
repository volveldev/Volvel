# Run log: console/how-to/queries/read-a-source-only-workers-reach.md

- Instance: http://localhost:8602, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, commit `e9f99200` (branch `feat/602-fernhill-sources`), with the dev stack's SQL Server on 127.0.0.1:14339 and Docker.
- Signed in as Maya Brooks in Fernhill's Sandbox, headless Chromium through Playwright, 1440 px, light.

## The steps as followed

1. The seed made a worker credential of the pool `riverside-clinic` (`POST …/worker-credentials`), wrote its token to a file of mode 600, and ran `volvel/worker:local` (built from this checkout with `docker build --target worker`) as the container `fernhill-riverside-clinic-worker`, read-only, with the token file mounted and `lab.riverside-clinic.internal` resolvable only inside it. **Workers** listed it online, of the pool `riverside-clinic`.
2. The repository's `platform/lab.data_source.yaml` declares `lab` with `worker: riverside-clinic`. The seed bound it in both workspaces with `reach: workers` and `pool: riverside-clinic`, at `lab.riverside-clinic.internal`, and its check passed: the worker answered.
3. `lab`'s page: 'Read by workers of the "riverside-clinic" pool', "Tables as a worker of the "riverside-clinic" pool read them 6s ago." with **Read the tables again**; the table `result` with its rows and "Reached only through a worker: read-only." (screenshot of the run of `e2e/pipelines-sources.spec.ts`).
4. `e2e/source-workers.spec.ts`, run on this instance against a Postgres source, passed both tests: a source bound with **Workers only** in the console is browsed through its pool's worker, read-only, and says when none is online; and with no worker of the pool, the page, a widget and **Workers** say so, and the rows come once one starts.
5. The seed's `lab/results` extract ran through the worker, and so did a backfill of last month (2026-11-01 to 2026-11-30): both succeeded.

## Not run

- `volvel sources bind --reach workers`. A worker on another machine than the instance's.
