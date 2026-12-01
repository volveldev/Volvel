---
"@volvel/sdk": patch
---

### For tenant developers

- **A chart, a pivot and a table's groups name a reference's rows.** A breakdown by a reference column, such as visits by clinic, is drawn with the name of each row it points to ("Northside"), where it showed the row's ID. A summary's data now carries `names` (each row's display, by breakdown and ID) and `keys` (the value a link names the row by), and a tenant widget's view is given both.
- **A pressed bar or cell narrows by a link that lasts.** A group handed on by a chart or a pivot names a reference's row by its key, such as a clinic's `code`. A page filter it narrows reads `f.clinic="hilltop"`, shows "Hilltop" in its box, and the link opens the same way after the rows are made again. The rows behind a group take the key as well.
- **Fernhill links clients and clinics with real references.** Every `clinic` (and a client's `home_clinic`) points to a row of `clinics`, and a pet, a visit and an invoice point to their `client`. The rules read through them: `clinic.code` in the person's groups, `client.code` against the `client_id` attribute, and `pet.client.code` on a visit request, so George sees only his rows and each clinic's front desk only its clinic's, as before. The clinics are named Northside, Riverside and Hilltop. The apps filter by the clinic's name, keep `f.clinic="riverside"` links, and find visits and invoices by the client's name or code. Scripts, events, the agent and the public form still name a clinic by its code. The Reorder button runs a new script, `inventory/reorder-line`, which says the line is low with its clinic's code. Run `setup.mjs --reset` to seed it again.
