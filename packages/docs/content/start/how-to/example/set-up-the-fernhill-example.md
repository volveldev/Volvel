---
title: Set up the Fernhill example
description: Run the setup script from a checkout of the repository to make the Fernhill tenant, its people, its apps and six weeks of history on an instance you run, and say what to do when it stops.
---

## Set up the Fernhill example

By the end the instance holds a tenant called Fernhill Veterinary Group, with its people, two workspaces, six weeks of visits and invoices, and the apps and flows the tutorials use. The script takes about 40 seconds.

## Before you start

- **A checkout of the repository.** The example is in `examples/fernhill`, and no published package holds it. In the checkout, run `pnpm install` and `pnpm build` once: the script deploys with the built command line in `packages/cli/dist`. Use the Node version in the checkout's `.nvmrc` (26).
- **An instance that runs workers for tenant code.** The script runs scripts in Fernhill's workspaces to seed them. On an instance started with `MANAGED_WORKERS=process` the setting `MANAGED_WORKER_USER=same` makes the workers run as the control plane's user. Without it, where the control plane's process may not switch users, the step **Seeding six weeks of history** does not finish. `same` means everyone who writes code works for you: use it on a machine of your own. See [Managed workers and isolation](../../../self-host/explanation/running/managed-workers-and-isolation). To make an instance, see [Install an instance with Compose](../../../self-host/how-to/running/install-with-compose).
- **The instance's address**, for example `http://localhost:8080`.
- **The operator's email and password.** They are the ones the instance made at its first start (`BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD`). The script signs in as the operator to make the tenant.
- **If the instance sends mail, the folder where it keeps that mail.** The script gives Fernhill's end users a password through their invitations, and an instance with mail does not show an invitation's link anywhere else. Start the instance with `MAIL_CAPTURE_DIR` set to a folder, and set `MAIL_CAPTURE_DIR` to the same folder when you run the script. On a Compose install, the steps are in "Try mail without a server" of [Set up mail](../../../self-host/how-to/running/set-up-mail). An instance with no mail needs nothing, and a Compose install has none until you set it. If the instance sends its mail to a mail server (`SMTP_URL`), the script stops before it changes anything.
- **On a Compose install, a way for its containers to reach the stand-ins.** The workers run in the worker host's container, where `127.0.0.1` is the container itself, so they cannot reach stand-ins at `127.0.0.1` on your machine. See "On a Compose install" below. An instance run with `MANAGED_WORKERS=process` on your machine needs nothing.
- **For Fernhill's MySQL and SQL Server sources, optionally,** the dev stack's MySQL and SQL Server and Docker. From the checkout's root, `docker compose -f deploy/compose/compose.dev.yaml --profile sources up -d mysql mssql` starts them, on `127.0.0.1:33069` and `127.0.0.1:14339`. SQL Server needs 2 GB of memory. Without them the script skips VetSupply's catalog and Riverside's lab, says so, and leaves their pipelines out (see the table below). The lab's worker runs in Docker from the image `volvel/worker`: the script uses `volvel/worker:local` if Docker has it, else this version's from Docker Hub, else builds `volvel/worker:local` from the checkout, which takes a few minutes once. `FERNHILL_WORKER_IMAGE` names another.
- **A free port**, 4020 unless you choose another, on the machine where you run the script, for Fernhill's outside systems (below).
- An instance that has no tenant with the slug `fernhill`. If it has one, see "Run it again" below.

## Run the setup

:::steps
1. **Start Fernhill's outside systems.** In one terminal, from `examples/fernhill`, run:

   ```bash
   pnpm stand-ins
   ```

   It prints "Fernhill's outside systems on http://127.0.0.1:4020/". These are stand-ins for the SMS service TextLine, the supplier VetSupply and the payment service PayFern. Leave it running: some of the tutorials send a text and read it there. The script looks for them at `http://127.0.0.1:4020` (and the instance calls them there, unless you set `STAND_INS_FOR_INSTANCE`, below). If port 4020 is taken, the command stops with `Error: listen EADDRINUSE: address already in use 127.0.0.1:4020`. Choose another with `PORT`, for example `PORT=4021 pnpm stand-ins`, and set `STAND_INS=http://127.0.0.1:4021` in the next step. If the stand-ins of an earlier run already answer on 4020, you can use those.

2. **Run the script.** In a second terminal, from `examples/fernhill`, run:

   ```bash
   VOLVEL_URL=http://localhost:8080 \
   VOLVEL_ADMIN_EMAIL=admin@example.com \
   VOLVEL_ADMIN_PASSWORD='the operator password' \
   node setup/setup.mjs
   ```

   `VOLVEL_URL` is your instance's address. Without it the script uses `http://localhost:8080`. It prints a line beginning with ▸ for each part and ends with "Done. Sign-ins and addresses are in" and the path of `.platform/demo.json`.

3. **Sign in to the console as Maya Brooks.** Open the instance's address. Type `maya.brooks@fernhill.example`, press **Continue**, type the password `fernhill-demo-2026` and press **Sign in**. The console opens on **Tenants**, which lists **Fernhill Veterinary Group**, slug `fernhill`, with 2 workspaces. Open it, then **Workspaces** in the menu beside it (on a phone, press **Open the menu** first): the list shows **Clinics**, a production workspace, and **Sandbox**, a dev workspace that promotes to Clinics. The tenant's **Members & access** shows 65.

4. **See an app and the portal.** Open `/portal/fernhill/` on the instance's address. Signed in to the console as Maya, the portal says **Apps** and lists the six apps she may open: **Front desk**, **Fernhill handbook**, **My Fernhill account**, **Clinic operations**, **Clinic performance** and **Fernhill pet portal**. Open **Clinic performance**: it shows money, visits and stock for the three clinics. The front desk and the pet portal are made for end users: sign in at the portal as Jess Morgan or George Lewis to see them as they do.
:::

## On a Compose install

On an instance installed with [Compose](../../../self-host/how-to/running/install-with-compose), the workers that run Fernhill's scripts are in the worker host's container. Without the steps below the setup finishes, but every run that calls TextLine or VetSupply fails with `fetch failed`, and the tenant's overview says **Failing**. Make three changes for the trial, and take them away after it:

1. **Start the stand-ins where containers can reach them.** Run `HOST=0.0.0.0 pnpm stand-ins`. They then listen on every network interface of the machine, not only on loopback, so anything that reaches the machine on that port can read the texts and orders they hold and switch the outage on. They hold only demo data. On a machine other people can reach, close the port with a firewall, or use the machine's Docker bridge address in place of `0.0.0.0` (on Linux, `172.17.0.1` unless you changed it).
2. **Let the worker host's workers reach the machine.** In `deploy/compose/.env`, set `WORKER_EGRESS_ALLOW=host.docker.internal`, and apply it with `docker compose -f deploy/compose/compose.yaml up -d`. The Compose file already gives the worker host the name `host.docker.internal` for the machine, on Linux as on Docker Desktop. Naming it opens **every** port of the machine to the workers of every tenant, so remove the line when you have finished with Fernhill. `EGRESS_ALLOW` is not needed: the calls to TextLine and VetSupply are made by the workers, not by the instance.
3. **Tell the script two addresses.** The script checks the stand-ins from your machine, and stores the address the workers call. Run step 2 with both, for example with the stand-ins on port 4020:

   ```bash
   STAND_INS=http://127.0.0.1:4020 \
   STAND_INS_FOR_INSTANCE=http://host.docker.internal:4020 \
   VOLVEL_URL=http://localhost:8080 \
   VOLVEL_ADMIN_EMAIL=admin@example.com \
   VOLVEL_ADMIN_PASSWORD='the operator password' \
   node setup/setup.mjs
   ```

   `STAND_INS_FOR_INSTANCE` is the address stored in the TextLine and VetSupply connections. Without it, it is `STAND_INS`.

On a Compose install that ran it this way, the tenant's overview showed 2 failed runs in 117, the two that the script makes fail on purpose: reminders during an outage of TextLine, and a payment of the wrong amount.

## The result

The script makes these. It makes them as Fernhill's people would, so the instance's audit log shows who did what.

| What | Details |
| --- | --- |
| The tenant | Fernhill Veterinary Group, slug `fernhill`. |
| Two workspaces | **Clinics**, a production workspace, and **Sandbox**, a dev workspace. The repository is deployed to the Sandbox and promoted to Clinics. |
| Members | Maya Brooks (tenant admin), Rowan Ellis (workspace admin), Devi Shah (developer), Dr. Amara Okafor (viewer), Sam Reyes (doc writer, in the Sandbox) and 60 locums, `locum.01@fernhill.example` to `locum.60@fernhill.example`, with no role, so that the members list has a second page. |
| Groups | Practice managers (Maya, Rowan) and Billing (Rowan, Devi). |
| End users | The front desk: Jess Morgan, Omar Haddad and Lena Fischer, one for each clinic, and three pet owners with a portal account: `george.lewis@example.net`, `george.green@example.net` and `maya.hughes@example.net`. |
| One password | Every account made has the password `fernhill-demo-2026`. It is for an example on a machine of your own. |
| Six weeks of history | In Clinics: about 2,900 visits and 2,100 invoices, with clients, pets and stock. The Sandbox gets a smaller group over eight weeks. Then a morning: a stock check that starts reorders, a failed run during an outage of TextLine, four finished visits that are invoiced, and payments from PayFern. |
| Apps and flows | The apps `front-desk`, `pet-portal`, `performance`, `operations`, `my-account` and `handbook`, and the flows `appointments/after-visit`, `billing/chase-unpaid`, `inventory/reorder` and `registrations/new-client`. |
| The portal | The portal at `/portal/fernhill/`, and the hostname `fernhill.localhost`, registered to serve the portal and every app. |
| Pipelines, run once in each workspace | `revenue`, each clinic's invoices by day; `supplies`, the supplier's orders landed as JSON by a code model and flattened in SQL; `practice/clinic_hours`, each version of the clinics' opening hours. Where the old records are set up, also `vetbase`: an extract of the old practice system's visits, read on a worker, and their daily counts, partitioned by month, with May 2023 backfilled. Where VetSupply's catalog is set up, `vetsupply`: its products and prices copied from MySQL and set beside each clinic's stock. Where Riverside's lab is set up, `lab`: its results copied from SQL Server by the clinic's worker and set beside the pets, with last month backfilled. |
| VetSupply's catalog | A MySQL database `vetsupply`, with a user that may only read it, bound in both workspaces as the data source `vetsupply`. VetSupply's orders still come from its API, through the stand-ins. Only when the instance runs on this machine, or `VETSUPPLY_ADMIN_URL` names a MySQL it reaches (`VETSUPPLY_FOR_INSTANCE` is that server's `host:port` as the instance reaches it, when not the same). |
| Riverside's lab | A SQL Server database `lab`, read by a worker of the pool `riverside-clinic` that the script runs in Docker, as the container `fernhill-riverside-clinic-worker`, and bound in both workspaces as the data source `lab`, reached by workers only. The worker knows the lab's server by a name only it resolves, `lab.riverside-clinic.internal`, so the instance cannot reach it. Only when the instance runs on this machine, or `LAB_ADMIN_URL` names a SQL Server a worker on this machine reaches. |
| The old records | A database `old_records`, made beside the instance's on the dev stack's Postgres, bound in both workspaces as the data source `old-records`. Only when the instance runs on this machine, or `OLD_RECORDS_ADMIN_URL` names a Postgres it reaches. Otherwise the script says "Skipped" and `old-records` stays **Not set up here**: the sandbox takes the whole repository with a warning, Clinics refuses the promotion, and the script stops, saying to set `OLD_RECORDS_ADMIN_URL`. |

`.platform/demo.json`, inside `examples/fernhill`, records the addresses of the apps and the portal, the people to sign in as, a key for the phone assistant (a service account) and the ID of the tenant and the workspaces. The script writes it each time it makes the first Fernhill. It replaces a file of that name. If you keep your own, copy it elsewhere first.

The command line's settings (where `XDG_CONFIG_HOME` points) are not written: the script gives the command line a key of its own for each deploy. You can still set `XDG_CONFIG_HOME` to an empty folder when you run the script, to be sure that your own settings are not read.

## Run it again

The script stops when the tenant exists: it says `A tenant "fernhill" exists. Run again with --reset to delete it and start over.`

Add `--reset` to start over:

```bash
node setup/setup.mjs --reset
```

Each run replaces the clinic's worker with one for the new tenant. `--reset` does not drop the `vetsupply` and `lab` databases: a database already made at the script's version is used again. To take them and the worker away, run `docker rm -f fernhill-riverside-clinic-worker`, `node setup/vetsupply.mjs --drop "$VETSUPPLY_ADMIN_URL"` and `node setup/lab.mjs --drop "$LAB_ADMIN_URL"`.

`--reset` deletes the tenant `fernhill` with everything in it: its workspaces, tables, rows, scripts, flows, apps, groups and keys, and its members' places in it. It first cancels runs that are still going, under an access grant that it opens and ends. The people's accounts belong to the instance, not to the tenant, and stay: the new tenant adds them again with the same password. Then it makes everything again, in about the same time.

To make a copy beside the first, set `FERNHILL_SLUG`, for example `FERNHILL_SLUG=fernhill-two`. The copy takes the same time. It is named "Fernhill Veterinary Group (fernhill-two)", has the hostname `fernhill-two.localhost`, uses the same people, and ends with `Done. The copy "fernhill-two" is made; demo.json is the first Fernhill's, unchanged.` It does not write `.platform/demo.json`. In the console, **Tenants** then lists both. With `--reset` the script deletes only the tenant of that slug.

## If it does not work

- **"Signing in as admin@example.com: 401 ... Invalid email or password".** The email or password is not the operator's. Use the ones the instance was started with. If nobody can sign in, see [Recover an operator](../../../self-host/how-to/running/recover-an-operator).
- **"The stand-ins are not running at http://127.0.0.1:4020. Start them: node stand-ins/server.mjs".** Do step 1, or set `STAND_INS` to the address where they run.
- **"This instance sends mail, so the setup must read the invitations it makes from that mail."** Set `MAIL_CAPTURE_DIR`, as in "Before you start", and run the script again. Nothing was changed.
- **"fetch failed" and `ECONNREFUSED`.** Nothing answers at `VOLVEL_URL`. Start the instance, or correct the address.
- **The overview says "Failing", and runs of `reminders/send` or `inventory/place-order` fail with `fetch failed`.** The workers cannot reach the stand-ins. On a Compose install, do "On a Compose install" above, then run the script with `--reset`. To see it from the worker host: `docker compose exec -u 10001 worker-host node -e "fetch('http://host.docker.internal:4020/').then(r => console.log(r.status), e => console.log(e.cause?.code))"` prints 200 when they can.
- **"Skipped: … vetsupply stays "Not set up here"" or "Skipped: … lab stays "Not set up here"".** The script could not make or reach that database, or Docker is not running for the lab's worker; the line says which. Start what it names and run with `--reset`, or go on without those pipelines.
- **A tenant `"fernhill"` exists.** Run again with `--reset`, as above, or use `FERNHILL_SLUG` for a copy.
- **The script stops printing at "Seeding six weeks of history" and does not go on.** The instance has no worker that can run Fernhill's code. Its log says "no managed worker for this tenant: its code is written outside the operator". Press :kbd[Ctrl+C], set `MANAGED_WORKER_USER=same` (with `MANAGED_WORKERS=process`) on the instance and restart it, or run a worker host (`MANAGED_WORKERS=host`), then run the script with `--reset`. At its start the instance also logs "managed workers cannot run as their own user".
- **"Seeding failed: ..." or a message beginning `POST` or `GET` with a number.** The instance refused a call. The number and text are the instance's own: read the control plane's log, fix the cause, and run with `--reset`. A script that stops in the middle leaves a tenant that is not whole: do not use it.
