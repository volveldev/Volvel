# Fact-check: self-host/how-to/running/install-on-fly.md

Written at commit `14f7d5b9`. Lines are those of that commit. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `fly.toml` values, `HOST = "::"`, `kill_timeout = 60`, the health check, vm size, swap. | `deploy/fly/fly.toml` | writer, 2026-11-23 | holds |
| The secrets and `workers` group. | `deploy/fly/README.md` | writer, 2026-11-23 | copied; NOT RUN |

## Second check (2026-11-23)

Not run: no Fly account and no internet. The page matches deploy/fly/fly.toml and README.md line by line; the 1024 MB machine gives 3 run slots by the formula in `machine.ts:134`.

## Decision 0008 (apps isolation), 2026-11-28

The page was changed for decision 0008 (`docs/adr/0008-apps-written-as-code-are-sandboxed.md`). Lines are those of the working tree of branch `feat/apps-isolation`, before its commit. Read in code, not run.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `APPS_URL` is optional; without it apps are served at the console's address. | `routes/instance.ts:67`; `kernel/apps/hosts.ts:60` | writer, read in code, not run, 2026-11-28 | holds |

## Worker host proved (#29), 2026-11-28

Lines are those of the working tree of the branch, before its commit.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The `workers` group was run and tried on Fly; `--url` is `http://app.process.<app>.internal:8080`, not `<app>.internal`. | `deploy/fly/README.md:5,53,56`; run on Fly | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |
| The image starts as root because Fly runs every process as the image's user and `fly.toml` cannot set a user per process group. | `Dockerfile:78-81`; `deploy/image/volvel-start:5-8` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |

## Managed Postgres, tried (issue #32, 2026-11-28)

Run, not read. A Fly Managed Postgres cluster (Basic, Postgres 17; 18 is not offered) was attached with `fly mpg attach`. The instance stopped at its first start: "Migration 12 (data) failed and was rolled back: permission denied to create role". `fly mpg users set-role` offers `schema_admin`, `writer` and `reader`; the attached user is already `schema_admin`. The attached `DATABASE_URL` names `pgbouncer.<cluster>.flympg.net`; `fly mpg status` lists a direct address too. The page now names a Fly Postgres app, with the database and user made as in step 2, which the same run then used. `fly storage create` set `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION` and `BUCKET_NAME` on the app (run); the instance reads `S3_*` (`apps/control-plane/src/config.ts`).

## One of two machines killed (issue #33, 2026-11-28)

Run: see the sizing page's record for the setup and the figures. "8 of about 140,000" is 7 of 134,519 reads and 1 of 5,601 run calls.
