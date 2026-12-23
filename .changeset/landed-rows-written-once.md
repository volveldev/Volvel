---
"@volvel/sdk": patch
---

### For tenant developers

- **A code model with retries writes the rows of one attempt only.** Before, a worker that stopped
  after it sent all its rows caused a second attempt, which sent its own. A model with `append` then
  sometimes got the rows of both. In other cases the run said that it failed, although its rows were
  in the table. Now the second attempt sees that the rows are there and does not run the code again.
