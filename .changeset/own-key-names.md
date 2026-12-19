---
"@volvel/sdk": patch
---

### For tenant developers

- **A page filter named `constructor` takes its default when the browser does not send it.** Before, the page refused the reading each time that the filter was not set.
- **A page reads each filter in its link by its own name.** A link with a name such as `?cf.__proto__=…` or `?f.constructor=…` is read like any other, and changes no other filter. A table whose widget ID is `constructor` has only the filters that were set for it. A filter named `constructor` that is not set shows its default.
- **A webhook form field named `__proto__` is kept as a field like any other.** Before, the field was lost.
- **The flow check refuses `__proto__` as the name of a script step's input or a set step's value.** The problem names the step. Give the field another name.
- **A schema property named `__proto__` keeps its place in the order of the fields.**

### For operators

- **A worker that runs without a worker host makes its bundle folder for its own user alone.** The folder is readable only by that user. The worker does not use a folder that is a link or that belongs to another user. It writes its health check file directly and does not follow a link in its place. The worker host writes its own health check file in the same way.
