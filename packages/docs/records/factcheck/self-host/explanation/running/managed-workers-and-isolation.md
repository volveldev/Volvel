# Fact-check: self-host/explanation/running/managed-workers-and-isolation.md

Written at commit `14f7d5b9`. Lines are those of that commit. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `MANAGED_WORKERS` is `host`, `process` or `false`; default `process` in code, `host` in Compose. | `apps/control-plane/src/config.ts:258-261`; `deploy/compose/compose.yaml` `MANAGED_WORKERS: ${MANAGED_WORKERS:-host}` | writer, 2026-11-23 | holds |
| A user and group of its own: lowest free of a range from `MANAGED_WORKER_UID`/`_GID` (10001), `MANAGED_WORKER_USERS` (256) ids. | `packages/worker/src/host-bin.ts:34-62`; `packages/worker/src/host.ts` (user allocation) | writer, 2026-11-23 | holds; the log of the run says `uid 10001, gid 10001, users 256` |
| A `0700` directory that is HOME, TMPDIR and cwd, removed at exit. | `packages/worker/src/host.ts:299` | writer, 2026-11-23 | holds (mode); removal not re-run |
| Capabilities SETUID, SETGID, CHOWN, DAC_OVERRIDE, KILL, NET_ADMIN; user root. | `deploy/compose/compose.yaml:109-112` | writer, 2026-11-23 | holds |
| The host logs when it lacks `CAP_KILL`. | `packages/worker/src/host.ts:148` | writer, 2026-11-23 | holds |
| The host refuses private, loopback and link-local addresses, and the IPv6 forms; the control plane and the name servers stay open; `WORKER_EGRESS_ALLOW` opens more. | `deploy/image/volvel-worker-host`; run log: "workers may not reach private, loopback or link-local addresses, other than the control plane, the name servers and WORKER_EGRESS_ALLOW" | writer, 2026-11-23 | holds for the message; rules not exercised by a script |
| Stop: 30 s, then kill, give up after 10 s with "a worker could not be stopped and is left running"; Compose `stop_grace_period: 60s`. | `packages/worker/src/host.ts:200`; `deploy/compose/compose.yaml:85,114` | writer, 2026-11-23 | holds |
| In `process` mode a tenant whose code is written outside the operator gets no managed worker. | `apps/control-plane/src/kernel/execution/isolation.ts:30-62`; `supervisor.ts` | writer, 2026-11-23 | holds |
| `MANAGED_WORKER_USER` is `own` (default) or `same`. | `generated settings reference`; `config.ts` | writer, 2026-11-23 | holds |
| A managed worker's credential lasts 24 h; idle exit 60 s; lease wait 20 s, 25 s at most; alive 90 s. | `supervisor.ts:67,213`; `routes/worker.ts:119,297`; `kernel/execution/workers.ts:213` | writer, 2026-11-23 | holds |
| No sandbox; `kernel.yama.ptrace_scope` warning. | `SECURITY.md` section "What it does not protect against" | writer, 2026-11-23 | holds as the policy says; the warning text was not exercised |

## Second check (2026-11-23)

Every claim read against the code and matched; commands and messages were also run in the drill (see the run log).

## Worker host proved (#29), 2026-11-28

Lines are those of the working tree of the branch, before its commit.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The image starts as root; the control plane becomes `node` before it starts; a standalone worker becomes `node` once it has read its credential; only the worker host stays root. | `deploy/image/volvel-start:5-8`; `Dockerfile:78-81`; `packages/worker/src/bin.ts:72-86` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |
| No program in the image is set-user-ID or set-group-ID. | `Dockerfile:69` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |
| A user is emptied (processes killed, files removed from /tmp, /var/tmp, /dev/shm) before it is handed on, and for every slot at start; a user still holding a process is not given again. | `packages/worker/src/sweep.ts:13-80`; `packages/worker/src/host.ts:164-165,312-331,422` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |
| Log messages "a worker's user could not be emptied" and "a worker left processes or files behind: they were removed". | `packages/worker/src/host.ts:316,324` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |
| One nftables table `inet volvel_workers`, loaded at once, read back; matches `meta skuid`; stops with an error when it cannot be loaded. | `deploy/image/volvel-worker-host:133-181` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |
| Open: control plane on its port, name servers on 53 (loopback ones on any port), `WORKER_EGRESS_ALLOW` on any port, public internet; refused: private, loopback, link-local and special ranges, and the machine's own addresses. | `deploy/image/volvel-worker-host:38-130,142-143,160-168` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |
| Names looked up again every 30 seconds; sets refilled when an answer changes. | `deploy/image/volvel-worker-host:184-199` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |
| Without NET_ADMIN it warns and starts; packets with no owning socket are not held to the rules. | `deploy/image/volvel-worker-host:151-157,201-203` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |
| The image carries `nftables`, not `iptables`. | `Dockerfile:55-57` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |
| The isolation checks of the "What was tried" section, between two tenants on Compose and on Fly, under load. | issue #29 proof runs, 2026-11-28; `packages/worker/src/sweep.test.ts`, `host.test.ts`, `firewall.test.ts` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |
| What a worker host does not isolate (process list, shared network namespace, own worker's memory, a script's child outliving limits, no Yama on Fly); a stronger box is #37. | `SECURITY.md`; issue #37; run on Fly | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |


## The worker's own image (#596), 2026-12-07

Lines are those of the working tree of the branch, before its commit.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A standalone worker runs from `volvel/worker`, as `node` from the start. | `Dockerfile` (stage `worker`, `USER node`) | writer, code and a local build, 2026-12-07 | holds |
