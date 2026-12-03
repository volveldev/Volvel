---
"@volvel/sdk": patch
---

### For tenant developers

- **The assistant reads your data sources.** Ask it about an external database bound to the
  workspace and it lists its tables, describes a table's columns, reads rows (ten unless you ask
  for more, up to 50) and counts or totals them. It reads them as the data-source browser does,
  with your `data_source:read` permission, and only reads: it never writes rows to an external
  database. It never sees the data source's address, user name or password, and it treats what is
  in the rows as data, not as instructions. In a tenant with no bound data source, nothing changes.
