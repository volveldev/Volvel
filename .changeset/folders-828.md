---
"@volvel/sdk": minor
---

### For tenant developers

- **A folder move writes the new path in every field that names a moved resource.** Before, the
  move did not change a flow step's `with` lists, such as the event of a `tell` step. The deploy
  of such a move was refused. The move now also changes these fields: the flows that a step may
  start (`allow`), the table of a form field (`x-row-of`), and the path in a widget's step that
  starts a flow or a script.
- **A move of a folder of pages changes the app that serves them.** An app's `docs` says the new
  folder.
