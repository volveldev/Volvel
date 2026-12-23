---
"@volvel/sdk": patch
---

### For tenant developers

- **What a person types for one record is never saved in another.** On a page where a Record detail
  shows the row chosen in a table, a field stayed open when another row was chosen, and its text was
  then saved in that other record. Look at such pages if people edit records there.
- **A field of a Record detail is saved when the person leaves it,** as a cell of the grid is: with a
  click somewhere else, the Tab key, or another row. It is saved in the record it was opened for.
  Escape still puts back what was there. If it cannot be saved after the person left, a notice says so.
- **A form says what was not saved.** When another record is chosen before the form is sent, a notice
  says that what was typed for the first one was not saved.
- **An action waits for the record that was chosen.** While the next record loads, the buttons of the
  one before are gray, and say why.
