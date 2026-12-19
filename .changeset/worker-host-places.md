---
"@volvel/sdk": minor
---

### For operators

- **A managed worker reaches the name servers on port 53 alone.** On the worker host itself, only Docker's name server at `127.0.0.11` is open to workers. The host refuses any other name server on the worker host, such as `127.0.0.53`, and logs a warning that names it.
- **The firewall refuses more addresses to workers.** It refuses loopback, link-local, broadcast, multicast and the worker host's own addresses. `WORKER_EGRESS_ALLOW` does not open them.
- **The worker host starts each worker through `volvel-confine`.** This program is in the image. At start, the host checks it and logs "workers are confined". If the program is missing, or its limits do not hold, the host starts no worker. `VOLVEL_CONFINE` names another path to it.
- **The worker host sets kernel limits for workers.** `deploy/compose/compose.yaml` now sets `sysctls` on the worker host: no System V IPC, and no port below 1024 for workers. If you run the worker host with your own Compose file, add the same `sysctls`. On Fly, the host sets the limits itself, and also turns `io_uring` off. Otherwise it logs a warning for each limit that it cannot set.
- **The worker host closes every place that every user can write.** This now includes `/run/lock`, `/var/lock` and `/dev/mqueue`. At start, the host also finds any other such place, closes it and logs a warning. The image build stops if the image has such a place that the host does not know.
- **The worker host empties a worker's user before it gives the user again.** This now includes the System V objects of the user. If something stays, the host keeps the user back and sweeps it again every 60 seconds. Before, it kept the user back until the host restarted.

### For tenant developers

- **A script on a managed worker cannot make a unix socket or use System V IPC.** `socket()` makes only IPv4, IPv6 and netlink routing sockets. A unix socket, a vsock socket or any other kind fails with `EACCES`, and `net.createServer().listen()` on a socket path fails too. System V shared memory, message queues, semaphores and the kernel keyring fail with `EPERM`, and `io_uring` fails with `ENOSYS`. The other system calls that Docker refuses by default are refused on every platform, Fly included. Pipes to a child process still work. To reach a service, use TCP. To pass data to a child process, use its pipes.
