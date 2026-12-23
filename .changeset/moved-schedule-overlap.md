---
"@volvel/sdk": patch
---

### For tenant developers

- **A schedule that skips a time while its last run goes also does this after a move or a new
  name.** Before, a deploy that moved the flow to a folder during a run started a second run at the
  next time. This change is for the schedule start of a flow, for schedules, for schedules with a
  source, and for models. If you give a new name to the schedule step of a flow, the step needs a
  `key` for this.
