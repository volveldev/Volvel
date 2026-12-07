---
"@volvel/sdk": patch
---

### For tenant developers

- **A backfill's size comes from its slices, not from the table.** For one month of a model whose
  table held 2,300 rows, the backfill dialog said "about 2,300 rows". It now counts what the last
  slice of the same grain wrote, once for each slice, and gives no number when no slice of that
  grain has run.
- **"at least 2,300 rows", not "at least about 2,300 rows".** What a run, a deploy or a backfill
  changes now says this when some of its tables have no known size.
