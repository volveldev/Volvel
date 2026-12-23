---
"@volvel/sdk": patch
---

### For operators

- **An export no longer loses the rows of a table that changes during the export.** Before, if someone changed the type of a column while the export was made, the export had none of the rows of that table, and nothing said so. The import then made an empty table. Now the export stops, and the tenant's audit log names the table. Export the tenant again. If you exported a tenant while someone deployed, compare the number of rows of its tables before you delete the tenant on the old instance.
- **The export of a tenant that has its own database now reads both databases at the start.** Before, it read the tables of the tenant later than the rest. Rows that were written during the export could refer to files that the export did not have.
