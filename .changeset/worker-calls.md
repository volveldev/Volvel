---
"@volvel/sdk": minor
---

### For operators

- **The worker's image starts as root to read its credential file, then runs as `node`, uid 10001.** Its scripts run as `node` too, so they cannot read a file that is readable by its owner alone. Before, the image ran as `node`, uid 1000, and the file had to be readable by uid 1000. Keep `worker-token` at mode 600, as `umask 077` in the guide makes it. If your own user is uid 10001, give the file to root.
- **A worker that is started as root does not start while its scripts' user can read its credential file.** It says which file, and how to fix it. A worker that is started as another user logs a warning in that case. `--token-stdin` keeps the credential from its scripts.
- **The worker's image names no user of its own.** Kubernetes `runAsNonRoot` refuses it. With `runAsUser: 10001` it starts and warns, so give it the credential with `--token-stdin`. The root start needs the capabilities `SETUID` and `SETGID`, and `DAC_OVERRIDE` when root does not own the file. Docker gives all three by default. `docker exec` into the container opens a shell as root.

### For tenant developers

- **The worker builds each call's address itself, from the run's own address and the names in the call.** It refuses a name that is empty, a name that is one or two dots, and a name that holds a control character. The calls of the SDK are not changed.
- **A landing session is named by its ID.** The worker refuses a landing call whose session is not an ID, or whose chunk number or first row is not a whole number from 1.
