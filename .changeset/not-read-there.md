---
"@volvel/sdk": patch
---

### For tenant developers

- **Git sync says when a file is on the branch but Volvel does not read it.** Such a file is in a
  folder that `ignore:` names, or in a folder named `build`, `dist` or `node_modules`. Before,
  **Files that differ** said **Removed there**, as if somebody had deleted the file. It now says
  **Not read there**, and a line under the list says what to change. When a resource changed on both
  sides, the side of the branch no longer says "(removed)" for such a file.
