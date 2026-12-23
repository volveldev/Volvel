---
"@volvel/sdk": patch
---

### For tenant developers

- **Git sync no longer deletes pages when `volvel.yaml` names a folder for them.** When `docs:` in
  `volvel.yaml` named a folder such as `handbook`, a push wrote each page made in the console to
  `platform/docs`. Nothing reads that folder then, so the next pull deleted the page from the
  workspace. Volvel now writes the page to `handbook`, and `volvel pull` does the same. A push or a
  pull that would lose a page now stops, and names the file.
- **To get back a page that a pull deleted, move its file.** The file is still in `platform/docs`
  on the branch of the workspace. Move it to the folder that `docs:` names, and pull again.
