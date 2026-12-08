---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant's line for a source with no worker says only what you need.** When the
  assistant reads a source only workers reach and no worker of its pool is online, what came back
  on its tool line says that no worker of the pool is online, and to start one. It no longer
  carries the note to the assistant not to read the source again, which the assistant still
  follows: it tells you once, and waits until you say a worker is running.
