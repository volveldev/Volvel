---
"@volvel/sdk": patch
---

### For tenant developers

- **A step named `input` or `output` keeps its own values.** Volvel keeps a value over 256 KB in the file storage. Before, a large output of a step with one of these names shared a file with the input or the answer of the flow run itself. One of the two was then lost, and a retry sometimes ran with the wrong input. Now each has a file of its own. Runs from earlier versions stay readable.
