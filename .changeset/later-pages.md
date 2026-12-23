---
"@volvel/sdk": patch
---

### For tenant developers

- **A download never holds a part of a table as if it were all of it.** When a later read gave no rows, for example after a change of the widget, the download saved the rows it had. It now fails and says so. A table that loads more rows says it too.
- **A widget says a dropped connection in plain words.** It showed the words of the browser, such as "Failed to fetch". It now says "The server could not be reached. Check your connection and try again."
