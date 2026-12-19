---
"@volvel/sdk": minor
---

### For operators

- **A managed worker reaches name servers only on port 53.**
  On the worker host itself, only Docker's name server at `127.0.0.11` is open to workers. The host
  refuses any other name server on the worker host, such as `127.0.0.53`, and logs a warning that
  names it.
- **The firewall refuses more addresses to workers.**
  It refuses loopback, link-local, broadcast and multicast addresses, and the worker host's own
  addresses. `WORKER_EGRESS_ALLOW` does not open them.
- **The worker host starts each worker through `volvel-confine`.**
  This program is in the image, and `VOLVEL_CONFINE` can name another path to it. At start, the host
  checks it and logs "workers are confined". If the program is missing, or its limits do not hold,
  the host starts no worker.
- **The worker host sets kernel limits for workers.**
  `deploy/compose/compose.yaml` now sets `sysctls` on the worker host: no System V IPC, and no port
  below 1024 for workers. If you run the worker host with your own Compose file, add the same
  `sysctls`.
- **Where it can, the worker host sets these limits itself.**
  It does so on Fly, and there it also turns `io_uring` off. It logs a warning for each limit that
  it cannot set.
- **The worker host closes every place that every user can write.**
  This now includes `/run/lock`, `/var/lock` and `/dev/mqueue`. At start, the host also finds any
  other such place, closes it and logs a warning. The image build stops if the image has such a
  place that the host does not know.
- **The worker host empties a worker's user before it gives the user to another worker.**
  This now includes the user's System V objects. If something stays, the host holds the user back
  and sweeps it again every 60 seconds. Before, it held the user back until the host restarted.

### For tenant developers

- **A script on a managed worker cannot make a unix socket or use System V IPC.**
  `socket()` makes only IPv4, IPv6 and netlink routing sockets. A unix socket, a vsock socket or any
  other kind fails with `EACCES`, and so does `net.createServer().listen()` on a socket path.
- **Some other system calls fail on a managed worker too.**
  System V shared memory, message queues, semaphores and the kernel keyring fail with `EPERM`, and
  `io_uring` fails with `ENOSYS`. The other system calls that Docker refuses by default are refused
  on every platform, Fly included.
- **Pipes to a child process still work.**
  To reach a service, use TCP. To pass data to a child process, use its pipes.
