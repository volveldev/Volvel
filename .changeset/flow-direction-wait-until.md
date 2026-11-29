---
"@volvel/sdk": minor
---

### For tenant developers

- **A flow can say which way it is drawn.** `direction: vertical` or `direction: horizontal` is a new optional field of a flow, in YAML and in `defineFlow`. It changes nothing about how the flow runs; a flow without it is drawn left to right as before.
- **A Wait can last until a moment.** Besides `seconds`, a Wait takes `until`, an expression that gives a timestamp: `until: "now + duration('2h')"`, or `step.delay({ until: "…" })` in code. A moment already past does not wait, and a moment more than 30 days away fails the step, like `seconds`. Give `seconds` or `until`, not both. Nothing that is deployed changes.
