---
"@volvel/sdk": patch
---

### For operators

- **A webhook with a trigger source is not lost when the database fails for a moment.** Volvel
  keeps the answer of the source and starts the script or flow later, usually within a minute. If
  Volvel cannot do this for an hour, it marks the run of the source as Failed and sends your
  failure alert.
