---
"@volvel/sdk": patch
---

### For tenant developers

- **A webhook or a form that is called while a deploy renames its step starts the flow.** Before,
  the call was refused with "has no trigger" and the old name of the step. **Last fired** and
  refused requests are now kept under the new name.
- **A webhook that a deploy holds for more than 5 seconds answers 503 with the code
  `webhook_changing`.** The request started nothing, and the sender must send it again. Before, the
  request waited until the deploy ended. A person who sends a form at such a moment is asked to
  send it again, and the form keeps their answers.
