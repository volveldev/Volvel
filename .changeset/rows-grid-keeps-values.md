---
"@volvel/sdk": patch
---

### For tenant developers

- **A text with several lines keeps its lines when you edit it in a table.** Before, a change of one letter in the cell joined all the lines. This applies to the rows of a table and of a data source in the console. In the cell, Enter saves and Shift+Enter adds a line. A text whose lines were already joined stays joined.
- **You can select a choice in a table cell with the arrow keys.** The cell saves the choice when you press Enter or leave the cell. Escape puts the old value back. Before, each press of an arrow key saved a value.
- **A cell that you open and leave without a change saves nothing.** This is also true when another person changes the value while the cell is open. Their value stays.
- **Text that you type in a second cell stays while the first cell is saved.** Before, the second cell closed when the save of the first one ended, and the text was lost.
- **Text that you type while a row is saved stays in its field.** Before, the text was lost when the console said "Row saved."
- **The cell that you type in stays with its row when the rows change places.** If the row leaves the list, because someone deleted it or a filter does not match it any more, the console says which change was not saved. **Copy what I entered** gives you the text back.
