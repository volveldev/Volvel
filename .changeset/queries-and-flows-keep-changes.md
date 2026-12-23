---
"@volvel/sdk": patch
---

### For tenant developers

- **The Queries screen shows only the rows of the query that is open.** Before, if you opened another query during a run, the rows of the first query showed below the second.
- **The Queries screen asks before you leave it with SQL that is not saved.** Before, a click on a link, Back or a closed tab lost the SQL. A query that you opened and did not change no longer shows "Not saved".
- **Undo takes back a step that you moved with Shift and an arrow key.** Several presses in quick succession are one change.
- **A flow that you can only read does not change.** Before, you could duplicate, cut or paste steps in a flow that a draft removes. The editor then showed "Saving…" and the text did not go away.
- **Ctrl+S saves a flow that you took over from the repository.** Before, the shortcut did nothing until you selected **Save draft** one time.
- **An empty page of a table says that the page is empty.** Before, it said that the table has no rows, also when earlier pages had rows.
