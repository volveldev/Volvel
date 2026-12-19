---
"@volvel/sdk": minor
---

### For operators

- **A worker reads only checked messages from a script's process, with sizes that it limits.** It reads them on a pipe of its own. A message that is not as the runner writes it fails that run, and the worker goes on with the next run.
- **A run whose worker ends is failed at once.** If its script allows retries, the run is tried again. This is true for a worker that the control plane or a worker host starts. A run on a worker that you start yourself ends 30 seconds after the worker's last heartbeat.
- **A worker ends a script's process, and the processes that the script started, 6 seconds after the time limit of its run.** The time counts from the start of the process. The worker does this even when the process sends nothing.
- **A worker that starts as root becomes the user that `VOLVEL_WORKER_USER` names, and then checks its user.** A worker host that runs as root, and a control plane that runs as root, start each worker in this way. If it still holds the root user, the root group or a capability, it does not start. `VOLVEL_WORKER_USER` must name a user and a group other than root.
- **A worker host that uses `volvel-confine` starts each script's process through it too.** With Landlock ABI 6 or later, each script's process has a Landlock domain of its own, with the signal scope, inside its worker's.
- **Upgrade the instance before your standalone workers.** A newer worker that reports to an older instance has its run output saved as empty.

### For tenant developers

- **A log line keeps a note in place of fields that JSON cannot hold.** A `BigInt` or an object that holds itself are examples. Fields that are not an object also keep a note. The run goes on.
- **A long log line is kept, cut.** The control plane keeps the first 8,000 characters of its message, as it did. The worker sends 64 KB of a message at most. If the control plane refuses a line because of its size, the worker sends the line again, cut.
- **A worker sends log lines at each heartbeat, and also as soon as 512 KB of them wait.** It keeps 16 MB of lines that the control plane did not take. Past that, the oldest lines go first. The run says how many lines it lost.
- **A script's process has 16 calls in progress at most.** A call past the 16th waits until one ends. The calls of the SDK wait in the same way.
- **A call with a body of more than 36 MB fails, and the run goes on.** The error says the size. A call with a body that JSON cannot write also fails, and the run goes on.
- **A script's process that sends its worker a message that the runner does not send fails its run.** The run's error starts with "Its worker stopped the script: its process sent", then says what was wrong. The calls of the SDK are not changed.
- **A script cannot use `process.send` to talk to its worker.** The runner does not use Node's IPC channel. Use the context that the script is given.
