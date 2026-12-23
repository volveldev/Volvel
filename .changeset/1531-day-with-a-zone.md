---
"@volvel/sdk": patch
---

### For tenant developers

- **A filter refuses a date and time that does not exist, also when it has a zone.** For
  `>=2026-02-31T09:00Z`, the rows of a table were filtered from 3 March, and nothing said so. The
  filter box now says "Enter a date and time that exists, such as 2026-06-01 09:00.", as it did for
  a time with no zone.
