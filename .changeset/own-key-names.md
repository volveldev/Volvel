---
"@volvel/sdk": patch
---

### For tenant developers

- **A page filter named `constructor` now takes its default when it is not set.**
  Before, the page refused to read its data each time that this filter was not set.
- **A page reads each filter in its link by its own name.**
  A link with a name such as `?cf.__proto__=…` or `?f.constructor=…` is read like any other, and it
  changes no other filter. A table whose widget ID is `constructor` gets only the filters that were
  set for it.
- **A webhook form field named `__proto__` is now kept.**
  Before, the field was lost.
- **The flow check refuses `__proto__` as the name of a field in a step.**
  This is the name of a script step's input or of a Set step's value. The problem names the step.
  Give the field another name.
- **A schema property named `__proto__` keeps its place in the order of the fields.**

### For operators

- **A worker without a worker host keeps its bundle folder to its own user.**
  Only that user can read the folder. The worker does not use a folder that is a link, or a folder
  that another user owns.
- **Health check files are written directly, not through a link.**
  This is true for a worker without a worker host, and for the worker host itself.
