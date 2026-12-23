---
"@volvel/sdk": patch
---

### For tenant developers

- **A deploy asks before it makes a resource again that someone deleted in the console.** This applies
  to a deploy of the repository, to a rollback, and to a version that you choose in the console.
  Before, the resource came back and nobody was told. To keep it deleted, run `volvel pull`, and
  delete its file if the pull leaves it. To make it again, use `--force`. Volvel does not know what was
  deleted before this update, so a deploy still makes those resources again.
