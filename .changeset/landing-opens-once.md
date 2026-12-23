---
"@volvel/sdk": patch
---

### For tenant developers

- **A code model or an extract no longer fails because one answer was lost as it started to send its
  rows.** The worker now asks up to six times, as it does for the rows and for the end of them.
  Before, the run failed with "Opening the landing got no answer".
- **The same request sent twice no longer stops a model run.** Before, a second copy
  sometimes dropped the rows of the first, and the run said that another attempt had started.
