---
"@volvel/sdk": patch
---

### For tenant developers

- **A date and time field keeps the zone that you type.** For `2026-02-28T09:00Z`, the field dropped
  the `Z` and saved 09:00 in your own time zone. It now saves 09:00 UTC, and shows that moment in the
  time zone of the field. An offset, such as `+02:00`, works too. This is so in the console and in apps.
- **A field for a date refuses a time with a zone.** It took the day and dropped the rest.
