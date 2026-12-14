---
"@volvel/sdk": minor
---

### For tenant developers

- **In Git sync, Push counts a `pipeline.yaml` that a pull made a `folder.yaml`.** After a pull of
  a branch with an old `pipeline.yaml`, the workspace keeps the folder's file as `folder.yaml`.
  **Files that differ** listed the new and the old file, but the button said **Push 0 changes**
  and was turned off. Now the button counts each file that the list shows, and the
  push writes `folder.yaml` and removes `pipeline.yaml`.
