---
"@volvel/sdk": patch
---

### For tenant developers

- **A page filter named `constructor` takes its default when the browser does not send it.** Before, the page refused the reading each time that the filter was not set.
- **A link to a page with an unusual table filter, such as `?cf.__proto__=…`, opens the page.** Before, the page did not open. A table whose widget ID is `constructor` now has only the filters that were set for it.
- **A webhook form field, a script step's input or a set step's value that has a name such as `constructor` or `__proto__` is kept as a field like any other.** Before, a field named `__proto__` was lost.
- **A schema property named `__proto__` keeps its place in the order of the fields.**

### For operators

- **A worker that runs without a worker host makes its bundle folder for its own user alone.** The folder is readable only by that user. The worker does not use a folder that is a link or that belongs to another user. It writes its health check file directly and does not follow a link in its place. The worker host writes its own health check file in the same way.
