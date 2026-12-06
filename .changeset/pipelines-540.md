---
"@volvel/sdk": patch
---

### For tenant developers

- **A data source bound with a user that may only read works as it should.** Its tables' keys are found now, where the page used to say "This table has no primary key". Without a primary key, a unique column that is never empty is the key. A data source's page now offers only what its database user may do: Add row, changing a cell and Delete row each show only when that user may do them, and the page says why when it may not, as for a user whose sessions are read-only. `GET …/data-source-tables/<path>` gives each table's `writes` and, when it may write none, `readOnly`.
- **On a phone, a data source's buttons wrap** under its name instead of running off the screen.
