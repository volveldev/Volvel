---
"@volvel/sdk": patch
---

### For tenant developers

- **An editor opens only its own kind of resource.** At the address of an editor with the path of
  something else, such as a table in the script editor, the editor opened it as its own or showed an
  error of the code. It now says that nothing was found, as it does for a path that holds nothing.
