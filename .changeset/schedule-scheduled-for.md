---
"@volvel/sdk": patch
---

### For tenant developers

- **A schedule start gives `scheduled_for`, the time its run was due.** A flow started by a
  schedule reads `trigger.scheduled_for`, in ISO 8601, and keeps the slot's time even when the run
  started late, after a pause or an outage. A report for the day before the slot is
  `timestamp(trigger.scheduled_for) - duration('24h')`, where `now` would give the day before the
  late start. The editor completes and checks it, the start's Gives row shows it, and a misspelt
  field of it is refused at deploy. Fired now, or in a test run, it is the time the run was asked
  for, unless the test's input gives one.
