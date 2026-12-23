---
"@volvel/sdk": patch
---

### For operators

- **The files of a deleted tenant or workspace go, also when the file storage does not answer.** Before, Volvel tried once to remove each file. If the storage did not answer, or Volvel stopped at that moment, the file stayed for good. Now Volvel tries again until the file is gone. The log has a warning while files cannot be removed.
- **The icons of a deleted tenant go too.** Before, they always stayed.
- **An import that fails or stops part way leaves no files behind.** Files that it already stored are removed, at the latest after a day.
- Files that an earlier version left in the storage stay there. Volvel does not list the storage, so it cannot find them.
