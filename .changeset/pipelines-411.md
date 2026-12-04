---
"@volvel/sdk": patch
---

### For tenant developers

- **A query no longer waits behind a long one after a table changes.** When a deploy, an import
  or a restore changes a table, only that table is made ready for queries again, so a dashboard
  still reading another table holds nothing up. A query of the changed table waits at most
  5 seconds for a query still reading it, then answers 503 "busy" with `retry-after`: try it
  again in a moment.
- **A table that was queried can have a column's type changed, or a retired column or table
  purged.** These failed with a server error once the table had been read by a query.
