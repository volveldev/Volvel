---
"@volvel/sdk": patch
---

### For tenant developers

- **A person who can read a row can open its file, also when a removed table or column named the
  same file.** Before, the answer was "The file was not found", and the person was not able to give
  the file to another row.
