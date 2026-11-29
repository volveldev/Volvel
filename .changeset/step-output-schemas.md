---
"@volvel/sdk": minor
---

### For tenant developers

- **A flow can say what it ends with, and a webhook what it takes.** A flow takes an optional
  `output`, a JSON Schema (or a zod type in `defineFlow`) for the object a run ends with, keyed by
  the names of its last steps. A step that runs the flow as a sub-flow reads exactly that. A
  webhook start takes an optional `body` schema for the request body; with `input: request` it
  describes `trigger.body`. Neither refuses a request or a run: they tell the console and the
  checks what a step gives. `volvel build` refuses one that is not a valid JSON Schema, and names
  its field.
- **Every kind of step and start now has a schema for what it gives**, which later builds use for
  completion and checks. The Branch step's reference page no longer says it gives nothing: it
  gives `case`, the name of the case taken or `otherwise`.

### For operators

- **Platform events have payload schemas.** The events Volvel publishes itself
  (`platform/run-failed`, `platform/row-changed` and the rest) each have a JSON Schema, which the
  console and the checks use to say what a flow can read. A payload that does not match is logged
  as a warning and still delivered.
