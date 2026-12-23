---
"@volvel/sdk": patch
---

### For tenant developers

- **The flow editor opens a draft with a value of the wrong kind.** An example is `input: {}` where
  an expression belongs. The API can save such a draft, because a draft may be unfinished. Before,
  an error took the place of the editor. Now the editor names the step and the field, and shows the
  value. You can give the field a new value there, or remove the wrong one. Until you do, a save
  keeps the value as it was.
- **One such draft no longer keeps the lists of its workspace from opening.** The list of flows, the
  list of drafts and the list of what uses what could answer "Internal Server Error" (500) for
  everyone in the workspace.
