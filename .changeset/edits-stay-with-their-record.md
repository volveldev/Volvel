---
"@volvel/sdk": patch
---

### For tenant developers

- **What a person types for one record is never saved in another.** On a page where a Record detail
  shows the row chosen in a table, a field stayed open when another row was chosen, and its text was
  then saved in that other record. Look at such pages if people edit records there.
- **A field of a Record detail is saved when the person leaves it,** as a cell of the grid is: with a
  click somewhere else, the Tab key, or another row. It is saved in the record it was opened for.
  Escape still puts back what was there. If it cannot be saved after the person left, a notice says
  so, with what was typed when it is short.
- **Half a number or half a date is not saved as empty.** A field or a form with `5e`, or with a date
  that cannot be read, is not saved, and the field says "This is not a number." or "This is not a
  date." Before, it saved an empty value over the one the record had. Look at your records if people
  edit numbers and dates in forms.
- **A refresh that fails keeps the record on screen,** with the error above it. A field or a form
  that is open keeps what was typed.
- **An amount of money with other letters is refused.** `12abc` was read as 12, and so was `€12` in a
  field for dollars. The code, sign and name of the field's own currency may still be typed with the
  amount, such as `12 USD`.
- **A form says what was not saved.** When another record is chosen before the form is sent, a notice
  says that what was typed for the first one was not saved.
- **A record that a person may no longer read leaves the screen.** What was being typed for it is not
  sent, and a notice says so.
- **An action waits for the record that was chosen.** While the next record loads, the buttons of the
  one before are gray, and say why.
