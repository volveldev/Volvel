---
"@volvel/sdk": patch
---

### For tenant developers

- **An editor that was left open does not replace a colleague's newer draft.** Before, each new draft
  of a resource started at revision 1. If a draft that you had open was deployed or deleted, and a
  colleague then made a new one, your next save replaced it. Now a revision number is never used
  again, and your save is refused with the code `draft_changed`. If you use the API, do not expect
  the first draft of a resource to have revision 1: send back the `revision` that you read.
