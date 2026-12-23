---
"@volvel/sdk": patch
---

### For tenant developers

- **A history shows one version of a key at a time.** This applies to a model with `history.at`. Before, a key could leave the SELECT and come back later with its old date. The table then had two versions of the key for the same period. Now the new version starts when the last version ended. If a later change has a date before that start, the version takes the new values in place. The values it held since the key came back are then not kept as a version. Versions already in your tables do not change. If a key already has versions that overlap, a later change to it can add one more. This happens when the change has a date before the old version ended. To get a history with no overlaps, deploy the model at a new path. The new table starts its history again, so it does not have the versions of the old table.
- **A history run stops if the SELECT gives a key twice.** Before, the run could succeed and keep the values of either row. Now the run fails, writes nothing and names the keys. If a model starts to fail after this update, make its SELECT give one row for each key.
- **A full refresh of a merge model names the keys that its SELECT gives twice.** Before, it failed with a general database error. The table keeps its rows, as before.
