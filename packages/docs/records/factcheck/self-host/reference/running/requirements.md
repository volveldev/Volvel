# Fact-check: self-host/reference/running/requirements.md

Written at commit `14f7d5b9`. Lines are those of that commit. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Node 24 image; Postgres 16 and 18 in CI; bundled `postgres:18`. | `Dockerfile:2`; `ci.yml:20`; `compose.yaml` | writer, 2026-11-23 | holds |
| Capabilities of the worker host. | `compose.yaml:109-112` | writer, 2026-11-23 | holds |
| S3 requests and timeouts. | `storage.ts:30,38-50` | writer, 2026-11-23 | holds |
| 2 GB. | `docs/self-hosting.md`; sizing | writer, 2026-11-23 | carried |

## Second check (2026-11-23)

Every claim read against the code and matched; commands and messages were also run in the drill (see the run log).

## Changed on 2026-11-28: the first release (0.6.0)

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The image `volvel/volvel:0.6.0` (and `latest`) is on Docker Hub from 0.6.0. | `.github/workflows/release.yml` (build step, `tags:`) | writer, 2026-11-28 | holds |

## Worker host proved (#29), 2026-11-28

Lines are those of the working tree of the branch, before its commit.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The image starts as root; control plane and standalone worker drop to `node`; run them as user 1000 where root is refused; the worker host needs root. | `deploy/image/volvel-start:5-8`; `packages/worker/src/bin.ts:72-86` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |
| The worker host's firewall is nftables, which the image carries. | `Dockerfile:55-57`; `deploy/image/volvel-worker-host:133` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |

## Browsers (issue #43, 2026-11-29)

Owner's decision, 2026-11-29: say current versions of Chrome, Edge, Firefox and Safari are supported, and test Chromium only, said plainly. Tested: `.github/workflows/ci.yml` installs only Chromium (`playwright install --with-deps chromium`), and `e2e/playwright.config.ts` names no other browser; widths 1440, 768 and 390 from the polish specs. Built for: `apps/console/vite.config.ts` sets no `build.target`, so Vite's default `baseline-widely-available` applies: in the installed Vite 8.3.8 that is chrome111, edge111, firefox114, safari16.4 and ios16.4 (`ESBUILD_BASELINE_WIDELY_AVAILABLE_TARGET` in `vite/dist/node/chunks/node.js`). Read in code, not run.


## The worker's own image (#596), 2026-12-07

Lines are those of the working tree of the branch, before its commit.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `volvel/worker` runs as `node`, uid 1000. | `Dockerfile` (stage `worker`, `USER node`); the base image's `node` user is uid 1000 | writer, code and a local build, 2026-12-07 | holds |
