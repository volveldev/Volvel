---
"@volvel/sdk": patch
---

### For tenant developers

- **A row rule can read a column of the row a reference points to.** Write the reference and the column in the rule's `column`, such as `pet.client_code` or `clinic.code`: "The person named in a column", "A group named in a column" and "People with a matching attribute" all take one. A table can then link to another by a real reference and still decide who sees each row from what the other row holds. A rule reads one step through a reference. The other table's own rules do not change the answer, and the other table is read once for each request, by its keys.
- **A path that does not lead anywhere is refused, naming it.** A deploy, and a save in the console, refuses a rule whose path names a reference the table does not have, a column that is not a reference, or a column the other table does not have or a rule cannot compare. A column a rule reads this way cannot be removed or renamed from the other table while the rule reads it.
- **The console's rule editor offers the columns of the tables a table's references point to.** In **Column**, each reference has its own group, "Through pet, a row of pets", and a rule that reads through one says so: "People whose client_id is in the client_code of its pet may read the row."
- **See it as reads as the table does.** The rows it lists for a person or a group show a reference by the row it points to, such as "Willow (George Lewis)", and an enum by its label, where they showed an ID and the stored value.
- **Fernhill's visit requests keep no client code of their own.** Their rule reads `pet.client_code`, so the request a pet owner asks for in the portal is theirs by its pet, and Take a visit request asks for the pet alone. Run `setup.mjs --reset` to seed it again.
