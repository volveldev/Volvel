---
"@volvel/sdk": patch
---

### For operators

- **A run no longer fails because the file storage did not answer when a worker took it.** The run
  goes back to the queue, uses no attempt, and starts when the storage answers. Until then its
  error says that the file storage did not answer. Runs that need no file from the storage start in
  the meantime. Before, such a run failed with "The run timed out, or its worker stopped
  responding" if it had no retries left.
