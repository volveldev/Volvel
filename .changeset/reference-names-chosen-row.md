---
"@volvel/sdk": patch
---

### For tenant developers

- **A reference field names its chosen row, wherever that row falls.** A form's reference field used to show a row's ID when the chosen row wasn't among the 50 it lists before you type. Editing an invoice whose client is past the first 50 is one example. The field now shows the row's name at once. The console's add-row and edit-row picker already did this. A chosen row that your row rules hide now shows as "A row you can't see" in both places, never as an ID.
- **Enter no longer sends a form by surprise.** When a reference field's list is open and no row is highlighted, Enter closes the list. Before, it sent the form.
- **`widget-choices` names chosen rows.** Pass `chosen` (row IDs, separated by commas, at most 50). The answer's `named` gives the ones the caller may read, by display name. In a widget, `choices(input, column, search, chosen)` returns them as `named`.
