---
"@volvel/sdk": minor
---

### For operators

- **Importing a tenant now checks every table and model definition before it is used.** Volvel checks a table or model definition in an export archive as a deploy checks it. It checks the bundles in the archive in the same way, and it checks a table's row rules before it puts them in place. If a table's row rule names an attribute that is not a plain name, the archive is refused and nothing is written. A plain name has lowercase letters, digits and `_`, and starts with a letter.
- **A table whose stored row rules are not valid admits no rows.** When a data store opens, Volvel looks for such a table. If it finds one, the table admits no rows, the instance log names the table, and the other tables work as before. To fix the table, deploy it with valid rules. If a deploy needs to compile such rules again, the deploy is refused, and the message names the table.
