---
"@volvel/sdk": patch
---

### For tenant developers

- **A row rule can read an enum column.** "A group named in a column" and "People with a matching attribute" now take an enum column as well as a text one: an enum is held as text, so a group's key or an attribute can be one of its values. The console's rule editor offers enum columns for both. A rule on "The person named in a column" still needs a text or ID column.
- **Fernhill shows the table model as it is meant to be used.** Every table names a display column, so a reference reads as a name: pets as "Biscuit (George Lewis)", stock lines as "Canine DHPP vaccine, Northside". Clinics, statuses, species, visit reasons and stock categories are enums, picked from a list in Add row, filters and start forms. A visit points to its pet, an order to its stock line and a visit request to its pet by reference, and the copies of a pet's name and species on a visit are gone. `client_code` stays the client's code, because the portal's `client_id` attribute holds it and a rule cannot follow a reference. Run `setup.mjs --reset` to seed it again.
