---
title: Workers, users and what a script can reach
description: "Where managed workers run, which user each runs as, what the worker host's firewall refuses, and what is not protected."
subjects: [workers, security]
---

A script runs on a worker. For a tenant with work and no worker of its own, the instance starts one. Where that happens is the choice that decides what a script can reach.

## The idea

Each attempt of a script is a process of its own. It is ended at its time limit or when canceled, and held to the script's `memoryMb` (512 by default). Volvel does not run each script in a container, and it does not sandbox it. In a worker host it gives each worker a user of its own and a network to stand on; workers started in process mode share one user (see below).

`MANAGED_WORKERS` chooses where managed workers run:

| Value | Where | Default |
| --- | --- | --- |
| `host` | In a worker host: the same image, started as `volvel-worker-host`, in a container of its own on the `execution` network. | The Compose file. |
| `process` | Beside the control plane, on its machine and network. | The code, when the setting is not set. `true`, from before there was a worker host, reads as `process`. |
| `false` | None. Every tenant is served by standalone workers. | |

## A worker host

The host asks the control plane for a tenant with work, gets a credential for it and starts a worker with it. Each live worker has:

- a user and group of its own: the lowest free one of a range that starts at `MANAGED_WORKER_UID` and `MANAGED_WORKER_GID` (10001) and holds `MANAGED_WORKER_USERS` ids (256). The host never runs more workers at once than that;
- a directory of its own, mode `0700`, that is its `HOME`, its `TMPDIR` and its working directory, and is removed when the worker ends.

One worker cannot read, write, list or signal another worker or the host. The host holds only the capabilities `SETUID`, `SETGID`, `CHOWN`, `DAC_OVERRIDE`, `KILL` and `NET_ADMIN`. It says at start when it lacks `CAP_KILL`.

The host and the control plane share `WORKER_HOST_TOKEN`. The host never gives it to a worker. Each tenant has at most one managed worker at a time, however many replicas or hosts run.

The worker host is the only program of the image that stays root. The image starts as root, because Fly runs every process of an app as the image's user and the host needs root to give each worker a user. The control plane becomes `node` before it starts. A standalone worker runs from its own image, `volvel/worker`, as `node` from the start. No program in the image is set-user-ID or set-group-ID, so a script has no `su` or `mount` to climb with.

### A user is emptied before it is handed on

When a worker ends, its user goes back to the range, and the host can give it to a new worker. Before the host gives it again, it empties the user:

- It kills every process of the user.
- It removes the user's files from `/tmp`, `/var/tmp`, `/run/lock`, `/dev/shm` and `/dev/mqueue`.
- It removes the user's System V shared memory, message queues and semaphores.

The host also empties every user of the range when it starts. A process that a script left behind does not outlive its worker. The next tenant's worker does not share a user with that process.

Workers do not share a place to write. In the worker host's container, workers cannot write to `/tmp`, `/var/tmp`, `/run/lock` (also named `/var/lock`), `/dev/shm` or `/dev/mqueue`. Each worker keeps its temporary files in its own directory, which is its `HOME` and its `TMPDIR`. So one tenant's script cannot leave a file for another tenant's script to read. It also cannot make a file with a name that another tenant's script will use.

When the host starts, it looks for any other place where every user can write. It closes each one to workers and logs the warning "a place every user could write was closed to workers", with the place. The image's build stops if the image has such a place that the host does not know.

The host tries more than once to empty a user. If a process or a System V object of the user is still there after the last try, the host logs the error "a worker's user could not be emptied". It does not give that user to a worker again until it empties it. It tries to empty the user again every 60 seconds. When the host finds something that a worker left, it removes it and logs the warning "a worker left processes or files behind: they were removed".

### What a worker's process cannot do

The host starts each worker through `volvel-confine`, a small program in the image. `volvel-confine` sets limits on the worker. The worker and every script that it runs keep these limits:

- No new privileges. No program that the worker starts can get more privileges than the worker has.
- A script can make only IPv4, IPv6 and netlink routing sockets with `socket()`. Pipes to a child process still work.
- A script cannot make a unix socket. So it cannot listen on, or connect to, an abstract unix socket. The kernel does not check who owns an abstract unix socket.
- A script cannot make a vsock socket or a packet socket. On Fly, a vsock socket reaches the host of the virtual machine, and the firewall does not see that traffic.
- No System V shared memory, message queues or semaphores.
- No `io_uring`. `io_uring` can make a socket without `socket()`.
- No other system call that Docker's default seccomp profile refuses and that a worker does not use. Examples are the keyring calls, `ptrace`, `bpf`, new namespaces and `mount`. On Fly, no seccomp profile runs, so these limits are the only ones. The source, `deploy/image/volvel-confine.c`, lists each call and the reason for it.
- If the kernel has Landlock ABI 6 or later, there are two more limits. A script cannot use an abstract unix socket, and it cannot send a signal to a process outside its worker's own processes.

When the host starts, it runs `volvel-confine --check`. It then logs "workers are confined", with the limits that the kernel gave. If `volvel-confine` is missing, or its limits do not hold, the host logs an error and starts no worker. To use `volvel-confine` from another path, set `VOLVEL_CONFINE` to that path.

The worker host also sets kernel limits for workers:

- No System V objects: `kernel.shmmni`, `kernel.msgmni` and the last value of `kernel.sem` at 0.
- No port below 1024: `net.ipv4.ip_unprivileged_port_start` at 1024.
- No `io_uring`: `kernel.io_uring_disabled` at 2. This is a setting of the whole machine, so the host sets it only where it is the machine, as on Fly.

`deploy/compose/compose.yaml` sets the first two as `sysctls` of the container. If the host can write to `/proc/sys`, as on Fly, the host sets the limits itself. If a limit is not set in either way, the host logs a warning that names it.

### The firewall

With `NET_ADMIN`, the host writes one nftables table, `inet volvel_workers`, at start. It loads the table at once, all of it or none, and reads it back. The rules match the worker's user. If they cannot be loaded, the host logs an error and stops: no worker starts without them. Open to a worker are:

- the control plane, on its own port only (from `VOLVEL_URL` or `--url`);
- the name servers, on port 53 only. On the worker host itself, only Docker's name server at `127.0.0.11` is open. Docker changes the port of this connection before the rules see the packet. So the rule matches the address and port that the worker connected to first, and it matches only a connection that Docker changed. Any other name server on the worker host, such as `127.0.0.53` or `::1`, is refused, and the host logs a warning that names it;
- what `WORKER_EGRESS_ALLOW` lists: networks and host names, comma separated, on any port, empty unless you set it;
- a data source the worker's own tenant has bound, on that source's port only, when its address is inside `WORKER_SOURCE_ALLOW` (below);
- the public internet.

Refused are every private, loopback, link-local and special IPv4 and IPv6 range (cloud metadata among them; mapped, NAT64, 6to4, Teredo and site-local forms too), and the machine's own addresses.

The firewall refuses loopback, link-local, broadcast, multicast and the machine's own addresses before it reads `WORKER_EGRESS_ALLOW`. So an entry in `WORKER_EGRESS_ALLOW` does not open them. The kernel's routing table tells the firewall which addresses are local, broadcast or multicast. Some kernels do not have the `fib` match of nftables. On such a kernel, the host logs a warning. It then reads the machine's own IPv4 addresses and broadcast addresses from `/proc/net/fib_trie`, and refuses them.

The host looks the names up again every 30 seconds and refills the allowed addresses when an answer changes, such as a control plane machine that was replaced or restarted. A lookup that fails leaves workers with less access, never more. When the control plane's name gives no address yet, the host warns and keeps looking.

A packet with no owning socket, such as IPv6 neighbor discovery the kernel sends itself, is not held to the rules.

Without `NET_ADMIN`, the host says so in its log and starts, and only the container's network keeps workers from the instance's services. Block `169.254.169.254` at the machine if the instance runs in a cloud.

`WORKER_EGRESS_ALLOW` is not `EGRESS_ALLOW`. See [What an instance reaches](egress-and-offline).

### A tenant's data sources

An extract model copies a table of a data source, and its worker reads the source itself. A source on a public address is reached already. A source on a private address is opened to one worker's user at a time:

- Each lease names where the tenant's bound sources are, host and port.
- The host looks each name up and keeps the addresses that fall inside `WORKER_SOURCE_ALLOW` (networks and host names, comma separated, set on the worker host, empty unless you set it).
- It puts them, each with its port, in two sets of that worker's user alone (`slot<uid>_4` and `slot<uid>_6` in `inet volvel_workers`), with a rule for that user ahead of the refusals. Another tenant's worker, a user of its own, is still refused them.
- It reads the tenant's sources again every 30 seconds while the worker lives, so a source bound or moved meanwhile is opened, and one removed is closed.
- It empties the sets when the worker exits, before the user is swept and given to another tenant. A user whose sets cannot be emptied is never given again, as one that cannot be swept.
- Loopback and the machine's own addresses are never opened, whatever the list says.

A worker is told the list too, so a source outside it fails its extract before it tries to connect, with words that name the setting: "…is at 10.99.0.1, a private address the worker host does not let workers reach. An operator can allow it with WORKER_SOURCE_ALLOW."

`WORKER_SOURCE_ALLOW` is not `WORKER_EGRESS_ALLOW`: a network in `WORKER_EGRESS_ALLOW` is open to every tenant's scripts on every port, and one in `WORKER_SOURCE_ALLOW` only to the worker of a tenant that bound a source there, on its port.

The worker is given the source's password for the one task that reads it, while it holds that task, and keeps it in the task's process only. A tenant's own scripts run as the same user as that process, and one that read the process could read the password. Advise tenants to bind a source that extracts read with a user that may only `select`.

### What was tried

On 28 November 2026, on Docker Compose and on Fly.io, two tenants' scripts ran on one worker host under load, side by side and one after the other on the same reused user. They had different users. They could not read another user's process environment or memory, signal it, or read the host's environment. They could not become root: no capabilities and no set-user-ID files. They could not read or write another user's files in `/tmp` and `/dev/shm`. A process left behind did not outlive its worker. The database, the object store, other apps of the Fly organization, the Fly machines API, cloud metadata and the control plane's other ports were all refused.

### Stopping

A stopping host asks each worker to finish for up to 30 seconds, ends it, and gives up 10 seconds later with "a worker could not be stopped and is left running". The Compose file gives the host `stop_grace_period: 60s` for that.

## Which mode to use

An instance whose tenants write code and do not trust each other runs `MANAGED_WORKERS=host`. `process` mode runs every tenant's scripts as one user, and fits an instance where only the operator writes code.

## Process mode

Without a worker host, the control plane starts workers itself. They can reach whatever the control plane reaches. So it starts one only for a tenant whose code only the operator writes.

A worker in process mode does not have the limits of a worker host:

- The control plane does not start it through `volvel-confine`. So the limits in [What a worker's process cannot do](#what-a-workers-process-cannot-do) do not apply to it.
- The rules in [The firewall](#the-firewall) are not loaded for it.

Use process mode only for tenants whose code you write. For any other tenant, run a worker host. In process mode, the control plane starts no worker for a tenant whose code someone else writes. That person can be a member or a group with `code:write` that holds no instance-wide role, or any service account. The tenant's Workers page says that it runs on standalone workers only.

A worker in this mode reads a data source for an extract through the control plane's own egress guard: a private address is refused unless `EGRESS_ALLOW` lists it, as for the control plane's own reads.

Workers in this mode run as a user other than the control plane's where the container may switch users, but one user for all tenants. The image starts the control plane on `node-cp` and workers on plain Node, which cannot switch back. Without `CAP_SETUID` and `CAP_SETGID` it starts the control plane on plain Node, says so, and workers run as the control plane's own user.

`MANAGED_WORKER_USER` has two values: `own` (the default) and `same`. `same` runs workers as the control plane's user for every tenant. By choosing it you say that everyone who writes code works for you.

With `own`, workers run as one user that is not the control plane's, and that same user runs every tenant's workers. Only a worker host gives each worker a user and a directory of its own. In process mode, tenants can therefore signal each other's script processes and read each other's bundle cache directory, so the mode fits a site where everyone who writes code works for you.

This is the mode for development, and for a single site where only the operator writes code.

## What is not there

- **No sandbox.** A script's process runs as its worker's user with no further container. It can reach the network, and the files that user can read. A worker host separates tenants by user, directory and firewall. It does not give each run a box of its own. Per-run namespaces or a virtual machine per tenant are planned (issue #37) and not built.
- A worker never gives its credential to a script's process. Every call a script makes goes through the worker, and only for its own run.
- A script sees the list of processes on its machine and their command lines.
- All workers of a host share one network namespace. The firewall keeps them apart by user.
- A worker that runs as root at start reads its credential, then changes to its user before it runs a script. Its scripts cannot read its memory. A worker host that runs as root starts each worker in this way. In process mode, a control plane that runs as root does the same, unless `MANAGED_WORKER_USER` is `same`.
- A worker that starts as its user from the beginning is different. On a kernel without Yama `ptrace_scope`, or where it is 0, a script can read that worker's memory, and so the worker's credential, which is its own tenant's credential. This is the case when a worker host that does not run as root starts the worker. It is also the case in process mode with `MANAGED_WORKER_USER=same`, or with the image's control plane, which runs as `node-cp`.
- A process a script starts outlives the script's time and memory limits, until its worker ends.
- Fly's kernel has no Yama `ptrace_scope`. Reading another user's process still needs a capability no worker has. Where `kernel.yama.ptrace_scope` is 0, a worker warns at start.

Run a tenant you do not trust on a worker of its own, on a machine of its own. See [Run a standalone worker](../../how-to/running/run-a-standalone-worker) and [Hardening](security-hardening).

## Lifetimes

| What | Value |
| --- | --- |
| A managed worker's credential | 24 hours |
| A managed worker with nothing to do exits after | 60 seconds |
| A worker waiting for work holds its request open | 20 seconds (25 at most) |
| A worker counts as alive for | 90 seconds after it was last heard from |

Related: [Sizing and scaling](sizing-and-scaling), [the settings](../../reference/settings).
