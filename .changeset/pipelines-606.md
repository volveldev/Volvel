---
"@volvel/sdk": patch
---

### For tenant developers

- **An extract's run reads its source as its deploy read it.** A run used to take its columns and conversions from the newest read of the source table, so a column retyped at the source and read again by the extract editor could land values of the wrong kind into the table the deploy made. A run now reads, converts and checks the columns as the deploy that built the table read them, and fails with "gone or changed since the last deploy" until a deploy takes the change.
- **A column retyped to one its table holds the same way still runs.** The run's check compares what each column becomes in the table, not the source's name for its type: an `int4` that becomes `int8`, or a `varchar` that becomes `text`, no longer fails the run.
- **"Deploy again to read its columns" reads them.** After a run fails on a changed source table, the next deploy reads the table again, even when the extract itself did not change.
