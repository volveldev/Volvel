---
"@volvel/sdk": patch
---

### For tenant developers

- **An HTTP request step says when it rounds a long number.** A step holds a number with about 15 digits. A longer one in the answer, such as an ID of 19 digits, becomes another number in the output. Before, nothing said so. The log of the step's run now says how many such numbers there were and where. To get each digit, call the API from a script and use the `text` of the answer. A flow gets this at its next deploy.
