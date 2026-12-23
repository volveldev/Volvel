---
"@volvel/sdk": patch
---

### For tenant developers

- **`volvel deploy` renames a resource whose moved file says its `key`.** Before, the command
  stopped and said that the deploy would delete the resource at the old path. Now it compares
  resources by their key, and the resource keeps its history. The command still stops when the
  repository has no file for a resource. If a file at the resource's path does not say its key,
  the message gives the `key:` line to write in it.
