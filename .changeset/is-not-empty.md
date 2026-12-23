---
"@volvel/sdk": patch
---

### For tenant developers

- **The console says that "is not" leaves out rows with no value.** A filter "Status is not Done" does not show a row that has no status. This did not change. The App Builder and the dashboards now say it below the test, and the **Keys** help of a table and the reference pages say it too. A condition on one record is different: "is not" is also true when the record has no value.
- **A filter "is not" with a name that no row has leaves out the rows that point nowhere.** This is for a **Row of another table** column. Before, a filter such as `!riversde`, with a typing error, also showed the rows that point to no row. A correct name did not.
