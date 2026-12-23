---
title: Troubleshooting an instance
description: "Symptoms an operator meets, what each means and where to look or which page to follow."
subjects: [emergency, monitoring]
---

Find the symptom, then the cause, then the page. Every message is as the instance words it.

## Starting

| What you see | Cause | What to do |
| --- | --- | --- |
| The container restarts on start, and the log names a setting | A setting is missing or malformed. Every problem is listed at once. | Fix them. `check-config` lists them without starting. See [Commands](commands). |
| The worker host restarts: "MANAGED_WORKER_UID must be a positive whole number." (or `_GID`, or "MANAGED_WORKER_USERS must be a whole number from 1 to 60000.") | The setting holds something that is not a whole number in range. An empty value is read as not set. | Correct the value in `.env`, or take the line out to use the default: [Install an instance with Compose](../../how-to/running/install-with-compose). |
| "The database is at migration N but this build only knows migrations up to M. Run a newer image against this database." | An older image was started on a newer database. | Start the newer image. |
| "Migration N (name) was applied with different contents than the file in this build." | A shipped migration changed. | Use the build the database was made by, or restore. |
| The log says "boot failed" with "Unsupported state or unable to authenticate data" | `MASTER_KEY` is not the key that sealed the instance's data. | Set the right key, or both as a pair. [Rotate the master key](../../how-to/running/rotate-the-master-key). |
| The log says "boot failed" with an error from the store, such as `UnknownError` | The store refused the check of the bucket (`HeadBucket`), for example with 403. The key is wrong, the bucket belongs to somebody else, or, on Amazon S3, the key does not have the right `s3:ListBucket` on the bucket. | Correct the key, the bucket's name or the key's rights. [Use your own object store](../../how-to/running/use-your-own-object-store). |
| "The instance has no members. Set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD and restart ..." | No first operator was made. | Set both and restart. |

## Running

| What you see | Cause | What to do |
| --- | --- | --- |
| `/api/v1/readyz` answers 503 | The body says whether the database or the object store is unreachable or took more than 3 seconds. | Fix that service. |
| `readyz` shows `"readOnly": true`; changes answer 503 `read_only` | The database takes no writes. | [Run on a database that takes no writes](../../how-to/running/run-on-a-read-only-database). |
| A tenant's tables answer 503 | Its dedicated database is down, or a pool waited more than 5 seconds. | The **Database locations** screen shows which. [Sizing and scaling](../../explanation/running/sizing-and-scaling). |
| A tenant's tables answer 422 `too_slow` | A request ran past `DATA_STATEMENT_TIMEOUT_MS`. | Narrow the filter or add an index. |
| Runs stay queued | The run's page says what it waits for, and the tenant's **Workers** page what waits where. | Otherwise read the instance's log and the worker host's log for the worker it tried to start. |
| The worker host logs "a worker could not be started", or "not running as root: starting a worker as another user may fail, and then no worker starts" | The host lacks capabilities, or does not run as root. | [Workers, users and what a script can reach](../../explanation/running/managed-workers-and-isolation). |
| The worker host logs "the firewall rules for workers could not be loaded: no worker is started", and stops | The host has `NET_ADMIN`, so it can change the firewall, but the kernel refused the rules. The kernel does not have a part of nftables that the rules use, such as `meta skuid`, `inet` tables, or connection tracking (`ct`). The rules use connection tracking when a name server is on the worker host itself. The error above the line names the missing part. No worker starts without the rules. | Read the error above it. Run the worker host on a kernel with nftables' `inet` family and `meta skuid` (Linux 4.x and later, and Fly's). |
| The worker host logs "a worker's user could not be emptied" | A process or a System V object of the worker's user was still there after the last try. The host does not give that user to a worker again until it empties it. It tries again every 60 seconds. | Restart the worker host. Look for what holds the process. |
| The worker host logs "no worker is started: the program that confines workers could not be run, or its limits did not hold", and stops | `volvel-confine` is not at `/usr/local/bin/volvel-confine`, or at the path in `VOLVEL_CONFINE`. Or the kernel refused its seccomp filter. | Run the worker host from Volvel's image. The error in the line says what failed. |
| The worker host logs "the name server … is on this machine, and workers are refused it" | `/etc/resolv.conf` names a name server on the worker host itself, other than Docker's `127.0.0.11`. Workers cannot look up names through it. | Give the worker host's container a name server on another machine, or run the container on Docker's network. |
| The worker host logs "… could not be set to … for workers" | A kernel limit for workers is not set on the container, and the host cannot set it because `/proc/sys` is read-only. | Set the limits as `sysctls` on the container, as `deploy/compose/compose.yaml` does. |
| The worker host logs "a place every user could write was closed to workers" | The container has a place where every user can write, and the host does not know it. For example, a platform can add such a place. The host closed it to workers. | Nothing, if workers do not need it. |
| The worker host logs "a worker left processes or files behind: they were removed" | A script left a process, a file in a place where every user can write, or a System V object. The host removed it before it gave the user to another worker. | Nothing. It is the host doing its work. |
| The worker host logs "the control plane's name gives no address yet" | The name given as `--url` or `VOLVEL_URL` answers with no address. On Fly, `<app>.internal` names every machine, so use `app.process.<app>.internal`. | Workers cannot reach the control plane until it answers. The host looks again every 30 seconds. Check the name. |
| The worker host logs "Give its container CAP_KILL." | The container lacks `KILL`. | Give it `KILL`. |
| A tenant's Workers page says it runs on standalone workers only | The tenant's code is written by someone who is not an operator, and workers are started in `process` mode. | Use a worker host, or run a [standalone worker](../../how-to/running/run-a-standalone-worker). |
| The worker host logs "The control plane's MANAGED_WORKERS is not set to host, so it starts no workers through this host ... Asking again every 30 seconds." | `MANAGED_WORKERS` is not `host`. | Set `MANAGED_WORKERS=host`, or stop the host. |
| A script's run fails with "The script ran out of memory" or "The script was stopped: the machine ran low on memory." | The script went past its `memoryMb`, or the machine ran low. | [Sizing and scaling](../../explanation/running/sizing-and-scaling). |
| A sign-in answers 429 | More than 20 attempts a minute from one address and path. | Check `TRUSTED_PROXIES`: [Put a proxy in front](../../how-to/running/put-a-proxy-in-front). |
| The AI assistant says "The provider could not take this request.", or another provider error | The provider refused the request or failed it. The instance logs "The provider answered with an error" at warn, with the provider, `tenantId`, `conversationId`, the `status`, the provider's `errorType` and its message as `error`. The key, the request and what the person wrote are never in it. | Read the provider's message. A tool whose schema the provider cannot take is logged once a reply: "A tool was left out: its schema cannot be given to this provider", or "A tool's schema lost keywords this provider does not take". |

## Addresses

| What you see | Cause | What to do |
| --- | --- | --- |
| An app's address answers "Nothing here" | The workspace has no deployed bundle with that app. | Open the workspace's Apps tab. |
| A registered hostname shows the console | The name is not enabled, or the proxy rewrites the `Host` header. | [Put a proxy in front](../../how-to/running/put-a-proxy-in-front). |
| A staff sign-in from an app loops back to the console | The app's address is not `APPS_URL` or an enabled hostname of that tenant. | |
| `APPS_ON_CONSOLE_ADDRESS` is in your settings | The instance no longer reads it. Apps written as code are served at the console's address when there is no `APPS_URL`. | Remove it. |
| An app written as code cannot keep a choice, such as a tab, after a reload | Its page is sandboxed and has no browser storage. An app keeps nothing in the browser. | Nothing to set. |

## Mail, imports and keys

| What you see | Cause | What to do |
| --- | --- | --- |
| Invitations are not arriving | `SMTP_URL` and `MAIL_FROM`, or the server. The log names the address that could not be sent to. | [Set up the instance's mail](../../how-to/running/set-up-mail). |
| An import is refused | The message names the reason: the passphrase, the version, a damaged file, or a slug already taken. A tenant import needs an equal migration level. | [Import a tenant](../console/import). |
| `rekey` exits 1 and lists `unopened` | Values were sealed with a key that is not set. | Set it as the second key. |

Related: [Monitor an instance](../../how-to/running/monitor-an-instance), [Recover an operator](../../how-to/running/recover-an-operator).
