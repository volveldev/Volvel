---
"@volvel/sdk": patch
---

### For tenant developers

- **A rollback asks before it replaces something that you made in the console and changed later.**
  Before, only a resource that came from the repository was asked about, and the later change was
  lost without a question. Now the question names both. To go on, select **Roll back anyway**, or
  run `volvel rollback` with `--force`.
