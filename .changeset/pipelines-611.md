---
"@volvel/sdk": patch
---

### For tenant developers

- **An extract's preview answers about half a second sooner.** A worker's task that reads a data
  source (a preview, an extract's run, or finding a source's tables) no longer loads the whole
  definitions package before it connects: a 50-row preview took about 540 ms on the worker, and
  now takes about 135 ms.
