---
"@volvel/sdk": minor
---

### For operators

- **A bad message from a script's process fails only that run.**
  The worker now talks to each script's process on a pipe of its own, and it limits the size of each
  message. If a message is not in the form that Volvel's runner writes, that run fails. The worker
  goes on to the next run.
- **A run whose worker stops now fails at once.**
  If its script allows retries, the run is tried again. This is true for a worker that the control
  plane or a worker host starts. A run on a worker that you start yourself ends 30 seconds after the
  worker's last heartbeat.
- **A script's process is stopped 6 seconds after its run's time limit.**
  The worker also stops the processes that the script started. The time counts from the start of the
  process, and the worker stops it even when it sends nothing.
- **A worker that starts as root switches to the user that `VOLVEL_WORKER_USER` names.**
  A worker host or a control plane that runs as root starts each worker in this way. The worker then
  checks its user, and does not start if it still holds the root user, the root group or a
  capability. `VOLVEL_WORKER_USER` must name a user and a group other than root.
- **With `volvel-confine`, each script's process is confined too.**
  A worker host that uses `volvel-confine` starts each script's process through it. With Landlock
  ABI 6 or later, each process has a Landlock domain of its own, with the signal scope, inside its
  worker's.
- **Upgrade the instance before your standalone workers.**
  If a newer worker reports to an older instance, its run output is saved as empty.

### For tenant developers

- **A log line with values that JSON cannot hold is kept, with a note in their place.**
  A `BigInt` and an object that holds itself are examples. If the fields of a log line are not an
  object, they are kept as a note too. The run goes on.
- **A long log line is kept, cut.**
  The control plane keeps the first 8,000 characters of a message, as before. The worker sends at
  most 64 KB of a message. If the control plane refuses a line because of its size, the worker sends
  the line again, cut.
- **A worker sends log lines at each heartbeat, and also as soon as 512 KB of them wait.**
  It keeps up to 16 MB of lines that the control plane did not take. Past that, it drops the oldest
  lines first, and the run says how many lines it lost.
- **A script's process has at most 16 calls in progress.**
  A 17th call waits until one ends. The calls of the SDK wait in the same way.
- **A call with a body of more than 36 MB fails, and the run goes on.**
  The error says the size. A call with a body that JSON cannot write also fails, and the run goes
  on.
- **A script's process that sends its worker an unknown message fails its run.**
  Such a message is one that Volvel's runner, the code that starts your script, does not send. The
  run's error starts with "Its worker stopped the script: its process sent", and then says what was
  wrong. The calls of the SDK do not change.
- **A script cannot use `process.send` to talk to its worker.**
  The runner does not use Node's IPC channel. Use the context that the script is given.
