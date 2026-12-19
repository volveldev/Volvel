---
"@volvel/sdk": minor
---

### For operators

- **The worker's image now runs as `node`, uid 10001, after it reads its credential file as root.**
  Its scripts run as `node` too, so they cannot read a file that only its owner can read. Before,
  the image ran as `node`, uid 1000, and the file had to be readable by uid 1000.
- **Keep `worker-token` at mode 600.**
  The `umask 077` step in the guide makes it so. If your own user is uid 10001, give the file to
  root.
- **A worker that is started as root does not start while its scripts' user can read its credential file.**
  It names the file and says how to fix it. A worker that is started as another user logs a warning
  instead. `--token-stdin` keeps the credential away from the worker's scripts.
- **Kubernetes `runAsNonRoot` refuses the worker's image.**
  The image names no user of its own. With `runAsUser: 10001` it starts and logs a warning, so give
  it the credential with `--token-stdin`.
- **The start as root needs the capabilities `SETUID` and `SETGID`.**
  It also needs `DAC_OVERRIDE` when root does not own the credential file. Docker gives all three by
  default. `docker exec` into the container opens a shell as root.

### For tenant developers

- **The worker builds each call's address itself.**
  It builds it from the run's own address and the names in the call. It refuses a name that is
  empty, `.` or `..`, or that holds a control character. The calls of the SDK do not change.
- **A landing call names its session by its ID.**
  The worker refuses a landing call whose session is not an ID. It also refuses a chunk number or a
  first row that is not a whole number from 1.
