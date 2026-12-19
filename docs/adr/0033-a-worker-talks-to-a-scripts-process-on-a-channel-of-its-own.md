# Decision 0033: a worker talks to a script's process on a channel of its own

Status: **accepted**, 2026-12-19. For 0.14.0.
Date: 2026-12-19.
Prompted by: the hardening milestone for 0.14.0 ("v0.14.0: hardening").
Supersedes: in decision 0017, the sentence of section 4 about the runner's IPC, and the consequence "The runner's IPC becomes `serialization: "advanced"`". The runner no longer uses Node's IPC.
Builds on: decisions 0001 (the execution boundary), 0016 §8 (a chunk of landed rows crosses as bytes).

## Summary

Each attempt runs in a process of its own (decision 0001). A script runs in that process, so the process can write anything to its worker. The worker treats each message from it as a request from the script. It reads a message only after it checks the message's size, and it uses a message only after it checks the message's shape. A message that does not fit fails that attempt. The worker goes on with the next one.

## Decision

### 1. The channel

The worker starts the runner with `spawn`, with a pipe on file descriptor 3, and not with Node's IPC. Both sides use `openChannel` (`packages/worker/src/channel.ts`). A message is the length of its head in 4 bytes, then the head as V8 writes it. A head can name `bulk`, a number of bytes that follow it. The worker does not read the bulk as V8's. It hands the bulk on as a buffer.

### 2. Sizes

The worker reads at most 256 KB of one head and 36 MB of one bulk (`RUNNER_LIMITS`, `BULK_BYTES`). It checks a length when the length arrives, before it reads what follows. Then it makes one buffer of that length and copies each part into it as the part arrives. A message that comes in many small parts uses the same memory as one that comes whole. A stored file of 25 MB, as base64 in a call's body, is the largest message that the runner sends.

### 3. What crosses as what

A head holds names, numbers and the words of a failure. Each value that a script made crosses after the head, as JSON text (`FromRunner` in `runner.ts`):

| Message | Head | Bulk |
| --- | --- | --- |
| `log` | the time, the level, the length of the message | the message, then its fields as JSON text |
| `call` | the id, the method, the path | the body as JSON text |
| `land` | the id and the landing call | a chunk's bytes |
| `done` | nothing, or `over` with the size of an output past the limit | the output as JSON text |
| `failed` | the message and the stack | what a check read, as JSON text |

The worker does not build objects from what a script made. It reads JSON text only when the text is small: the fields of a log line up to 32 KB, and what a check read up to 64 KB. The control plane reads the rest, under its own limits.

The worker does not write its own values into a script's text. It sends them in places that the text does not reach:

- A call's body goes on as the script's process wrote it (`JsonText` in `worker.ts`). The worker puts the attempt in the query, `?attempt=`. The control plane reads the attempt from the query first.
- An attempt's end goes as an object that the worker writes. The output is in it as one string, `outputJson`, and a task's result as `resultJson`. The control plane reads that string as JSON. Text that is not one JSON value is refused with "The output is not JSON." The attempt, `peakMb` and `logsLost` are the worker's.

### 4. Checks

`readFromRunner` (`packages/worker/src/from-runner.ts`) checks the type of each value of a head. A message that is not as the runner writes it fails its attempt with "Its worker stopped the script: its process sent", then what was wrong. A throw in the code that handles a message fails that attempt alone. The worker reads nothing more from that process.

The worker also limits how much one process can make it hold:

- It keeps 64 KB of a log line's message. The runner sends no more. (It was 4 MB at first: a line of that size, in its request, was over the control plane's 4 MB body limit for logs, and was lost.)
- It keeps 5,000 log lines, and 16 MB of them, that wait to be sent. Past either limit, the oldest lines go first, and the run says how many it lost.
- It has 16 calls of one process in progress at most (`CALLS_AT_ONCE`). With 16 in progress, it reads nothing more from that process until one ends. The process's next message waits in the pipe.

### 5. Ends

The runner leads a process group of its own. When the worker ends the process, it ends the group. A timer that starts with the process ends the group 6 seconds past the time limit of its attempt, whatever the process sends. The worker host ends every process of a worker's user when the worker ends.

When a worker ends, the attempts that it held end too. The control plane and a worker host each say when a worker that they started ends: the control plane when its process exits, and a worker host with `/worker-host/leases/:id/ended`. Both revoke the worker's credential with `endManagedSlot`. That fails each run that a worker of the credential holds, with "Its worker stopped before this ended.", and the run is tried again if its script allows retries. It fails each task that the worker holds in the same way. A worker that a person starts is not watched in this way. Its runs end when its heartbeat stops, after 30 seconds.

A worker that its worker host starts through `volvel-confine` has `VOLVEL_CONFINE`, and it starts each script's process through the same program. The script's process then has a Landlock domain of its own inside the worker's. With Landlock ABI 6 or later, that domain has the signal scope, so the script's process signals only processes in its own domain. The worker, in the domain outside it, ends it as before.

### 6. The worker's user

A worker that the worker host starts runs as root until it reads its credential. Then it becomes the user that `VOLVEL_WORKER_USER` names. A control plane that runs as root starts its managed workers in the same way. `VOLVEL_WORKER_USER` must name a user and a group other than root.

After it changes its user, the worker reads `/proc/self/status`. It goes on only if no user id and no group id is 0, if it holds no capability, and if `/proc/self/environ` belongs to root, as it does for a process that changed its user. If not, it stops with a message that says why.

A control plane on `node-cp` is not root. It starts each managed worker as the worker's user (`MANAGED_WORKER_USER`), and that worker does not change its user, so the check above does not apply to it. The image's control plane runs on `node-cp`. A worker host gives each worker a user that the worker changes to.

## Consequences

- Code in a script's process cannot use `process.send`. It uses the context that it is given.
- A worker that a person starts as an ordinary user does not change its user. Run the worker image as root, which becomes `node`, or use the worker host.
- A managed worker of the image's control plane runs as its user from its start (§6). An operator who wants each worker to change its user uses the worker host.
- The worker host and the control plane need no new setting. A worker host that starts its workers through `volvel-confine` starts each script's process through it too.
- A script's process that makes many calls at once waits for its earlier calls. The calls of the SDK see no change but the wait.
