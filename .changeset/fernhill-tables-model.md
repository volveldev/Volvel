---
"@volvel/sdk": patch
---

### For tenant developers

- **A row rule can read an enum column.** "A group named in a column" and "People with a matching attribute" now take an enum column as well as a text one: an enum is held as text, so a group's key or an attribute can be one of its values. The console's rule editor offers enum columns for both. A rule on "The person named in a column" still needs a text or ID column.
- **An enum column's filter offers its values.** In a table's rows, the filter box of an enum column lists its values as its cells read them, and finds rows by that label ("Checked in") as well as by the value it holds (`checked_in`). Before, only the value as spelled found anything.
- **An enum's condition choices say how many rows have each.** In the App Builder's "Only include rows where", the values of an enum column are ticked from its own list, each with its count of rows, as a text column's were.
- **A record's status chip is its `status`.** A detail or a sheet the builder makes shows a table's enum called `status` (or `state`) as the chip beside the heading, where it took the first enum of the table, such as a clinic.
- **Fernhill shows the table model as it is meant to be used.** Every table names a display column, so a reference reads as a name: pets as "Biscuit (George Lewis)", stock lines as "Canine DHPP vaccine, Northside". Clinics, statuses, species, visit reasons and stock categories are enums, picked from a list in Add row, filters and start forms. A visit points to its pet, an order to its stock line and a visit request to its pet by reference, and the copies of a pet's name and species on a visit are gone. `client_code` stays the client's code, because the portal's `client_id` attribute holds it and a rule cannot follow a reference. Run `setup.mjs --reset` to seed it again.
