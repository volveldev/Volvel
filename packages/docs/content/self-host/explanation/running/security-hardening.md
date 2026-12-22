---
title: What is protected, and a hardening checklist
description: "What an instance protects and from whom, what it does not protect against, and the settings to check before anyone else can reach it."
subjects: [security, install]
---

This page says what an instance protects, and what is left to you. The full list is in `SECURITY.md` in the repository, and the ideas behind it are here.

## The idea

Two rules hold the design:

- **The control plane never runs a tenant's code.** Work that needs a tenant's code, such as reading the schema a script declares, is a task that one of the tenant's workers does, in a process of its own.
- **The control plane reaches an address a tenant chose only through a named list, behind an egress guard.** See [What an instance reaches](egress-and-offline).

## What it protects

| What | How |
| --- | --- |
| A tenant from another tenant | Every record carries its tenant's ID and one authorization function checks every request. A request for another tenant's ID answers 404. |
| A tenant from the operator | An operator has no access inside a tenant by default. Access is a time-limited grant with a reason, which the tenant's admins can see and end. Everything done under it is audited. |
| Secrets at rest | Each tenant has its own key, wrapped by the master key. See [the master key](keys-and-secrets). |
| One workspace's rows from another workspace | Each request carries a claim, signed by the platform, that names its workspace. A row policy refuses a request unless the claim names the table's own workspace and tenant. |
| A person's rows from another person | Postgres row-level security on every custom table. Row requests sign in as a role that owns nothing. |
| A workspace's tables from a query a person writes | A query is one `SELECT`. Volvel checks the query and writes it again in its own words. It runs the new text read-only. It runs nothing unless that text is the same query that it checked. |
| A write that matters, from access removed while it runs | A change to access, credentials, what runs or settings checks the caller's permissions again inside the write. The check holds a lock for the tenant. Just before the change is saved, Volvel also checks the caller's API key or console session, and their account. If the key was revoked or expired, the session ended, or the account was disabled, the change is refused with 401. A run that already started goes on. |
| A person, from what the assistant does for them | The assistant acts as the person, with that person's permissions. It shows each change on a card. The person presses **Do it** to make the change. Reads, drafts and the runs that a tenant admin listed in **Auto** do not wait for a card. The assistant saves drafts and does not deploy. It does not send a secret's value to its provider. |
| The console from a tenant's app | A member's console session counts only at the instance's own address. Every page of an app written as code is served sandboxed, so it has no origin and is sent no cookie. Even at the console's address it acts with a token that reaches only what apps use. |
| One tenant's app written as code from another tenant's | Each page is sandboxed, with no origin, no cookie and no storage. It cannot read another page, and it acts with a ten-minute token for one tenant. The API answers it without credentials, and ignores a cookie it sends. |
| What happened | One write path records an audit entry in the same transaction as the change. Entries cannot be changed or deleted one by one. |
| A worker's credential from a script | The worker does not give its credential to a script's process. The worker's image starts as root and reads the credential's file. It then runs itself and its scripts as another user, which cannot read the file. A worker host that runs as root also starts each worker as root, and the worker changes its user before it runs a script. Then its scripts cannot read the worker's memory. A worker that starts as its user from the beginning is different: see [Workers, users and what a script can reach](managed-workers-and-isolation#what-is-not-there). |

## What it does not protect against

- **Code a tenant deploys, from what its worker can reach.** No sandbox. A worker host gives each worker a user, a directory and a firewall, not a box of its own: a script sees the processes of its machine and their command lines, and a process it starts outlives its limits until its worker ends. A box per run or per tenant is not built (issue #37). Run a tenant you do not trust on a worker of its own, on a machine of its own.
- **Workers started beside the control plane** (`MANAGED_WORKERS=process`). An instance whose tenants write code and do not trust each other runs `MANAGED_WORKERS=host`. In `process` mode every tenant's scripts run as one user, so it is for an instance where only the operator writes code. They share its network, and with `MANAGED_WORKER_USER=same` or where the container may not switch users, its user. They do not have the worker host's system call filter or its firewall: see [Workers, users and what a script can reach](managed-workers-and-isolation#process-mode). Use `process` mode only for tenants whose code you write.
- **A worker host without `NET_ADMIN`.** It starts, with only the container's network to keep workers from the instance's services. Block link-local addresses at the machine.
- **An operator with access to the database, the master key or the host.** Such a person can read everything. Use a dedicated instance where that matters.
- **A lost master key.** Nothing encrypted can be recovered without it.
- **What an app's files hold.** An app's scripts, styles, fonts and pictures are served without a sign-in, at an address made from their content. Anyone who knows it can fetch it. An app's files must hold no secret: they are sent to every visitor in any case.
- **A flood from many addresses.** Limits are per address and are counted in Postgres across every replica. The address is the one your proxy saw: set `TRUSTED_PROXIES` to match your proxies. Put a proxy with limits of its own in front of a public app.
- **A column, from someone who may read the row.** Row rules decide which rows, not which columns.
- **Text that changes what the assistant proposes.** The assistant reads rows, logs and documents, and their text can change what it proposes. When a person presses **Do it** on a card, Volvel does what the card says, as that person. In **Auto**, list only the runs that are safe with any input.
- **Rows a model reads.** A model's run reads every row of its inputs, and their row rules do not apply. Give the model's derived table the row rules that its readers need.
- **A secret that your own script passes on.** Volvel stores exactly what a script returns, passes to the next step or writes into a file. Volvel masks secret values where it shows a run, but a file keeps what the script wrote.

## Checklist

- A TLS-terminating proxy is in front. The control plane speaks plain HTTP and listens on `127.0.0.1:8080` in the Compose file. See [Put a proxy in front](../../how-to/running/put-a-proxy-in-front).
- `TRUSTED_PROXIES` matches the proxies in front (`0` when none), and the proxy overwrites `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto`.
- `PUBLIC_URL` is the address people type. Cookies are marked Secure by its scheme.
- `APPS_URL`, if you set it, is a different host from `PUBLIC_URL`. It is not needed to keep tenants' apps apart: every page of an app written as code is sandboxed.
- `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` are removed after the first start.
- `MASTER_KEY` is kept in a second place, and every key is kept as long as the backups it sealed.
- Backups run, and a restore has been tried. See [Restore an instance](../../how-to/running/restore-an-instance).
- Tenants who write code and do not trust each other run on `MANAGED_WORKERS=host`.
- The worker host has `NET_ADMIN` and its log says the rules are in place, and `WORKER_EGRESS_ALLOW` lists only what scripts need.
- `METRICS_TOKEN` is set if a scraper reads the metrics, and is at least 32 characters.
- Postgres and the object store are not reachable from outside the instance.

Related: [Report a vulnerability](../../reference/running/security-reports), [Supported versions](../../reference/running/versions-and-support).
