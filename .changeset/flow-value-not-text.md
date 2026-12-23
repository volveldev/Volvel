---
"@volvel/sdk": patch
---

### For tenant developers

- **A flow with a value where an expression belongs is refused with its place.** An example is `input: {}` in a script step. The build, the upload and the deploy of a draft now name the flow, the step and the field. Before, the build stopped with an error of its own code, and the upload and the deploy with an unexpected error.
