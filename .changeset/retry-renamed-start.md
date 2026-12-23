---
"@volvel/sdk": patch
---

### For tenant developers

- **A retry finds the start of the flow after a rename.** You can rename a start step, keep its `key`, and then retry an older run on the new version. Before, the retry was refused. If a step that succeeded uses the start's name in an expression, the rename changes that step too. In that case, retry the run from the start. If the start is not in the new version, the question before the retry now says so.
