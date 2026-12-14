---
"@volvel/sdk": minor
---

### For tenant developers

- **The console writes the `folder.yaml` of a folder of pages beside its pages.** A folder that
  holds only pages keeps its file under the docs root, as `platform/docs/guide/folder.yaml`.
  Before, the console wrote it in the resource folder, as `platform/guide/folder.yaml`. That file
  still works. `volvel upgrade` moves it beside its pages, and the next push from Git sync moves
  it too.
