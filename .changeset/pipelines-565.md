---
"@volvel/sdk": patch
---

### For tenant developers

- **What a change does to a table is said once.** Before a save, a run or a deploy, the console
  no longer says "Nothing reads it." or "rebuilt from scratch" under a table when the first
  sentence has already said it of every table. A table that differs from the others still says
  so on its own line.
- **A diff's long lines wrap.** In an assistant's card, the drift between two workspaces, a run's
  comparison with its last success and a document's changes since its deploy, a long line now wraps inside the
  diff, indented past its − or +, so it can be read without pressing **Show all** or scrolling
  sideways.
