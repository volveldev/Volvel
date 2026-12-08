---
"@volvel/sdk": patch
---

### For tenant developers

- **Enter in the SQL editor starts a new line, and keeps the word you typed.** The list of
  completions used to take its first entry on Enter, so a finished `visits` became
  `visit_requests`. Now the list opens with nothing chosen: Enter ends the line, Tab takes the
  first entry, and the arrow keys choose one that Enter then takes. Ctrl+Space still opens the
  list with its first entry chosen. This is the same in a model's SQL, a model's SQL tests, a
  query, and a widget's query.
