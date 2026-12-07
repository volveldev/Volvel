---
"@volvel/worker": patch
---

### For tenant developers

- **A landing that fails gives the refusal that failed it.** When a value in one chunk did not
  fit its column, `landRows` and `Lander.commit` could throw the `409` of another chunk sent at the
  same time, which found the session already ended, rather than the chunk's own `400`. They now
  wait for every chunk on its way and throw the refusal that says why.
