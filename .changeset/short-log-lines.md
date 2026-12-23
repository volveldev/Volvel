---
"@volvel/sdk": patch
---

### For tenant developers

- **A script that writes many short log lines keeps them all.** Before, a script that wrote 12,000 short lines in eight seconds lost about 4,900 of them, and the instance worked all the time. The worker now sends the lines each time 500 of them wait. A loop that writes more than 5,000 lines and never waits for anything can still lose the oldest lines. The page "How scripts run" says why, and what to do.
