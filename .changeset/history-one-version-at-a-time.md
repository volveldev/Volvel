---
"@volvel/sdk": patch
---

### For tenant developers

- **A history shows one version of a key at a time.** This applies to a model with `history.at`. Before, a key could leave the SELECT and come back later with its old date. The table then had two versions of the key for the same period. Now the new version starts when the last version ended. Versions already in your tables do not change.
- **A history run stops if the SELECT gives a key twice.** Before, the run could succeed and keep the values of either row. Now the run fails, writes nothing and names the keys. If a model starts to fail after this update, make its SELECT give one row for each key.
- **A full refresh of a merge model names the keys that its SELECT gives twice.** Before, it failed with a general database error. The table keeps its rows, as before.
