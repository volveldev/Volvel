---
"@volvel/sdk": minor
---

### For operators

- **The worker host works on Fly.** Fly runs every process of an app as the image's user, and
  the worker host must be root, so it could not start a single worker there. The image now
  starts as root. The control plane gives that up before it starts and runs as `node`, as before,
  and a standalone worker does the same once it has read its credential. Only the worker host
  stays root. If your platform refuses images that start as root (Kubernetes' `runAsNonRoot`),
  run the control plane and standalone workers as user `1000`.
- **One tenant's script can no longer wait for another tenant's worker.** Each worker runs as a
  Unix user of its own, taken from a range and handed on when the worker ends. A script could
  leave a process behind, which then shared a user with the next tenant's worker given that
  user. It could read that worker's files, change the code it keeps, and signal its scripts.
  Before a user is handed on, the worker host now kills every process of it and removes its
  files from `/tmp`, `/var/tmp` and `/dev/shm`.
- **The worker host's firewall is written with nftables, all of it or none.** Fly's kernel
  refused every per-user iptables rule, while the worker host said the rules were in place, so
  workers there could reach any address on the organization's private network, other apps'
  databases included. The rules are now one nftables table, loaded at once and read back. A
  worker host whose rules cannot be loaded stops with an error, instead of starting workers
  without them. The image carries `nftables` in place of `iptables`.
- **Workers write in no place they share.** In the worker host's container, `/tmp`, `/var/tmp`
  and `/dev/shm` are closed to workers' users: each worker keeps its temporary files in a directory
  of its own, as it did. A shared place let one tenant's script leave a file for another's to read,
  or one under a name another's would use.
- **No program in the image runs as its file's owner.** `su`, `mount`, `passwd` and the rest
  are no way up for a script.
