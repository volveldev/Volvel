---
"@volvel/sdk": patch
---

- **What a task's ending writes is there as soon as the task says it ended.** A script's input and
  output read from its code, a connection's Test result and a run's alert status were written a
  moment after their task was marked finished, so a screen that waited for the task could show
  the old value. Both are now one change.
