---
"@volvel/sdk": minor
---

### For operators

- **Importing a tenant checks every table and model definition first.**
  Volvel checks the definitions and the bundles in an export archive as a deploy checks them. It
  also checks each table's row rules before it puts them in place.
- **An import refuses a row rule that names an attribute that is not a plain name.**
  A plain name starts with a lowercase letter, and holds only lowercase letters, digits and `_`. The
  whole archive is refused, and nothing is written.
- **A table whose stored row rules are not valid admits no rows.**
  Volvel looks for such tables when a data store opens. The instance log names each one, and the
  other tables work as before.
- **To fix such a table, deploy it with valid rules.**
  A deploy that needs to compile such rules again is refused, and its message names the table.
