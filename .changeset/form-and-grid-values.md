---
"@volvel/sdk": patch
---

### For operators

- **A form saves a record that holds a choice the list no longer offers.** Before, the form refused every save with "Choose one of the options.", also when you changed another field. The list now shows the choice with "(no longer offered)" after it, and the record keeps it until you change it. A change of a list of choices in a record's details also keeps it. Before, that change removed it.
- **A form does not change JSON that you did not touch.** A JSON field that holds text now shows the text in quotes. Before, the text "hello" stopped every save, and the text "12" became the number 12. When someone else changes the record, the JSON that you are typing stays.
- **A form does not send again what you already saved.** You save a field, and another person then changes it. Before, your next save of a different field could write your old value over that change. Now the form sends only what you changed after your last save. If another person puts the old value back, the form shows that value and keeps it.
- **A number filter does not change what you type.** Before, "1.0" became "1" after a short pause, so 1.05 became 15.
- **A choice such as "Not started" is found by its name in a table's rows.** Before, the filter box read it as "not" and "started", and found the other rows. For the rows with any other choice, type `!Not started`.
- **A day in the filter of a date and time column is the whole day.** `2026-06-01..2026-06-03` now includes all of 3 June in your time zone, and `2026-06-03` alone finds every time on that day. Before, both used midnight at the start of the day. `<=`, `>` and `!` follow the same rule. Saved views and links with such a filter now find these rows too.
