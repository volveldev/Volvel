# Fact-check: self-host/explanation/running/egress-and-offline.md

Written at commit `14f7d5b9`. Lines are those of that commit. Checked by: second agent, 2026-11-23.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The control plane's list: IdP metadata, Git remote, data source, OAuth token address, hostname check. | `SECURITY.md` rule 2; `apps/control-plane/src/kernel/egress.ts` | writer, 2026-11-23 | holds |
| The guard refuses loopback, private, link-local, shared and reserved addresses, checked on the connected address and each redirect; 10 s, 5 redirects. | `SECURITY.md`; `kernel/egress.ts` | writer, 2026-11-23 | guard holds; the 10 s and 5 carried from the earlier reading |
| `EGRESS_ALLOW` lists networks and names; a name is allowed whatever it resolves to. | generated settings (Network); `docs/self-hosting.md` | writer, 2026-11-23 | holds |
| `WORKER_EGRESS_ALLOW` is for the worker host, empty by default, needs NET_ADMIN. | `deploy/compose/compose.yaml` worker-host environment; `config-vars.ts` WORKER_VARS | writer, 2026-11-23 | holds |
| The OAuth callback is `<PUBLIC_URL>/api/v1/oauth/connections/callback`. | `docs/self-hosting.md`; console wizard | writer, 2026-11-23 | carried; not re-read |
| No telemetry, update check or license check; mail only with `SMTP_URL`. | `SECURITY.md` "Defaults worth knowing" | writer, 2026-11-23 | holds as policy |

## Second check (2026-11-23)

Every claim read against the code and matched; commands and messages were also run in the drill (see the run log).

## Worker host proved (#29), 2026-11-28

Lines are those of the working tree of the branch, before its commit.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The firewall refuses private, loopback, link-local and special addresses and the host's own; opens the control plane's port and name servers' port 53. | `deploy/image/volvel-worker-host:142-168` | writer, read in code and run on Compose and Fly, 2026-11-28 | holds |


## #602 (writer, 2026-12-08, commit `e9f99200`)

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A source reached by workers only is read by a worker of its pool for everything; the control plane never connects to it | `kernel/data/source-reach.ts`; ADR 0001 row 126 (decision 0024) | writer, code | holds |
