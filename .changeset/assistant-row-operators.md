---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant no longer tries two filter operators that do not exist.** When it read or counted rows, it could use `not_in` or `starts_with`. Volvel refused them, and the assistant had to try again. It now knows the operators that the rows API has. It also knows that `ne` does not find the rows with no value.
