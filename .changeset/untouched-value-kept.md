---
"@volvel/sdk": patch
---

### For operators

- **A save does not change a value that you did not change.** A field can show less than the value holds. For example, 1234.5 cents shows as 12.35 in the details of a record. Before, Enter with nothing typed saved 12.35. A price of 0.0125 dollars became 0.01, and a long number lost its last digits. Now the value stays as it is, and nothing is saved.
- **A date and time keeps its seconds.** This is for a cell in a table's rows and for a column's default in **Rules**. Before, a save with no change to the time cut the parts of a second.

### For tenant developers

- **`Form` of `@volvel/ui` keeps the seconds of a date and time that nobody changed.** Before, a change of any other field cut the time to its minute in `onSubmit`.
