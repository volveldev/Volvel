---
"@volvel/sdk": minor
---

### For tenant developers

- **An extract model copies a data source's table into a derived table**, so that SQL models can
  join it with the workspace's own tables. Write `extract: { source: old-records, table: visit }`
  in `<path>.model.yaml`, or `defineModel({ extract: { source, table } })`, with a write mode,
  rules, tests and a schedule as any model has. `columns` picks the source columns to copy,
  `rename` gives one another name (a source's own `id`, `created_at` or `updated_at` must be
  renamed), and `zones` names the zone of a time without a time zone. A model has one of `sql`,
  code or `extract`. Its runs come in a later release.
- **At deploy, the tenant's worker reads the source table's columns**, never the control plane,
  and the derived table is made from them. The deploy waits up to 30 seconds for a worker. When
  none answers, it keeps the columns a worker last read, and the review says so and when they were
  read; with none read yet, it says to start a worker. `volvel build`, the deploy and the console's
  check say the same of an extract: its source declared and set up, its table there, its key and
  incremental column among what it copies.
- **One type map for data sources and derived tables.** A source's column has one answer wherever
  it is read: an enum, `citext` and a domain over a type the platform holds are written as that
  type; an array and `json` are read as JSON; `money` as a number; `bytea` is left out of an
  extract with a line in the review. The review says where a type is kept with a difference: a
  numeric's digits, `citext` no longer blind to case, a type kept as text.
- **A time without a time zone in a data source is read as UTC**, on its pages as in an extract,
  so a source's `10:45` is 10:45 UTC wherever the page is opened, and a time written back is kept
  as its UTC wall time. Before, it showed in the zone of the control plane.
