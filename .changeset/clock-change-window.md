---
"@volvel/sdk": patch
---

### For tenant developers

- **A copy of only new rows no longer loses rows from the hour when the clocks change.** This happened to an extract that reads new rows by a time without a time zone, and that names a zone whose clocks change, such as `zones: { updated_at: Europe/Madrid }`. With `writeMode: replace`, a run deleted some rows of that hour from the table and did not copy them again. With `merge` or `history`, no row was lost, but a run missed late changes to rows of that hour.
  Your extract can have this problem if it ran incrementally on the days around a clock change. To find out, compare the number of rows from that night in the source and in the table. For Madrid in 2026, these are the rows from 02:00 to 03:00 on 25 October. If the numbers are different, run a full refresh: `volvel run <model> --full-refresh`. If you are not sure, a full refresh is safe.
- **Older names of time zones work with every PostgreSQL source.** Some PostgreSQL servers do not know names such as `Asia/Calcutta` or `Europe/Kiev`, and the extract failed. Volvel now asks the server for its own name of the same zone.

### For operators

- **Update the workers that you host yourself, too.** Both corrections are in the worker.
