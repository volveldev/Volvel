---
"@volvel/sdk": patch
---

### For tenant developers

- **Volvel says when a large value of a run is gone.** Volvel keeps a value over 256 KB in the file storage. Before, if such a file was not there any more, the page still said that a script can read it, and a retry stopped with an unexpected error. Now the page says that the value is not in the file storage any more. A retry, Run again and a test from a step say which value is missing and what to do. If the input of a run is gone before a worker starts it, the run fails at once and says so. Before, it failed later and said that its worker stopped responding.
