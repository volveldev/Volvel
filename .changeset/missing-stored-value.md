---
"@volvel/sdk": patch
---

### For tenant developers

- **Volvel says when a large value of a run is gone.** Volvel keeps a value over 256 KB in the file storage. If its file is not there any more, the page of the run now says so. Before, the page said that a script can read the value.
- **Nothing starts again without its large value.** A retry, a run with the same input and a test from a step now say which value is missing and what to do. Before, a retry stopped with an unexpected error. When you run it with other input, or open the run's script in the editor, the form asks for a new input.
- **A script whose input is gone fails at once, with the reason.** Before, it failed later and said that its worker stopped responding.
