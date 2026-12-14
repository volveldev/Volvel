---
"@volvel/sdk": minor
---

### For tenant developers

- **You can move or rename a folder in the console, with everything in it.**
  On a pipeline's page, open **⋯** and select **Rename** or **Move**. On **All resources**, select
  **Move a folder**. Before anything is saved, the dialog shows what moves, what names a moved path,
  and which lines of the repository's code to change. The move is one set of drafts, and one
  deploy makes it. Each resource keeps its key and its history, and its old path works for 90 days.
- **A move changes at most 500 things.** A bigger move is refused, and the dialog says how many
  changes it needs. A move is also refused when a resource is already at a new path, or when a
  draft deletes a resource in the folder.
- **On the Deploy screen, a moved folder is one group.** Its resources are under it, each as a
  rename. **Delete drafts** on the group deletes the whole move. **Old paths** on **All resources**
  has a chip for each moved folder.
- **A resource that your TypeScript defines moves with its folder, and stays the repository's.**
  `volvel pull` lists each line of code that says an old path, and what to write:
  `path: "<new path>", key: "<key>"`. Until the code says the new path, `volvel deploy` is refused
  with the code `moved_back`, so that it does not move the resource back. To put a resource back at
  its old path, deploy with `--allow-move <old path>`.

### For operators

- **A folder's pause moves with the folder.** When a deploy moves every resource out of a folder,
  the folder's pause and the assistant's settings for the folder move to the new path.
- **A rollback to a version from before a move asks first.** It would put the moved resources back
  at their old paths. The console names how many, and the rollback goes on only when you select
  **Roll back**.
