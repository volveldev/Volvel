---
"@volvel/sdk": minor
---

### For tenant developers

- **Breaking: the API refuses `null` for a field that does not take it.** Before, the API made `false`, `0` or an empty text of the `null`, and saved that. For example, `"triggersPaused": null` started the triggers of a workspace. The answer is now 400 and names the field, and nothing is changed. If your program sends `null` for such a field, send a value or leave the field out. The rows of a table still take `null`. Workers of earlier versions are not affected.
