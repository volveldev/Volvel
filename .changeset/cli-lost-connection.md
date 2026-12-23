---
"@volvel/sdk": patch
---

### For tenant developers

- **A CLI command that follows a run goes on after a lost connection.** Before, one request without
  an answer, for example while the instance restarted, ended `volvel logs -f`, `volvel run --remote`
  and `volvel run <model>` as if the run failed. Now they ask again for up to 2 minutes, and so do
  `volvel sources read`, `volvel sources test` and the start of `volvel tenant export`.
- **Exit code 6 says that the command does not know how it ended.** It is new. A command that stops
  following a run while the run goes on exits 6 and prints the command to follow it again. A deploy,
  a promotion, a rollback, a tenant import or a start of a run whose answer did not come back also
  exits 6 and says where to look. The CLI does not send such a request twice. `volvel sources read`
  now exits 6, not 1, when no worker answers in 30 seconds. If your CI script reads exit codes, add
  this one.
- **`volvel runs <id>` shows a flow run.** `volvel runs` listed flow runs, but their IDs gave "The
  run was not found." Now the command prints the state of the flow run and each step. `--json` gives
  the same as JSON.
- **`volvel logs <id> -f` follows a pipeline run.** Use the ID that `volvel run <model>` prints.
