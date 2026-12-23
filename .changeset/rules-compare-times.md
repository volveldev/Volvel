---
"@volvel/sdk": patch
---

### For tenant developers

- **A button or a widget with a rule about a time is shown when the rule says so.** A rule such as
  **Only when…** this record's **Paid on** is `2026-03-01T09:30:00Z` compared the two times as text. So
  a button or a widget was shown or hidden wrongly when the same time was written in another way, or
  with another zone, such as `2026-03-01T11:30:00+02:00`. A button could also be shown and then
  refused. Now the page and the server compare two times as moments, and judge the rule in the same
  way. Write the zone in the rule: a time without a zone is compared as text, as before.
