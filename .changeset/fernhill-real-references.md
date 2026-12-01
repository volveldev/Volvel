---
"@volvel/sdk": patch
---

### For tenant developers

- **A chart broken down by a reference comes in the order of its names.** Visits by clinic are drawn Hilltop, Northside, Riverside, by the name of the row each group points to, where they came in the order of the rows' IDs. A chart ordered **By name** sorts by those names too. A group whose row the reader may not read comes last.
- **Fernhill links clients and clinics with real references.** Every `clinic` (and a client's `home_clinic`) points to a row of `clinics`, and a pet, a visit and an invoice point to their `client`. The rules read through them: `clinic.code` in the person's groups, `client.code` against the `client_id` attribute, and `pet.client.code` on a visit request, so George sees only his rows and each clinic's front desk only its clinic's, as before. The clinics are named Northside, Riverside and Hilltop. The apps filter by the clinic's name, keep `f.clinic="riverside"` links, find visits and invoices by the client's name or code, and Clinic operations keeps its callbacks and its stock together by clinic. Scripts, events, the agent and the public form still name a clinic by its code. The Reorder button runs a new script, `inventory/reorder-line`, which says the line is low with its clinic's code. Run `setup.mjs --reset` to seed it again.
