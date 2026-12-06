---
"@volvel/sdk": minor
---

### For tenant developers

- **A model can keep each version of a row.** `writeMode: history`, with a `mergeKey`, keeps what
  was true on any day: when a key's values change, its current row is closed and a new one opened.
  Volvel adds three columns to the table: `valid_from`, `valid_to` (empty while the row is
  current) and `is_current`. A reader that wants only what is true now adds `where is_current`;
  "what was true on a day" is `valid_from <= day and (valid_to > day or valid_to is null)`.
- **What opens a version.** By default, a change to any column but the key. `history: { track:
  [region, segment] }` narrows it, and a change to another column is made in place on the current
  row. `history: { at: changed_at }` dates each change by a timestamp or date column of the SELECT
  instead of the run's time; a change dated before its key's current version fails the run, naming
  the key.
- **A key the SELECT no longer gives** is closed by the next run that reads every row.
  `history: { gone: keep }` keeps it current instead.
- **A history can be incremental.** With `incremental: { by }`, a run reads only its window, and
  never closes a key for being outside it. `by` is changed in place, never opening a version, and
  cannot be in `track`. A full refresh reads every row and writes it as history: it keeps every
  closed version, and closes the keys no longer given.
- **A history's key may not be empty**, and a run that gives a key twice fails and names it, as a
  merge does. Its tests look at the current rows the run wrote, and `unique` at current rows.
- **A merge model can become a history**: its rows become current versions, valid from the deploy,
  with no row rewritten. A history that has closed versions cannot become a merge: give the model
  a new path instead.
- **A run says what it closed.** A history run records the versions it opened, closed for a
  change and closed for a key no longer given, and the `platform/table-changed` event gains
  `closed` and `gone`.
