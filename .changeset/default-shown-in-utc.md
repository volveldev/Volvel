---
"@volvel/sdk": patch
---

### For tenant developers

- **The console shows and reads the default of a date and time column in UTC.** The default `2026-03-04 03:00:00` means 03:00 UTC. Before, the console read it in the time zone of your browser, and **Save** in **Rules** wrote another time. The field now says "Times are in UTC." Did someone save the rules of such a column in a browser that is not in UTC? Then look at the default of that column.
