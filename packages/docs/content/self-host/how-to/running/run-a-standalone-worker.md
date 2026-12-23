---
title: Run a standalone worker in another network
description: "Run a tenant's scripts next to systems the instance cannot reach, such as a clinic's own database, with the worker's own image, a Compose file and a credential in a file."
subjects: [workers, install]
---

## Run a standalone worker in another network

By the end a worker you run in another network, such as a clinic's, takes a tenant's scripts and reads the sources only that network reaches, and nothing has to be opened toward it. The worker has an image of its own, `volvel/worker`, published with each release beside the instance's `volvel/volvel`. It holds the worker alone: no control plane, console or documentation.

## Before you start

- You need `worker:write` in the tenant, to create a credential.
- A machine in the other network with Docker and Docker Compose.
- The instance's address, as that machine reaches it, and its version. The version is in `GET /api/v1/instance`, as `coreVersion`.
- Outbound HTTPS from that machine to the instance's address. The worker makes outbound requests only and publishes no port, so nothing has to reach it.
- The Compose file `deploy/worker/compose.yaml` and its `.env.example`, from the repository at the instance's version.

## Run it

:::steps
1. In the console, open the tenant's **Workers** page and create a credential. Give it a pool, for example `plant`, if only some scripts should run there. The token is shown once. Via the API: `POST /api/v1/tenants/<id>/worker-credentials` with `name` and, optionally, `pool` and `workspaceId`.
2. In the tenant's repository, give the scripts that should run there `worker: "plant"`.
3. On the machine in that network, put `compose.yaml` and `.env.example` in a folder, copy `.env.example` to `.env`, and set the instance's address:

   ```bash
   VOLVEL_URL=https://volvel.example.com
   ```

   The Compose file runs `volvel/worker` at the version of its own release. When the instance is at another version, set `VOLVEL_VERSION` in `.env` to the instance's version, so that the two match. `VOLVEL_WORKER_CONCURRENCY` (4 when empty) is how many runs it handles at once. `VOLVEL_WORKER_IDLE_EXIT` (never when empty) is the seconds with nothing to do before it exits.
4. Write the token into a file named `worker-token` beside the Compose file, and keep it to yourself:

   ```bash
   umask 077; printf '%s\n' 'the credential' > worker-token
   ```

   The worker starts as root and reads the file. Then it changes to the user `node`, uid 10001, and runs its scripts as that user. Only the file's owner must be able to read the file, as `umask 077` makes it. The owner must not be uid 10001. If the user `node` can read the file, the worker does not start.
5. Start it:

   ```bash
   docker compose up -d --wait
   ```
:::

## The result

The container becomes healthy, and its log says "worker started" with the worker's ID. Within a minute the tenant's **Workers** page lists it as online, and `GET /api/v1/tenants/<id>/workers` lists it with its credential's name and `managed: false`. A script that names a pool runs only on a worker of that pool. A script that names none runs on the workers the instance starts. A data source whose pool is the worker's is read by it: an extract's runs and, for a source connected as reached by workers only, its tables, rows, **Test** and health too. The worker reads PostgreSQL, MySQL and SQL Server sources. See [Read a source only your own workers reach](../../../console/how-to/queries/read-a-source-only-workers-reach). To have a tenant run nothing on the instance at all, choose "Run only on our own workers" on its Workers page.

A run that is waiting with no worker connected that could take it says so on its page.

## Upgrade it with the instance

A worker keeps working with an instance up to three minor versions newer than itself. Upgrade the instance first, then the worker: set `VOLVEL_VERSION` in `.env` to the instance's new version, or take the Compose file of the new release, then:

```bash
docker compose pull
docker compose up -d --wait
```

The worker finishes the scripts it has before it stops. The Compose file gives it 300 seconds; raise `stop_grace_period` to the longest script you run.

## What it reaches

The worker reaches the instance's address, for work and to report on it, and what the scripts and extracts it runs read: the sources and services of the network it is in. It reaches nothing else of its own, and keeps nothing: its root is read-only, it writes only to `/tmp`, and it fetches the tenant's code again after a restart. Allow it outbound HTTPS to the instance, and to the systems its scripts read.

## Without Compose

The console shows this command when a credential is made. It runs while the terminal stays open:

```bash
printf '%s\n' 'the credential' | docker run -i --rm --init --read-only --tmpfs /tmp \
  volvel/worker:0.14.0 --url https://volvel.example.com --token-stdin
```

The number after `volvel/worker:` is the version of the worker. Use the version of your instance. The command in the console names it already.

The image's program is the worker, and it takes these options:

| Option | Meaning |
| --- | --- |
| `--url <address>` | The instance's address. `VOLVEL_URL` also sets it. |
| `--token-stdin` | Read the credential from the first line of standard input. Give `docker run` `-i` for it. |
| `--token-file <path>` | Read it from the first line of a file, such as a Compose or Docker secret. |
| `--token <credential>` | Give it on the command line. Other processes of the same user can read it. `VOLVEL_WORKER_TOKEN` also sets it. |
| `--concurrency <n>` | Runs handled at once. Default 4. `VOLVEL_WORKER_CONCURRENCY` also sets it. |
| `--idle-exit <s>` | Exit after this many seconds with nothing to do. `VOLVEL_WORKER_IDLE_EXIT` also sets it. |

Without `--url` and a credential the worker says "volvel-worker needs --url and a credential: --token-file, --token-stdin or --token, or VOLVEL_URL and VOLVEL_WORKER_TOKEN." and exits.

## The credential

The token comes from `--token-file`. The Compose file points it at a Compose secret, `/run/secrets/worker_token`. Use `--token-file` or `--token-stdin`, not `--token` or `VOLVEL_WORKER_TOKEN`. The reasons are:

- `docker inspect` shows the container's environment.
- A script's process runs as the worker's own user. That user can read the environment and the command line of processes.

If an older `.env` holds `VOLVEL_WORKER_TOKEN`, move the token into the `worker-token` file.

The worker does not give its credential to a script's process. But a script's process runs as the worker's user, so it can read any file that this user can read. How the worker keeps the file from its scripts depends on the user that it is started as:

- A worker started as root, as the image starts it, reads the file as root and then changes to `node`. If `node` can still read the file, the worker does not start.
- A worker started as another user cannot keep the file from its scripts, and it logs a warning. Give this worker the credential with `--token-stdin`.

## If it does not work

- **The container is unhealthy.** It is healthy while the instance answered its last request for work, which it asks every 20 seconds at most. A worker that cannot reach `VOLVEL_URL`, or was refused, is not.
- **The log says the token was refused.** The credential was revoked, expired, or belongs to another instance.
- **Scripts do not arrive.** The pool names differ, or the credential is for one workspace only.
- **The worker cannot read the token file.** The worker reads the file as root. Under rootless Docker or Podman, the container's root is your own user, so the file must be yours. If root does not own the file, root needs the capability `DAC_OVERRIDE` to read it. Docker gives this capability by default, and `cap_drop: [ALL]` removes it. See step 4.
- **The log says "volvel-worker was started as root and could not become the user node".** The container does not have the `SETUID` or `SETGID` capability. Give it both. Or run the worker as an ordinary user, with `--token-stdin`.
- **The log says "The worker credential file /run/secrets/worker_token can be read by the user the worker runs scripts as."** Uid 10001, the file's group or every user can read the file. Make it readable by its owner only: `chmod 600 worker-token`. If your own user is uid 10001, make root the owner of the file: `sudo chown root worker-token`.
- **Compose cannot find the image.** `volvel/worker` is published from 0.12.0 on. Set `VOLVEL_VERSION` to the instance's version.
- **The instance is on the same machine, at `localhost`.** Inside the container, `localhost` is the container itself. Use an address the container reaches, or give the service `network_mode: host`.
- **The log warns "kernel.yama.ptrace_scope is 0: a script could read this worker's memory. Set it to 1 or more."** Scripts run as the worker's own user. Set `kernel.yama.ptrace_scope` to 1 or more on the machine.
- **The worker shows "Older version, takes no tasks".** The worker is older than 0.6.0, or older than the instance. Update it to the instance's version.
- **The worker has no memory guard.** A standalone worker has no run slots and no floor. Size it by `VOLVEL_WORKER_CONCURRENCY`.

Related: [Workers, users and what a script can reach](../../explanation/running/managed-workers-and-isolation), [Sizing and scaling](../../explanation/running/sizing-and-scaling).
