---
"@volvel/sdk": patch
---

### For tenant developers

- **A model's status lists its next runs, merged across its schedules.** `GET …/models/status`
  gives each model `nextRuns`, its next five runs in UTC: sorted, with a time two schedules share
  given once, and empty while it is paused. `nextRunAt` is unchanged, and is the first of them.
  `waitsForInputs` says the model also runs on the next change to what it reads.
- **The next runs of triggers you are still editing.** `POST …/models/next-runs` with a model's
  `triggers` (and `count`, at most 10) answers the times they would start it, worked out as the
  scheduler works them out. A cron the scheduler would refuse is a problem on that trigger, in the
  words a deploy uses, and the other schedules still give their times. Nothing is stored.
