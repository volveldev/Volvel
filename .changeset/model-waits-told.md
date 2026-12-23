---
"@volvel/sdk": patch
---

### For operators

- **The failure alert now also comes for a model that waits long for a worker.** If a model has waited 30 minutes behind busy workers, Volvel sends the workspace's failure alert once: "Still waiting for a worker". The run goes on waiting.

### For tenant developers

- **The page of a run says why a model still waits for a worker.** It says one of these: no worker is connected, the connected workers do not take such work, or they are busy.
- **What happens to a model that waits for a worker depends on the reason:**
  - The connected workers do not take its kind of work: the run fails after 10 minutes, and its error now says why. An example is an old worker that cannot copy tables from a data source. The error then says to upgrade the workers or to start another one.
  - No worker is connected: the run fails after 10 minutes, as before.
  - The workers are busy: the run waits for its turn. After 30 minutes, the workspace's failure alert is sent once.
