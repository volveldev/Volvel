# Fact-check record: start/how-to/example/set-up-the-fernhill-example.md

Lines are current at commit `a2c970ae` (branch p33-d3, lane d3). Paths are from the repository root. Written by the writer; "Checked by" is for the second agent.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The example is in `examples/fernhill`; `pnpm stand-ins` runs the stand-ins there. | `examples/fernhill/package.json:8` | writer, run 2026-11-24 | holds as run |
| `PORT` chooses the stand-ins' port (4021 was run). They listen on port 4020 by default, on 127.0.0.1; they print "Fernhill's outside systems on http://127.0.0.1:4020/". | `examples/fernhill/stand-ins/server.mjs:10,135-136` | writer, 2026-11-24 (port 4020 was already served on the machine by another run of the stand-ins, and was used) | holds |
| The script uses `STAND_INS` or `http://127.0.0.1:4020`. | `setup/setup.mjs:23` | writer, run (STAND_INS=http://127.0.0.1:4999 gave the refusal) | holds as run |
| Refusal: "The stand-ins are not running at <address>. Start them: node stand-ins/server.mjs". | `setup/setup.mjs:100-103`; run | writer, run | holds as run |
| `VOLVEL_URL` defaults to `http://localhost:8080`; email and password from `VOLVEL_ADMIN_EMAIL`, `VOLVEL_ADMIN_PASSWORD` (email defaults to admin@example.com). | `setup/setup.mjs:17-22` | writer, run | holds as run |
| Wrong operator password: "Signing in as admin@example.com: 401 ... Invalid email or password". | `setup/setup.mjs:46`; run | writer, run | holds as run |
| Nothing at VOLVEL_URL: "fetch failed", `ECONNREFUSED`. | run (VOLVEL_URL=http://localhost:8123) | writer, run | holds as run |
| A second run without `--reset` stops: `A tenant "fernhill" exists. Run again with --reset to delete it and start over.` | `setup/setup.mjs:115`; run | writer, run | holds as run |
| `--reset` cancels running runs and flow runs under an access grant, then deletes the tenant, and the script makes everything again (35 s). | `setup/setup.mjs:116-149`; run (`Deleting the existing fernhill tenant`, then Done) | writer, run | holds as run |
| People's accounts stay after `--reset` and are added again with one password. | `setup/setup.mjs:25-28` (comment), `addMember`; run (the second tenant signed in as Maya, Devi with the same password) | writer, run | holds as run |
| `FERNHILL_SLUG` makes a copy; the copy's hostname is `<slug>.localhost`; a copy writes no `demo.json`; `--reset` deletes the tenant of the slug only. | `setup/setup.mjs:29-30,115,833,874-876` | writer, run (copy made in 35.2 s; named "Fernhill Veterinary Group (fernhill-two)"; demo.json unchanged) | holds as run |
| It takes about 40 seconds (38.6 s first run, 35.5 s with `--reset`), on a machine with a local Postgres and workers as the control plane's user. | run, `time` | writer, run | holds as run |
| The workers need `MANAGED_WORKERS=process` and `MANAGED_WORKER_USER=same` on the instance that was used; `same` runs workers as the control plane's user for every tenant. | `d3.env` of the lane; `self-host/explanation/running/managed-workers-and-isolation.md:56`; `apps/control-plane/src/config.test.ts:139` | writer, read | holds |
| Without `same` the seeding step does not finish. | run on a second instance without the setting: seeding printed nothing for 180 s; log "no managed worker for this tenant..." | writer, run 2026-11-24 | holds as run, on a process that may not switch users |
| The script needs the built CLI at `packages/cli/dist/bin.js` (`pnpm build`). | `setup/setup.mjs:15`; the file exists after the build | writer | holds |
| Node 24. | `.nvmrc`; run on v24.15.0 | writer, run | holds as run |
| The tenant is "Fernhill Veterinary Group", slug `fernhill`. | `setup/setup.mjs:153-155` | writer, run (tenants list) | holds as run |
| Workspaces Clinics (production) and Sandbox (dev). | run (workspaces list: `clinics` Clinics production, `sandbox` Sandbox dev); `setup/setup.mjs:111-123` | writer, run | holds as run |
| Devi deploys to the sandbox, Maya promotes to Clinics. | `setup/setup.mjs:326-345`; run output | writer, run | holds as run |
| Members: Maya (tenant_admin), Rowan (workspace_admin), Devi (developer), Dr. Amara Okafor (viewer); Sam Reyes doc writer in the Sandbox; 60 locums `locum.01` to `locum.60`, no role. | `setup/setup.mjs:32,166-189,532` | writer, read; demo.json | holds |
| Groups: Practice managers (Maya, Rowan) and Billing (Rowan, Devi). | `.platform/demo.json` of the run | writer, run | holds as run |
| End users: front desk Jess Morgan, Omar Haddad, Lena Fischer; pet owners george.lewis@example.net, george.green@example.net, maya.hughes@example.net. | `setup/setup.mjs:303-308,390-397`; demo.json | writer, run | holds as run |
| Every account made has the password `fernhill-demo-2026`. | `setup/setup.mjs:24` | writer, run (Maya signed in) | holds as run |
| About 2,900 visits and 2,100 invoices in Clinics. | run output: appointments 2930, invoices 2076, clients 72, pets 105 | writer, run | holds as run |
| The sandbox gets a smaller group over eight weeks. | `setup/setup.mjs:383` (6 clients a clinic, 56 days) | writer, read | holds |
| The morning: stock check starts reorders, failed run in the TextLine outage, four finished and invoiced visits, PayFern payments. | run output | writer, run | holds as run |
| Apps `front-desk`, `pet-portal`, `performance`, `operations`, `my-account`, `handbook`; flows `appointments/after-visit`, `billing/chase-unpaid`, `inventory/reorder`, `registrations/new-client`. | run (apps and flows lists of Clinics) | writer, run | holds as run |
| Portal at `/portal/fernhill/`; hostname `fernhill.localhost` registered for the portal and every app. | `setup/setup.mjs:830-838,860-870`; demo.json | writer, run | holds as run |
| `.platform/demo.json` holds addresses, sign-ins, ids and the phone assistant's key; it is written each time for the first Fernhill and replaces an existing file. | `setup/setup.mjs:840-878` | writer, run | holds as run |
| The script does not write the command line's settings; `XDG_CONFIG_HOME` is not needed. | `setup/setup.mjs:330-338` (VOLVEL_TOKEN per call); run with `XDG_CONFIG_HOME` set to an empty folder: still empty after | writer, run | holds as run |
| Sign in as Maya (email, Continue, password); the console opens on Tenants; Workspaces lists Clinics and Sandbox; the portal and Clinic performance. | Playwright, 1440 and 390 px: two-step sign-in, console opens on Tenants; tenant overview, Workspaces (Clinics production, Sandbox dev, promotes to Clinics), 65 members; portal lists four apps for Maya; Clinic performance renders | writer, run 2026-11-24 | holds as run |
| Port 4020 taken: `pnpm stand-ins` stops with `Error: listen EADDRINUSE: address already in use 127.0.0.1:4020`; `PORT=4021` then prints the line on 4021 and `STAND_INS=http://127.0.0.1:4021` is used by the script. | `stand-ins/server.mjs:10,135`; run | second agent, 2026-11-24 | page lacked the error line; added |
| On a phone (390 px) the tenant's menu is behind **Open the menu**; at 1440 it is beside the page. | Playwright, tenant page, both widths | second agent, 2026-11-24 | page lacked it; added |
| Every claim above (labels, defaults, messages, counts 65 members, 16 ▸ parts, 39.6 s, Done lines, the portal's four apps, Clinic performance tabs Money, Visits, Stock) re-checked against `setup/setup.mjs` and a fresh run; and on the console at 1440 and 390, light and dark, with a reload. | `setup/setup.mjs:15-30,100-118,153-154,237-246,833,841-882`; `supervisor.ts:253,299` | Checked by: second agent, 2026-11-24 | holds as run |

## On a Compose install (issue #120, 2026-11-29)

Run on a throwaway Compose stack (`-p fernhill120`, image `volvel-proof:bb69325d`, `MANAGED_WORKERS=host`), stand-ins started with `HOST=0.0.0.0 PORT=4031`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `HOST=0.0.0.0` makes the stand-ins listen on every interface; the default is loopback. | `examples/fernhill/stand-ins/server.mjs:11,147`; run (`ss -ltn`, log line "http://0.0.0.0:4031/") | writer, run 2026-11-29 | holds as run |
| `STAND_INS_FOR_INSTANCE` is the address stored in the TextLine and VetSupply connections, `STAND_INS` when unset; `STAND_INS` is still what the script checks and calls for the outage. | `setup/setup.mjs:23-27,325,329` | writer, run 2026-11-29 | holds as run |
| The worker host's container resolves `host.docker.internal` (to 172.17.0.1). | `deploy/compose/compose.yaml` `extra_hosts`; run (`getent hosts`) | writer, run 2026-11-29 | holds as run |
| With `WORKER_EGRESS_ALLOW` unset a worker's user gets `ECONNREFUSED` for `host.docker.internal:4031`; with `host.docker.internal` listed it gets 200; naming it opens other ports of the machine too (a GET on 172.17.0.1:8080 answered 200). | run (`docker exec -u 10001 ... node -e fetch`) | writer, run 2026-11-29 | holds as run |
| `EGRESS_ALLOW` is not needed: the calls to the stand-ins are made by workers. | `packages/sdk/src/http.ts:203` (plain `fetch` in the worker); run (setup done with `EGRESS_ALLOW` unset) | writer, run 2026-11-29 | holds as run |
| Overview after setup: 2 failed runs in 117 (`reminders/send` during the outage, `billing/record-payment` wrong amount); health `failedShare` 0.017; `inventory/place-order` 3 succeeded and the stand-ins hold 3 orders. | run (API: `/tenants/:t/health`, `/workspaces/:w/runs`) | writer, run 2026-11-29 | holds as run |
| The diagnostic command prints 200 from the worker host when they can reach the stand-ins. | run | writer, run 2026-11-29 | holds as run |

## A newcomer's walk (issue #41, 2026-11-29)

Run: Start here and the four tutorials followed literally on a throwaway Compose stack (image from `main`, project `newcomer41`), every step recorded. Changed here from what it found: Start here gave no way to an instance and no name for the repository; the tutorials index linked one tutorial of four; the table tutorial said **Repository**/**Console** and "Managed in the console" where the console says **Files**/**Code** and "Managed as files" (`apps/console/src/kit/ownership.ts`); Your first script asked for Fernhill though it makes its own tenant; the Fernhill page named four portal apps where Maya, signed in to the console, sees six (run on a Fernhill instance); the Compose page's checks did not say to follow `VOLVEL_BIND`, nor that the bootstrap password is needed by the Fernhill setup.

## The 0.11.0 edits of #532 (80398e30)

Checked by the writer on 2026-12-06, from the seed's runs on the #532 walk instance (with and without `old-records`). No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The pipelines run once in each workspace: `revenue`, `supplies`, `practice/clinic_hours`, and `vetbase` with May 2023 backfilled | `examples/fernhill/setup/setup.mjs` (steps 6); run | writer, 2026-12-06 | holds |
| `old_records` made only where the instance runs here or `OLD_RECORDS_ADMIN_URL` is set; otherwise "Skipped"; the sandbox takes the whole repository with a warning, Clinics refuses the promotion, and the script stops saying to set `OLD_RECORDS_ADMIN_URL` (#574) | `examples/fernhill/setup/setup.mjs:383-386,441-459`; `apps/control-plane/src/kernel/execution/deploy.ts:180-190`; `apps/control-plane/src/extract-unset-source.test.ts` | builder, 2026-12-06 | holds |
| An extract's deploy is refused where the source is not set up | `apps/control-plane/src/kernel/data/source-descriptions.ts:188` | writer, 2026-12-06 | holds |


## #602 (writer, 2026-12-08, commit `e9f99200`)

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The dev stack's MySQL and SQL Server, their ports, the `sources` profile; SQL Server's 2 GB | `deploy/compose/compose.dev.yaml`; `scripts/browser-groups.mjs:28` | writer, code | holds |
| The worker's image: `FERNHILL_WORKER_IMAGE`, `volvel/worker:local`, Docker Hub, a build | `examples/fernhill/setup/setup.mjs` (`workerImage`) | writer, run (`volvel/worker:local`) | holds |
| VetSupply's catalog and Riverside's lab, their bindings, the container's name, the name only the worker resolves | `examples/fernhill/setup/setup.mjs`, `vetsupply.mjs`, `lab.mjs` | writer, run | holds |
| `VETSUPPLY_ADMIN_URL`, `VETSUPPLY_FOR_INSTANCE`, `LAB_ADMIN_URL` | `examples/fernhill/setup/setup.mjs:56-61` | writer, code | holds |
| Each run replaces the worker; the databases are kept at their version; `--drop` | `setup.mjs:620`; `vetsupply.mjs`, `lab.mjs` (`--drop`) | writer, run | holds |
| The `vetsupply` and `lab` pipelines, and last month backfilled | `setup.mjs` pipeline steps; seed run on the walk instance | writer, run | holds |
| The "Skipped" lines | `setup.mjs:453`, `:478`, `:504` | writer, code | holds |
