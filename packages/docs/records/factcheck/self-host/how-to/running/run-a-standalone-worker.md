# Fact-check: self-host/how-to/running/run-a-standalone-worker.md

Written at commit `14f7d5b9`. Lines are those of that commit. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `POST /tenants/<id>/worker-credentials` with `name`, `pool`, `workspaceId`; needs `worker:write`; the token is returned. | openapi; run: 201 with `token` | writer, 2026-11-23 | holds |
| Flags `--token-file`, `--token-stdin`, `--url`, `--token`, `--concurrency`, `--idle-exit`. | `packages/worker/src/bin.ts:23-36` | writer, 2026-11-23 | holds |
| Compose file: secret `worker_token`, `read_only`, healthcheck on `volvel-worker-alive` under 90 s. | `deploy/worker/compose.yaml` | writer, 2026-11-23 | holds; run: healthy |
| The worker lists with `managed: false`. | run: `GET /tenants/<id>/workers` | writer, 2026-11-23 | holds |
| The log says "worker started". | run | writer, 2026-11-23 | holds |
| The run used an added `networks:` block to join the instance's network. | run log | writer, 2026-11-23 | a variation, not on the page |

## Second check (2026-11-23)

Run: credential with pool `plant`, worker from deploy/worker/compose.yaml (with a networks block), a draft script with `worker: "plant"` run through test-runs succeeded while the worker was up and stayed queued with the worker stopped. Merged in from the sso page: token options, uid 1000 note, ptrace warning. fault fixed (fa): a worker of the instance's own version is no longer shown Older version, confirmed in the code (execution.ts:103-110); the "known fault" troubleshooting line is replaced.

## Changed on 2026-11-28: the versioning policy (issue #27)

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A worker keeps working with an instance up to three minor versions newer; upgrade the instance first. | issue #27; no refusal of an older worker in `routes/execution.ts` | writer, 2026-11-28 | holds |

## Worker host proved (#29), 2026-11-28

Lines are those of the working tree of the branch, before its commit.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A standalone worker starts as root, reads the token file, then becomes `node`; as user 1000 it reads the file as 1000. | `packages/worker/src/bin.ts:72-86` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |

## The worker's own image (#596), 2026-12-07

Lines are those of the working tree of the branch, before its commit.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `volvel/worker` is published with each release beside `volvel/volvel`, at the same version. | `.github/workflows/release.yml` (the worker's build step, `tags:`; "Both images are there") | writer, code, 2026-12-07 | holds once the owner has made the repository; first at 0.12.0 |
| It holds the worker alone: no control plane, console or documentation; it runs as `node`, uid 1000. | `Dockerfile` (stages `worker-files`, `worker`); `scripts/release-images.mjs` | writer, local build and run, 2026-12-07 | holds |
| The Compose file runs `volvel/worker` at its release's version, or `VOLVEL_VERSION`. | `deploy/worker/compose.yaml` (`image:`); `scripts/release-version.mjs` (writes the default) | writer, code and run, 2026-12-07 | holds |
| The token file must be readable by uid 1000. | `Dockerfile` (`USER node`); run: file mode 600 owned by uid 1000 was read | writer, run, 2026-12-07 | holds |
| The worker is online within a minute and healthy. | run: online a second after start, healthy after 25 seconds | writer, run, 2026-12-07 | holds |
| The console's command: `printf … \| docker run -i --rm --init --read-only --tmpfs /tmp volvel/worker:<version> --url … --token-stdin`. | `apps/console/src/screens/Execution.tsx` (`workerCommand`) | writer, code and run, 2026-12-07 | holds |
| What it reaches: the instance, and what its scripts and extracts read; it keeps nothing, writes only `/tmp`. | `packages/worker/src/worker.ts`; `deploy/worker/compose.yaml` (`read_only`, `tmpfs`) | writer, code and run, 2026-12-07 | holds |
| Without `--url` and a credential the worker says "volvel-worker needs --url and a credential: …". | `packages/worker/src/bin.ts:63-68`; run | writer, run, 2026-12-07 | holds |


## #602 (writer, 2026-12-08, commit `e9f99200`)

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A worker of a source's pool reads it: extracts, and everything of a workers-only source; it reads PostgreSQL, MySQL and SQL Server | `packages/manifest/src/connector-readers.ts`; the Fernhill seed's `riverside-clinic` worker (`volvel/worker:local`) on the walk instance | writer, run | holds |

## Changed on 2026-12-22: the images named are the release's (#1146)

| Claim | Where it was checked | By | Result |
| --- | --- | --- | --- |
| The image the page names is the one of the current release, 0.14.0 now, and it is on Docker Hub. | `scripts/release-version.mjs` (writes it at each release); `packages/docs/src/versions.test.ts`; `docker manifest inspect` | writer, 2026-12-22 | holds |
