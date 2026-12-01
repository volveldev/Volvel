---
"@volvel/sdk": patch
---

### For tenant developers

- **A row rule can follow a second reference.** A rule's `column` can be a path of up to three steps, two references and then the column it compares, such as `pet.client.code`: a visit request is read by the person whose client code is on the client of its pet. All three rule kinds take one. The tables on the way keep their own rules, which do not change the answer, and the chain is read once for each request, by its keys.
- **Each step of the path is checked, and named when it is wrong.** A deploy, and a save in the console, refuses a path with a step that is missing or is not a reference, a table that is not there, a last column that is missing or cannot be compared, or more than three steps. A column that any step reads, such as the pet's `client` as well as the client's `code`, cannot be removed or renamed while a rule reads it.
- **The rule editor offers the columns two references away.** In **Column**, under "Through pet, then its client, a row of clients", and the rule says it in words: "People whose client_id is in the code of the client of its pet may read the row."
