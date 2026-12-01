---
"@volvel/sdk": patch
---

### For tenant developers

- **A retry that starts at once is no longer lost.** When a script with retries and no delay
  failed, another worker could take its next attempt in the moment the failure was being
  recorded. The run was then shown as waiting while that attempt ran, its result was refused,
  and the run waited until its time limit ran out before it was tried again or failed. The
  attempt is now kept, and its result recorded.
