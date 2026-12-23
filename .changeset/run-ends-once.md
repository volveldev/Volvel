---
"@volvel/sdk": patch
---

- **A run ends once.** A run that a person canceled stays canceled. Before, a run could change to
  Succeeded if its worker reported at the same moment.
- **A run no longer stays Running when Volvel could not store its output the first time.** The
  worker sends the result again, and Volvel takes it.

### For operators

- **Volvel ends the runs that were stuck in Running.** After the upgrade, Volvel marks as Failed
  each run that is Running, has no job left in the queue, and was silent for five minutes. This
  can send the failure alerts of those runs. Volvel did not save how these runs ended. Check what
  the script did before you start such a run again.
