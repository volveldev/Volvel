---
"@volvel/sdk": minor
---

### For tenant developers

- **A history model that dates changes by a day keeps the last change of the day.** This applies when
  `history.at` is a date column. Before, a second change to a key on the same day stopped the model,
  and it stayed stopped until the source gave a later date. Now the version of that day takes the new
  values. The values that were replaced within the day are not kept as a version. If you need every
  change, use a timestamp column.
- **You do not have to do anything.** A model that stopped for this reason works again at its next run.
- **What does not change.** A change with an earlier day still stops the run. With a timestamp column,
  two changes at exactly the same time still stop the run, and the message names the key.
