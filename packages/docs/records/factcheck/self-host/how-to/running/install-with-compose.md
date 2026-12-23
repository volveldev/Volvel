# Fact-check: self-host/how-to/running/install-with-compose.md

Written at commit `14f7d5b9`. Lines are those of that commit. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Required: `PUBLIC_URL`, `AUTH_SECRET`, `MASTER_KEY`, `WORKER_HOST_TOKEN`; message "set X in .env". | `deploy/compose/compose.yaml` `${X:?set X in .env}` | writer, 2026-11-23 | holds |
| `openssl rand` commands and lengths: `AUTH_SECRET` >= 32, `MASTER_KEY` 32 bytes, token >= 32. | `apps/control-plane/src/config.ts:203-209,296` | writer, 2026-11-23 | holds |
| Bootstrap password at least 12 characters; both together. | `config.ts:122,224-230` | writer, 2026-11-23 | holds |
| Empty `MANAGED_WORKER_UID`/`_GID`/`_USERS` make the worker host exit with the quoted messages. | `packages/worker/src/host-bin.ts:49-61`; run: worker-host restarting, then healthy after the three were set | writer, 2026-11-23 | holds; PRODUCT FAULT reported |
| `up -d --wait` returns when healthy; first start creates the first operator ("created the first operator admin"). | run; `kernel/bootstrap.ts` | writer, 2026-11-23 | holds |
| `readyz` answers `ready`; `instance` names version and migration level. | run: `{"coreVersion":"0.5.0","migrationLevel":99,...}` | writer, 2026-11-23 | holds |
| Volumes `postgres` and `objectstore`. | `compose.yaml` volumes; run `docker compose config` | writer, 2026-11-23 | holds |
| `check-config` via `run --rm --no-deps`. | run | writer, 2026-11-23 | holds |

## Second check (2026-11-23)

Run again with the page's `.env` including the three worker-user lines: all four services healthy. Overlap: the tutorials inventory lists 'Install on one machine'; no such tutorial page exists (self-host/tutorials/index.md has no pages), so this how-to is the one page. fault fixed (fa): Compose passes 10001/10001/256 defaults and the worker host reads an empty setting as unset, confirmed in the code (compose.yaml:61-63, 122-124; host-bin.ts setting); the warning and the table note are gone from the page.

## Changed on 2026-11-28: the first release (0.6.0)

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The image `volvel/volvel:0.6.0` (and `latest`) is on Docker Hub from 0.6.0. | `.github/workflows/release.yml` (build step, `tags:`) | writer, 2026-11-28 | holds |
| `VOLVEL_IMAGE` names the image Compose runs; without it Compose builds `volvel/volvel:local`. | `deploy/compose/compose.yaml:6,16` | writer, 2026-11-28 | holds |
| The steps after the new step 3 (pull, name, start, check, sign in, remove bootstrap) are numbered 4 to 7 in order. | the page | writer, 2026-11-28 | holds |

## Worker host proved (#29), 2026-11-28

Lines are those of the working tree of the branch, before its commit.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The worker host stops when its firewall rules cannot be loaded. | `deploy/image/volvel-worker-host:170-173` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |

## Fernhill on Compose (issue #120, 2026-11-29)

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The worker host knows the machine as `host.docker.internal` and reaches it only when `WORKER_EGRESS_ALLOW` names it. | `deploy/compose/compose.yaml` `extra_hosts`; run on a throwaway stack: `getent hosts` gave 172.17.0.1; a worker user got `ECONNREFUSED` without the setting and 200 with it | writer, run 2026-11-29 | holds as run |

## A newcomer's walk (issue #41, 2026-11-29)

Run: Start here and the four tutorials followed literally on a throwaway Compose stack (image from `main`, project `newcomer41`), every step recorded. Changed here from what it found: Start here gave no way to an instance and no name for the repository; the tutorials index linked one tutorial of four; the table tutorial said **Repository**/**Console** and "Managed in the console" where the console says **Files**/**Code** and "Managed as files" (`apps/console/src/kit/ownership.ts`); Your first script asked for Fernhill though it makes its own tenant; the Fernhill page named four portal apps where Maya, signed in to the console, sees six (run on a Fernhill instance); the Compose page's checks did not say to follow `VOLVEL_BIND`, nor that the bootstrap password is needed by the Fernhill setup.

## Changed on 2026-12-22: the images named are the release's (#1146)

| Claim | Where it was checked | By | Result |
| --- | --- | --- | --- |
| The image the page names is the one of the current release, 0.14.0 now, and it is on Docker Hub. | `scripts/release-version.mjs` (writes it at each release); `packages/docs/src/versions.test.ts`; `docker manifest inspect` | writer, 2026-12-22 | holds |
