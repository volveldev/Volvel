---
"@volvel/sdk": patch
---

### For tenant developers

- **The page of a model's run says how many rows of each table it read.** Before, a join that went over
  the same table again and again counted its rows each time. The page said 9 for a table of 3 rows. The
  number is now never more than the rows that the table holds. (#1201)
