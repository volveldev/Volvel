# Fact-check record: self-host/how-to/instance/moving-a-tenant

Code as of commit `14f7d5b9` (branch `phase-31-write-the-docs`), 2026-11-23. Written by the page's writer. Every line was found by searching the file for the claim's own words. Checked by: not yet; the second agent fills the column and result.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Export screen: passphrase twice, at least 12, history choice, Export tenant, file name SLUG-DATE.tar | `apps/console/src/screens/Environments.tsx:802` | writer, run | |
| History hint | `apps/console/src/screens/Environments.tsx:844` | writer, run | |
| CLI export flags and env passphrase | `packages/cli/src/cli.ts:802` | writer, code | |
| Export needs export:write in the tenant | `apps/control-plane/src/routes/portability.ts:38` | writer, code | |
| Import needs tenant:write at the instance | `apps/control-plane/src/routes/portability.ts:168` | writer, code | |
| Same migration level; refusal text | `apps/console/src/screens/Environments.tsx:1400` | writer, code | |
| Already here refusal; import disabled | `apps/control-plane/src/kernel/tenancy/import.ts:367` | writer, run | |
| Check lines | `apps/console/src/screens/Environments.tsx:1423` | writer, run | |
| Slug taken refusal | `apps/control-plane/src/kernel/tenancy/import.ts:368` | writer, code | |
| Passphrase refusal | `apps/control-plane/src/kernel/tenancy/import.ts:355` | writer, code | |
| Not a tenant export / damaged | `apps/control-plane/src/kernel/tenancy/import.ts:82` | writer, code | |
| Staged_elsewhere text | `apps/console/src/screens/Environments.tsx:1228` | writer, code | |
| 413 text and 50 GiB | `apps/control-plane/src/routes/portability.ts:24` | writer, code | |
| Unregistered location refused | `apps/control-plane/src/kernel/tenancy/import.ts:377` | writer, code | |
| Result notice and Open the tenant | `apps/console/src/screens/Environments.tsx:1303` | writer, run | |
| Triggers paused, git sync paused, providers paused, domains unproved | `apps/control-plane/src/kernel/tenancy/import.ts:857` | writer, code | |
| Members: kept by ID/email, passwords sealed | `apps/control-plane/src/kernel/tenancy/import.ts:50` | writer, code | |
| Export never carries API keys and worker credentials | `apps/control-plane/src/kernel/tenancy/export.ts:17` | writer, run | |
| tenant.imported and tenant_import.staged entries | `apps/control-plane/src/routes/portability.ts:359` | writer, run | |
| Same IDs after import | `apps/control-plane/src/kernel/tenancy/import.ts:380` | writer, run (the tenant's ID is the same in tenant.exported and tenant.imported entries) | |
| CLI import flags --slug --location | `packages/cli/src/cli.ts:880` | writer, code | |
| Throw it away removes the file | `apps/console/src/screens/Environments.tsx:1512` | writer, run | |

Checked by: second agent, 2026-11-23. Re-run on the instance with my own tenants (see the run log): the delete dialog and its slug gate; export, delete, import with a wrong and a right passphrase, a slug, and a database location. Texts compared with the screen and the code (`Environments.tsx:1578, 1281, 1322-1333`; `routes/portability.ts:24`). fault fixed (fb 5, 6): the import report says the tenant had no workspaces, and the Delete anyway dialog ends the error with a full stop, confirmed in the code (Environments.tsx, kit/format.ts); the page quotes neither wording.

## A large tenant moved, run on Fly (issue #34, 2026-11-28)

Run, not read. The sizing page's record has the setup; at 4 CPUs and 8 GB. `stress-01` with `load/write-files` runs: 230 files, 3.71 GiB, hashed (SHA-256, each file a row names) before. `volvel tenant export --tenant stress-01 --out … --history`: 4,035,613,696 bytes, exit 0, 62 s, "3848.7 MB, 63.0 MB/s". `POST /tenants/:t/deletion`: 204, 10 s. The first `volvel tenant import --yes` was killed by the machine's kernel after 377 s with 3.8 GB resident: Node's fetch kept the streamed body. Fixed in `packages/cli/src/tenant-move.ts` (`sendStream`, node:http) with a test; the second import: exit 0, 251 s, 105,160 rows and 231 stored objects, the CLI's memory at most 224 MB (sampled every 5 s). Hashed again: 230 files, every one the same.
